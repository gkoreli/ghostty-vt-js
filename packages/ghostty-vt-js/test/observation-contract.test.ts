import { beforeAll, expect, test } from "bun:test";
import { loadEngine, type Engine } from "../src/headless/index.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";
import { TerminalSessionHost, type TerminalClient } from "../src/server/index.ts";
import type { TerminalServerFrame } from "../src/protocol/index.ts";

let engine: Engine;
beforeAll(async () => { engine = await loadEngine(); });
const options = { sessionId: "pty", epoch: "1", capacity: 3, maxOutputLength: 128 };
const C = "\x1b]133;C\x07", D = "\x1b]133;D;0\x07", query = "\x1b[6n";
const decoder = new TextDecoder();
const point = (x: number, y: number) => ({ x, y });

type Reader = { start?(t: HeadlessTerminal): void; select?(t: HeadlessTerminal): void; read?(t: HeadlessTerminal): void };
const readers: Record<string, Reader> = {
  capture: { start: t => t.trackCommands(options) },
  disposed: { start: t => t.trackCommands(options), read: t => t.commands?.dispose() },
  first: { select: t => t.setSelection({ start: point(1, 0), end: point(7, 0), rectangle: false }) },
  tail: { select: t => t.setSelection({ start: point(0, 1), end: point(7, 2), rectangle: false }) },
  search: { read: t => t.search("a") },
  scroll: { read(t) { t.scroll("top"); t.scroll(1); t.scroll("bottom"); } },
  memory: { read(t) { t.memoryUsage(); } },
  formatted: { read(t) { t.formatBytes({ scrollback: Infinity }); t.formatBytes({ format: "html" }); } },
  snapshots: { read(t) { t.screen(); t.replay(); t.replayBytes(); t.snapshot(); } },
};

function continueStream(prefix: string, suffix: string, columns: number, rows: number, reader: Reader) {
  const t = engine.createTerminal({ columns: 8, rows: 3 });
  const replies: string[] = [];
  try {
    t.onReply(bytes => replies.push(decoder.decode(bytes)));
    reader.start?.(t);
    t.write(prefix + C);
    reader.select?.(t);
    t.write(suffix);
    reader.read?.(t);
    t.resize(columns, rows);
    t.write("\x1b[?1049l" + query + "!" + query + D);
    return JSON.stringify([replies, t.screen({ scrollback: 32 }), t.format({ scrollback: 32 })]);
  } finally { t.dispose(); }
}

test("the host width is restored once per logical write, never at a staging or OSC boundary", () => {
  for (const tracked of [false, true]) {
    const t = engine.createTerminal({ columns: 80, rows: 3 });
    const replies: string[] = [];
    try {
      if (tracked) t.trackCommands(options);
      t.onReply(bytes => replies.push(decoder.decode(bytes)));
      // Both native windows and optional observation boundaries are internal.
      const chunk = "\x1b[?40h\x1b[?3h" + "\x00".repeat(65536) + C + "\x1b[120G" + query;
      t.write(new TextEncoder().encode(chunk));
      t.write("\x1b[1;120H" + query);
      expect(replies).toEqual(["\x1b[1;120R", "\x1b[1;80R"]);
    } finally { t.dispose(); }
  }
});

test("DECCOLM leaves readers and restored sessions on the host grid at every byte split", () => {
  const switchWidth = new TextEncoder().encode("\x1b[?40h\x1b[?3h\x1b[?40l");
  for (let at = 0; at <= switchWidth.length; at++) {
    const run = (observe: boolean) => {
      const t = engine.createTerminal({ columns: 80, rows: 3 });
      const replies: string[] = [];
      try {
        t.onReply(bytes => replies.push(decoder.decode(bytes)));
        if (observe) t.trackCommands(options);
        t.write(C + "previous");
        if (observe) t.setSelection({ start: point(1, 0), end: point(3, 0), rectangle: false });
        t.write(switchWidth.subarray(0, at));
        if (observe) t.screen();
        t.write(switchWidth.subarray(at));
        t.write("\x1b[120G" + query);
        expect(replies).toEqual(["\x1b[1;80R"]);
        t.restore(t.snapshot());
        t.resize(80, 4);
        t.write("!" + D + query);
        return [t.screen(), replies];
      } finally { t.dispose(); }
    };
    expect(run(true)).toEqual(run(false));
  }
});

