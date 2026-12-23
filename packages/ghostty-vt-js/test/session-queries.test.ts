import { expect, test } from "bun:test";
import type { Terminal } from "../src/browser-terminal/index.ts";
import type { TerminalServerFrame } from "../src/protocol/index.ts";
import { applyServerFrame } from "../src/client/frames.ts";
import { TerminalSessionHost, type TerminalClient } from "../src/server/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

const grid = { cols: 80, rows: 24 };
const drain = (term: Terminal) => new Promise<void>((done) => term.write("", done));

/** A real mirror and browser terminals, with the React adapter's two directions connected in memory. */
async function session(limitLegacyInteractiveClients?: boolean) {
  const writes: string[] = [];
  const host = await TerminalSessionHost.create({
    sessionId: "s", initialGeometry: grid, limitLegacyInteractiveClients,
    pty: { write: (data) => writes.push(data), resize() {}, kill() {} },
  });
  const terminals: Terminal[] = [];
  return {
    host, writes,
    async attach(legacy = false) {
      const term = await headlessTerminal();
      terminals.push(term);
      const client: TerminalClient = { send(frame) { applyServerFrame(frame, term, {}, () => {}); } };
      term.onData((data) => host.handle(client, { kind: "input", data }));
      host.handle(client, {
        kind: "attach", sessionId: "s", viewport: grid, engine: term.engineVersion,
        ...(legacy ? {} : { canDeferQueries: true, cellPixels: term.cellPixels() }),
      });
      await drain(term);
      return { term, client };
    },
    async drain() { await Promise.all(terminals.map(drain)); },
    dispose() {
      for (const term of terminals) term.dispose();
      host.dispose();
    },
  };
}

for (const count of [0, 1, 2]) {
  test(`the session answers once with ${count} interactive clients`, async () => {
    const s = await session();
    try {
      for (let i = 0; i < count; i++) await s.attach();
      s.host.ingest("abc\x1b[6");
      s.host.ingest("n\x1b[c");
      expect(s.writes).toEqual(["\x1b[1;4R", "\x1b[?62;22c"]);
      await s.drain();
      expect(s.writes).toHaveLength(2);
    } finally {
      s.dispose();
    }
  });
}

test("deferring queries preserves typed input, bracketed paste and the rest of the browser's effects", async () => {
  const s = await session();
  try {
    const { term } = await s.attach();
    const bells: number[] = [];
    term.onBell(() => bells.push(1));
    s.host.ingest("\x07\x1b[?2004h\x1b[6n");
    await s.drain();
    term.input("\x1b[1;1R", true); // Even input identical to the reply passes through.
    term.paste("café");
    expect(bells).toHaveLength(1);
    expect(s.writes.join("")).toBe("\x1b[1;1R\x1b[1;1R\x1b[200~café\x1b[201~");
  } finally {
    s.dispose();
  }
});

test("a legacy interactive client answers until it leaves, but an old watcher never takes over", async () => {
  const s = await session();
  try {
    await s.attach();
    s.host.attach({ send() {} }, grid, true);
    const { client } = await s.attach(true);
    s.host.ingest("\x1b[6n");
    expect(s.writes).toEqual([]);
    await s.drain();
    expect(s.writes).toEqual(["\x1b[1;1R"]);
    s.host.detach(client);
    s.host.ingest("abc\x1b[6n");
    expect(s.writes.at(-1)).toBe("\x1b[1;4R");
    await s.drain();
    expect(s.writes).toHaveLength(2);
  } finally {
    s.dispose();
  }
});

test("the default still accepts input from multiple clients that cannot defer queries", async () => {
  const s = await session();
  try {
    const a = await s.attach(true);
    const b = await s.attach(true);
    a.term.input("a", true);
    b.term.input("b", true);
    expect(s.writes).toEqual(["a", "b"]);
  } finally {
    s.dispose();
  }
});

test("the optional limit rejects a second legacy interactive client before registration or resize", async () => {
  const s = await session(true);
  try {
    const { client } = await s.attach(true);
    await s.attach();
    const frames: TerminalServerFrame[] = [];
    const other: TerminalClient = { send: (frame) => frames.push(frame) };
    const attach = { kind: "attach", sessionId: "s", viewport: { cols: 40, rows: 10 } } as const;
    s.host.handle(other, attach);
    s.host.handle(other, { kind: "input", data: "x" });
    s.host.ingest("abc\x1b[6n");
    await s.drain();
    expect(frames).toEqual([{ kind: "error", message: "Another client already answers terminal queries. Upgrade this client or attach as a watcher." }]);
    expect(s.host.clientCount).toBe(2);
    expect(s.host.geometry).toEqual(grid);
    expect(s.writes).toEqual(["\x1b[1;4R"]);

    s.host.detach(client);
    s.host.handle(other, attach);
    expect(frames.at(-1)?.kind).toBe("attached");
    expect(s.host.geometry).toEqual(attach.viewport);
    s.host.handle(other, { kind: "input", data: "y" });
    expect(s.writes.at(-1)).toBe("y");
  } finally {
    s.dispose();
  }
});