for (const columns of [2, 3, 6, 9, 12, 16]) {
  test("observer parity across deletes, blank rows and reflow to " + columns + " columns", () => {
    const prefixes = ["", "a", "aaaa", "     ", "abcdefghi", "abcdefghi\x1b[2K",
      "abcdefghijklmno\r\nq\r\nr\r\ns", "\x1b[8G", "abcde\x1b[2K\r\n12345"];
    for (const prefix of prefixes) {
      for (const suffix of ["\r\nZ", "\r\x1b[2K\r\nZ", "\r\nA\r\nB\r\nC", "\x1b[2J\x1b[H", "\r\nZ\x1b[?1049h"]) {
        const run = (reader: Reader) => continueStream(prefix, suffix, columns, 3, reader);
        const control = run({});
        for (const [name, reader] of Object.entries(readers)) {
          expect(run(reader), JSON.stringify({ name, prefix, suffix, columns })).toBe(control);
        }
      }
    }
  }, 20_000);
}

test("even a height-only shrink cannot keep a blank row just because it was selected", () => {
  for (const rows of [1, 2, 4]) {
    const run = (reader: Reader) => continueStream("a", "\r\nZ", 8, rows, reader);
    for (const reader of Object.values(readers)) expect(run(reader)).toBe(run({}));
  }
});

test("mixed readers preserve replies and the next write across repeated reflow and history eviction", () => {
  const seed = "prior row\r\n".repeat(1_024);
  const burst = Array.from({ length: 2_048 }, (_, i) => "later row " + i + "\r\n").join("");
  function run(readers: "absent" | "active" | "disposed") {
    const t = engine.createTerminal({ columns: 120, rows: 4, scrollback: 100 });
    const replies: string[] = [];
    try {
      t.onReply(bytes => replies.push(decoder.decode(bytes)));
      if (readers !== "absent") t.trackCommands(options);
      t.write(seed + C + "x".repeat(121) + "\r\x1b[2K");
      if (readers !== "absent") {
        // Read and select the erased continuation while a command is still open.
        const view = t.screen();
        expect(view.history).toBeGreaterThan(0);
        expect(t.commands?.running).toBeDefined();
        t.setSelection({ start: point(0, view.top), end: point(3, view.top + 3), rectangle: false });
        t.scroll("top");
        expect(t.screen().lines[0].text).toBe("prior row");
        expect(t.search("prior row").length).toBeGreaterThan(0);
        t.scroll("bottom");
        t.screen({ scrollback: 8 });
        t.replayBytes({ scrollback: 16 });
        t.snapshot();
        if (readers === "disposed") {
          t.setSelection(null);
          t.commands?.dispose();
          expect(t.commands).toBeUndefined();
        }
      }
      t.resize(120, 2);
      t.resize(78, 6);
      t.write("\r\nZ\x1b[?1049hhi" + query);
      if (readers === "active") expect(t.screen().buffer).toBe("alternate");
      t.resize(82, 3);
      t.write("\x1b[?1049l" + query + burst + D);
      t.resize(120, 4);
      t.write(C + "漢" + query + "!" + query + D);
      if (readers === "active") expect(t.commands?.last()?.output).toEqual({ kind: "text", text: "漢!", complete: true });
      const text = t.format({ scrollback: Infinity });
      expect(text).not.toContain("prior row");
      expect(text).not.toContain("later row 0\n");
      expect(text).toContain("later row 2047\n漢!");
      expect(replies).toHaveLength(4);
      expect(replies.slice(-2)).toEqual(["\x1b[4;3R", "\x1b[4;4R"]);
      return { replies, text, screen: t.screen({ scrollback: 8 }) };
    } finally { t.dispose(); }
  }
  const control = run("absent");
  expect(run("active")).toEqual(control);
  expect(run("disposed")).toEqual(control);
});

const grid = { cols: 20, rows: 6 };
async function session(log: unknown[], onClientError = (_client: TerminalClient, _error: unknown) => {}) {
  return TerminalSessionHost.create({
    engine, onClientError, sessionId: "pty", initialGeometry: grid,
    pty: {
      write(data) { log.push(data); }, writeBytes(data) { log.push(data); },
      kill() { log.push("kill"); }, resize(size) { log.push(size); },
      pause() { log.push("pause"); }, resume() { log.push("resume"); },
    },
  });
}

test("passive observation preserves the next write, height-only shrink, reflow, replies and viewer frames", async () => {
  async function run(mode: "absent" | "active" | "disposed" | "failed" | "stalled") {
    const calls: unknown[] = [], frames: TerminalServerFrame[] = [];
    const host = await session(calls);
    const changes = mode === "absent" ? undefined : host.observe();
    const sample = async () => {
      if (!changes || mode !== "active") return;
      expect((await changes.next()).done).toBe(false);
      const bytes = host.formatBytes({ scrollback: 12 });
      structuredClone(bytes, { transfer: [bytes.buffer] });
      host.screen({ scrollback: 8 });
      host.search("row");
    };
    try {
      if (changes) await changes.next();
      expect(host.clientCount).toBe(0);
      // A sole stalled viewer with this much confirmed delivery debt would
      // pause the PTY. An idle local reader owes no confirmations.
      const chunk = "\0".repeat(65536);
      for (let i = 0; i < 8; i++) host.ingest(chunk);
      expect(calls).toEqual([]);
      host.attach({ send(frame) { if (frame.kind === "output") throw new Error("gone"); } }, grid, true);
      host.attach({ send(frame) { frames.push(frame); } }, grid, true);
      host.ingest("row ".repeat(40) + "\r\n\x1b[2K" + query);
      await sample();
      if (mode === "disposed") changes!.dispose();
      if (mode === "failed") {
        const monitor = async () => {
          for await (const _ of changes!) {
            host.screen();
            throw new Error("monitor failed");
          }
        };
        await expect(monitor()).rejects.toThrow("monitor failed");
      }
      host.setSizePolicy(() => ({ ...grid, rows: 3 }));
      await sample();
      host.setSizePolicy(() => ({ cols: 9, rows: 4 }));
      await sample();
      host.ingest("after reflow" + query + "\x1b[?1h");
      await sample();
      expect(host.sendInput({ type: "key", code: "ArrowUp" }).kind).toBe("accepted");
      host.ingest("!" + query);
      host.notifyExit(7);
      await sample();
      const callsAtExit = calls.length;
      host.ingest("tail" + query);
      await sample();
      expect(calls).toHaveLength(callsAtExit);
      const final = host.observe();
      const last = (await final.next()).value;
      final.dispose();
      return { calls, frames, last, clients: host.clientCount, screen: host.screen({ scrollback: 12 }) };
    } finally {
      changes?.dispose();
      host.dispose();
    }
  }
  const control = await run("absent");
  expect(control.clients).toBe(1);
  expect(control.calls).toContainEqual(new TextEncoder().encode("\x1bOA"));
  expect(control.calls.filter(data => typeof data === "string")).toHaveLength(3);
  for (const mode of ["active", "disposed", "failed", "stalled"] as const) {
    expect(await run(mode)).toEqual(control);
  }
});

test("a failed viewer cannot suppress healthy viewers, PTY replies or exit", async () => {
  async function run(fail?: string) {
    const writes: unknown[] = [];
    const host = await session(writes);
    const seen: TerminalServerFrame[] = [];
    try {
      if (fail) host.attach({ send(frame) {
        if (frame.kind === fail) throw new Error("gone");
      } }, grid, true);
      host.attach({ send: frame => seen.push(frame) }, grid, true);
      host.ingest("A" + query);
      host.ingest("B" + query);
      host.notifyExit(7);
      return { writes, seen, clients: host.clientCount };
    } finally { host.dispose(); }
  }
  const control = await run();
  expect(control.writes).toEqual(["\x1b[1;2R", "\x1b[1;3R"]);
  for (const kind of ["attached", "output", "exit"]) expect(await run(kind)).toEqual(control);
});

test("an exited process cannot receive input, replies, size, signal or flow-control operations", async () => {
  const calls: unknown[] = [], frames: TerminalServerFrame[] = [];
  const host = await session(calls);
  const client: TerminalClient = { send: frame => frames.push(frame) };
  try {
    host.notifyExit(0);
    host.attach(client, { cols: 48, rows: 12 }, false, undefined, { canDeferQueries: true });
    host.handle(client, { kind: "input", data: "x" });
    host.handle(client, { kind: "input", binary: true, data: "\xff" });
    host.handle(client, { kind: "kill" });
    host.handle(client, { kind: "viewport", viewport: { cols: 70, rows: 8 } });
    host.setSizePolicy(() => ({ cols: 30, rows: 10 }));
    host.ingest("tail" + query);
    host.notifyExit(2);
    expect(host.search("tail")).toHaveLength(1);
    expect(frames.map(f => f.kind)).toEqual(["attached", "exit", "output"]);
    expect(host.geometry).toEqual(grid);
  } finally { host.dispose(); }
  expect(calls).toEqual([]);
});