test("the limit counts other interactive clients only and keeps the first watch decision on reattach", async () => {
  const s = await session(true);
  try {
    const frames: string[] = [];
    const legacy = { send: (frame: TerminalServerFrame) => frames.push(frame.kind) };
    const watcher = { send: (frame: TerminalServerFrame) => frames.push(frame.kind) };
    const modern = { send: (frame: TerminalServerFrame) => frames.push(frame.kind) };
    s.host.attach(watcher, grid, true);
    s.host.attach(legacy, grid);
    s.host.attach(legacy, grid);
    s.host.attach(watcher, grid);
    s.host.handle(watcher, { kind: "input", data: "ignored" });
    s.host.attach(modern, grid, false, undefined, { canDeferQueries: true });
    // A second attach cannot turn an interactive client into a watcher to bypass the limit.
    s.host.attach(modern, grid, true);
    expect(frames).toEqual(["attached", "attached", "attached", "attached", "attached", "error"]);
    s.host.handle(modern, { kind: "input", data: "still attached" });
    expect(s.writes).toEqual(["still attached"]);
    s.host.attach(legacy, grid, false, undefined, { canDeferQueries: true });
    s.host.ingest("\x1b[6n");
    expect(s.writes.at(-1)).toBe("\x1b[1;1R");
  } finally {
    s.dispose();
  }
});

test("standalone terminals and clients of older hosts answer through onData", async () => {
  const term = await headlessTerminal();
  try {
    const data: string[] = [];
    term.onData((bytes) => data.push(bytes));
    term.write("\x1b[6n");
    await drain(term);
    term.options.deferQueries = true;
    applyServerFrame({ kind: "attached", sessionId: "s", geometry: grid, replay: "\x1bc" }, term, {}, () => {});
    term.write("\x1b[6n");
    await drain(term);
    expect(data).toEqual(["\x1b[1;1R", "\x1b[1;1R"]);
  } finally {
    term.dispose();
  }
});

test("size replies use the decided grid and the winning cell, even after a pixel-only update", async () => {
  const s = await session();
  try {
    await s.attach();
    s.host.ingest("\x1b[?2048h");
    const client = { send() {} };
    const viewport = { cols: 70, rows: 20 };
    s.host.attach(client, viewport, false, undefined, { canDeferQueries: true, cellPixels: { width: 9, height: 18 } });
    s.host.handle(client, { kind: "viewport", viewport, cellPixels: { width: 10, height: 19 } });
    s.host.ingest("\x1b[14t\x1b[16t\x1b[18t");
    s.host.detach(client);
    await s.drain();
    expect(s.writes).toEqual([
      "\x1b[48;24;80;384;640t", "\x1b[48;20;70;360;630t", "\x1b[48;20;70;380;700t",
      "\x1b[4;380;700t", "\x1b[6;19;10t", "\x1b[8;20;70t", "\x1b[48;24;80;384;640t",
    ]);
  } finally {
    s.dispose();
  }
});

test("theme reports come from the session, and a synchronous pty's next query follows earlier answers", async () => {
  const writes: string[] = [];
  const frames: string[] = [];
  const host = await TerminalSessionHost.create({
    sessionId: "s", initialGeometry: grid, theme: { foreground: "#123456", background: "#fff" },
    pty: {
      write(data) {
        writes.push(data);
        if (writes.length === 1) host.ingest("next\x1b[6n");
      },
      resize() {}, kill() {},
    },
  });
  try {
    host.attach({ send(frame) { if (frame.kind === "output") frames.push(frame.data); } }, grid, true);
    const data = "abc\x1b[?996n\x1b]10;?\x07\x1b]11;?\x07";
    host.ingest(data);
    expect(frames).toEqual([data, "next\x1b[6n"]);
    expect(writes).toEqual(["\x1b[?997;2n", "\x1b]10;rgb:1212/3434/5656\x07", "\x1b]11;rgb:ffff/ffff/ffff\x07", "\x1b[1;8R"]);
  } finally {
    host.dispose();
  }
});