test("exit during a viewer callback cancels already queued PTY replies", async () => {
  const calls: unknown[] = [];
  const h = await session(calls);
  try {
    h.attach({ send(frame) { if (frame.kind === "output") h.notifyExit(0); } }, grid, true);
    const seen: string[] = [];
    h.attach({ send: frame => seen.push(frame.kind) }, grid, true);
    h.ingest(query + query);
    expect(seen).toEqual(["attached", "output", "exit"]);
    expect(calls).toEqual([]);
  } finally { h.dispose(); }
});

test("a reader tracking a blank or erased row through resize cannot change the next reply", () => {
  for (const row of [0, 1, 2]) {
    const run = (reading: boolean) => {
      const t = engine.createTerminal({ columns: 8, rows: 3 });
      const replies: string[] = [];
      try {
        t.onReply(bytes => replies.push(decoder.decode(bytes)));
        t.write("a\r\nZ");
        const resize = () => t.resize(8, 1);
        if (reading) t.followRow(row, resize);
        else resize();
        t.write(query + "!" + query);
        return [t.screen({ scrollback: 10 }), replies];
      } finally { t.dispose(); }
    };
    expect(run(true)).toEqual(run(false));
  }
});

test("queued and trailing replies cannot escape a closed program epoch", () => {
  const t = engine.createTerminal();
  const replies: string[] = [];
  try {
    t.onReply(bytes => { replies.push(decoder.decode(bytes)); t.endProgram(); });
    t.write(query + query);
    t.write("tail" + query);
    expect(replies).toEqual(["\x1b[1;1R"]);
    t.reset();
    t.write(query);
    expect(replies).toHaveLength(2);
  } finally { t.dispose(); }
});

test("a failed named viewer cannot corrupt a shared frame or lose its applied input on reconnect", async () => {
  const calls: unknown[] = [], errors: unknown[] = [], seen: TerminalServerFrame[] = [];
  const h = await session(calls, (client, error) => { errors.push([client, error]); });
  const failure = new Error("transport");
  const bad = { send(frame: TerminalServerFrame) {
    if (frame.kind !== "output") return;
    if (Reflect.set(frame, "data", "corrupt")) throw new Error("mutable");
    throw failure;
  } };
  const proposal = { viewer: "first", canDeferQueries: true };
  try {
    h.attach(bad, grid, false, undefined, proposal);
    h.attach({ send: f => seen.push(f) }, grid, true, undefined, { viewer: "second" });
    h.handle(bad, { kind: "input", data: "x", seq: 1 });
    h.ingest("first");
    h.ingest("second");
    await Promise.resolve();
    expect(errors).toEqual([[bad, failure]]);
    expect(seen.slice(1).map(f => f.kind === "output" && f.data)).toEqual(["first", "second"]);
    const replacement = { send: (f: TerminalServerFrame) => seen.push(f) };
    h.attach(replacement, grid, false, undefined, proposal);
    expect(seen.at(-1)).toMatchObject({ kind: "attached", inputApplied: 1 });
    h.handle(replacement, { kind: "input", data: "x", seq: 1 });
    expect(calls).toEqual(["x"]);
  } finally { h.dispose(); }
});

test("attaching during fanout cannot duplicate replayed output or exit", async () => {
  const h = await session([]);
  const seen: TerminalServerFrame[] = [];
  try {
    h.attach({ send(frame) {
      if (frame.kind !== "output" || frame.data !== "one") return;
      h.ingest("two");
      h.attach({ send(f) {
        seen.push(f);
        if (f.kind === "attached") h.notifyExit(0);
      } }, grid, true, undefined, { viewer: "late" });
    } }, grid, true);
    h.ingest("one");
    expect(seen.map(f => f.kind)).toEqual(["attached", "exit"]);
    expect(seen[0]).toMatchObject({ position: 2 });
    expect(seen[1]).toMatchObject({ position: 3 });
  } finally { h.dispose(); }
});

test("an exit inside a listener prevents queued shell marks from reopening the command index", () => {
  for (const maxOutputLength of [0, 64]) {
    const t = engine.createTerminal();
    try {
      const history = t.trackCommands({ ...options, maxOutputLength });
      t.onEvent(event => { if (event.type === "bell") t.endProgram(); });
      t.write(C + "finished" + D + "\x07" + C + "tail");
      expect(history.last()?.outcome).toBe("succeeded");
      expect(history.running).toBeUndefined();
    } finally { t.dispose(); }
  }
});

test("inspecting and evicting cached history leaves the next reflow, write, cursor and replies unchanged", async () => {
  const { exports: ex } = await instantiateEmulator();
  let failHistoryRead = false;
  const ghostty = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_grid_ref_cell(...args) {
      if (failHistoryRead) throw new Error("history reader failed");
      return ex.ghostty_grid_ref_cell(...args);
    },
  } });
  const seed = Array.from({ length: 1_024 }, (_, y) => `row ${y}\r\n`).join("");
  const burst = Array.from({ length: 4_096 }, (_, y) => `later ${y}\r\n`).join("");
  function run(reader: "absent" | "present" | "released" | "failed") {
    const t = new HeadlessTerminal(ghostty, { columns: 120, rows: 32, scrollback: 1_000 });
    const replies: string[] = [];
    try {
      t.onReply(bytes => replies.push(decoder.decode(bytes)));
      t.write(seed + "\x1b[?2048h");
      if (reader !== "absent") {
        const first = t.vt.getScrollbackLine(0);
        for (let y = 1; y < 96; y++) expect(t.vt.getScrollbackBufferRow(y)).toBeDefined();
        expect(t.vt.getScrollbackLine(0)).not.toBe(first);
        expect(t.vt["_renderState"]).toBeUndefined();
      }
      t.resize(120, 24);
      t.write(burst);
      if (reader !== "absent") {
        const row = t.vt.getScrollbackBufferRow(0)!;
        const text = row.cells.map(cell => String.fromCodePoint(cell.codepoint || 32)).join("").trimEnd();
        expect(text).toStartWith("later ");
      }
      if (reader === "released") t.vt.releaseCachedRows();
      if (reader === "failed") {
        failHistoryRead = true;
        try {
          expect(() => t.vt.getScrollbackBufferRow(1)).toThrow("history reader failed");
        } finally {
          failHistoryRead = false;
        }
        expect(t.vt.getScrollbackBufferRow(1)).toBeDefined();
      }
      t.resize(60, 24);
      t.write(query + "!" + query);
      return [t.vt.outputCursor(), t.screen({ scrollback: 32 }), t.format({ scrollback: 32 }), replies];
    } finally {
      t.dispose();
    }
  }
  const control = run("absent");
  for (const reader of ["present", "released", "failed"] as const) expect(run(reader)).toEqual(control);
});

test("bounded replay, a repeat and a failed read leave subsequent writes, reflow and replies unchanged", async () => {
  const { exports: ex } = await instantiateEmulator();
  let fail = false;
  const ghostty = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_formatter_format(...args) {
      if (fail) throw new Error("reader failed");
      return ex.ghostty_formatter_format(...args);
    },
  } });
  function run(observer: "absent" | "active" | "failed" | "disposed") {
    const t = new HeadlessTerminal(ghostty, { columns: 24, rows: 7, scrollback: 100 });
    const replies: string[] = [];
    try {
      t.onReply(bytes => replies.push(decoder.decode(bytes)));
      const seed = "a".repeat(23) + "漢👩‍💻\r\n";
      t.write(seed.repeat(22) + "\x1b[?2048h\x1b[3");
      if (observer === "active" || observer === "disposed") {
        const options = { scrollback: 30, maxBytes: 400 };
        const bytes = t.replayBytes(options);
        expect(t.replayBytes(options)).toEqual(bytes);
        if (observer === "disposed") {
          const viewer = new HeadlessTerminal(ghostty, { columns: 24, rows: 7 });
          try { viewer.write(bytes); }
          finally { viewer.dispose(); }
        }
      }
      if (observer === "failed") {
        fail = true;
        try { expect(() => t.replay({ scrollback: 1 })).toThrow("reader failed"); }
        finally { fail = false; }
      }
      t.write("1mX" + query);
      t.resize(24, 4);
      t.write("👀" + query);
      t.resize(17, 6);
      t.write("after" + query + "\x1b[?u");
      return { screen: t.screen({ scrollback: 100 }), replies, replay: t.replay() };
    } finally { t.dispose(); }
  }
  const control = run("absent");
  for (const observer of ["active", "failed", "disposed"] as const) expect(run(observer)).toEqual(control);
});
