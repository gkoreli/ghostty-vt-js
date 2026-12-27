// The protocol's rule 6: nothing goes missing between a viewer and a session unnoticed, whatever the network does.
import { describe, expect, spyOn, test } from "bun:test";

import { SessionViewer, type TerminalClientFrame, type TerminalServerFrame, type ViewerConnection } from "../src/protocol/index.ts";
import { TYPING_EXPIRES_MS, TYPING_KEPT_MOST, TYPING_RUN_MS } from "../src/protocol/typed-input.ts";
import { CONFIRM_EVERY } from "../src/server/delivery.ts";
import type { TerminalClient } from "../src/server/index.ts";
import { CELL, GRID, Page, program, random } from "./session-network.ts";

async function attached(echo?: boolean) {
  const at = await program(echo);
  const page = new Page(at.host);
  page.connect();
  page.settle();
  return { ...at, page, text: () => at.got.join("") };
}

describe("typing", () => {
  test("while disconnected arrives with what follows it", async () => {
    const { page, text } = await attached();
    page.type("rm ");
    page.settle();
    page.cut();
    page.type("draft-");
    page.connect();
    page.type("old");
    page.settle();
    page.type(".txt\r");
    page.settle();
    expect(text()).toBe("rm draft-old.txt\r");
    expect(page.lost).toBe(0);
  });

  test("before the first attach arrives", async () => {
    const { host, got } = await program();
    const page = new Page(host);
    page.type("l");
    page.connect();
    page.type("s\r");
    page.settle();
    expect(got.join("")).toBe("ls\r");
  });

  test("the program already has is not repeated, though the page never heard so", async () => {
    const { page, text } = await attached(false); // no echo, as for a password
    page.type("yes\r");
    page.up();
    page.cut();
    page.connect();
    page.settle();
    expect(text()).toBe("yes\r");
    expect(page.lost).toBe(0);
  });

  test("that waited too long is lost as a whole, the end of the run too, and the page is told once", async () => {
    const { page, text } = await attached();
    page.cut();
    page.type("rm ");
    page.clock = TYPING_EXPIRES_MS + 1;
    page.type("draft-");
    page.connect();
    page.settle();
    page.clock += TYPING_RUN_MS - 1;
    page.type("old.txt\r");
    page.settle();
    expect(text()).toBe("");
    expect(page.lost).toBe(1);
    page.clock += TYPING_RUN_MS;
    page.type("ls\r");
    page.settle();
    expect(text()).toBe("ls\r");
  });

  test("more than is kept is lost as a whole", async () => {
    const { page, text } = await attached();
    page.cut();
    page.type("a");
    page.viewer.input("b".repeat(TYPING_KEPT_MOST), "paste");
    page.connect();
    page.settle();
    expect(text()).toBe("");
    expect(page.lost).toBe(1);
  });

  test("for a session that is gone does not go to the one in its place", async () => {
    const { page } = await attached();
    page.cut();
    page.type("y\r");
    const next = await program();
    page.host = next.host;
    page.connect();
    page.settle();
    expect(next.got).toEqual([]);
    expect(page.lost).toBe(1);
    page.clock += TYPING_RUN_MS;
    page.type("ls\r");
    page.settle();
    expect(next.got.join("")).toBe("ls\r");
  });

  test("a last command that ends the session silently is not reported lost", async () => {
    const { page, host } = await attached(false);
    page.type("exit\r");
    page.settle();
    host.notifyExit(0);
    page.settle();
    page.cut();
    page.host = (await program()).host;
    page.connect();
    page.settle();
    expect(page.lost).toBe(0);
  });

  test("with a number missing is refused by the host, and the page is told", async () => {
    const { host, got } = await program();
    const frames: TerminalServerFrame[] = [];
    const client: TerminalClient = { send: (frame) => { frames.push(frame); } };
    host.handle(client, { kind: "attach", sessionId: "s", viewport: GRID, viewer: "v" });
    host.handle(client, { kind: "input", data: "a", seq: 1 });
    host.handle(client, { kind: "input", data: "c", seq: 3 });
    expect(got).toEqual(["a"]);
    expect(frames.at(-1)?.kind).toBe("error");
  });
});

test("the mouse, focus and answers belong to the moment: they are not sent late", async () => {
  const { page, text } = await attached();
  page.cut();
  for (const source of ["mouse", "focus", "reply"] as const) page.viewer.input(source, source);
  page.connect();
  page.settle();
  expect(text()).toBe("");
  expect(page.lost).toBe(0);
  page.viewer.input("now", "mouse");
  page.settle();
  expect(text()).toBe("now");
});

test("a size proposed while the host cannot hear it is proposed once it can", async () => {
  const { host } = await program();
  const page = new Page(host);
  page.connect();
  page.viewer.propose({ cols: 100, rows: 30 }, CELL);
  expect(page.connection!.up).toHaveLength(1);
  page.settle();
  expect(host.geometry).toEqual({ cols: 100, rows: 30 });
});

test("a new connection replaces the lost one, which no longer holds the size or reaches the program", async () => {
  const { page, host, text } = await attached();
  const old = page.connection!.client;
  page.cut();
  page.connect({ cols: 100, rows: 30 });
  page.settle();
  expect(host.clientCount).toBe(1);
  expect(host.geometry).toEqual({ cols: 100, rows: 30 });
  host.handle(old, { kind: "input", data: "late", seq: 1 });
  host.detach(old);
  expect(text()).toBe("");
  expect(host.clientCount).toBe(1);
});

test("a missing frame is noticed at the next one, and a new connection shows the right screen", async () => {
  const { page, host } = await attached();
  host.ingest("one\r\n");
  page.settle();
  host.ingest("two\r\n");
  page.connection!.down.shift();
  host.ingest("three\r\n");
  expect(page.down()).toBe(false);
  page.connect();
  page.settle();
  expect(page.screen.format()).toBe("one\ntwo\nthree");
});

test("a lost answer to the attach is noticed at the next output", async () => {
  const { page, host } = await attached();
  host.ingest("one\r\n");
  page.cut();
  page.connect();
  page.up();
  page.connection!.down.shift();
  host.ingest("two\r\n");
  expect(page.down()).toBe(false);
  page.connect();
  page.settle();
  expect(page.screen.format()).toBe("one\ntwo");
});

test("attaching again on the same connection goes on from where it was", async () => {
  const { page, host } = await attached();
  page.attachment!.attach({ viewport: GRID, canDeferQueries: true });
  host.ingest("one\r\n");
  page.settle();
  host.ingest("two\r\n");
  page.settle();
  expect(page.screens).toBe(2);
  expect(page.screen.screen()).toEqual(host["mirror"].screen());
});

test("a client that sends no name gets the frames it always got, and an older host gets the input it always got", async () => {
  const { host } = await program();
  const frames: TerminalServerFrame[] = [];
  host.handle({ send: (frame) => { frames.push(frame); } }, { kind: "attach", sessionId: "s", viewport: GRID });
  host.ingest("a");
  expect(Object.keys(frames[0]!).sort()).toEqual(["geometry", "kind", "replay", "sessionId"]);
  expect(frames[1]).toEqual({ kind: "output", data: "a" });

  const sent: TerminalClientFrame[] = [];
  let lost = 0;
  let clock = 0;
  const viewer = new SessionViewer({ sessionId: "s", onTypingLost: () => { lost += 1; }, now: () => clock });
  const connect = () => {
    const connection = viewer.connect((frame) => { sent.push(frame); });
    connection.attach({ viewport: GRID });
    return connection;
  };
  const welcome = (connection: ViewerConnection) => connection.receive({ kind: "attached", sessionId: "s", geometry: GRID, replay: "" });
  viewer.input("a", "keyboard");
  const first = connect();
  welcome(first);
  viewer.input("b", "keyboard");
  expect(sent.slice(1)).toEqual([{ kind: "input", data: "a" }, { kind: "input", data: "b" }]);
  // It cannot say what arrived, so nothing typed since is sent, and the rest of the run does not follow.
  first.detach();
  expect(lost).toBe(0);
  viewer.input("c", "keyboard");
  welcome(connect());
  viewer.input("d", "keyboard");
  expect(lost).toBe(1);
  clock += TYPING_RUN_MS;
  viewer.input("e", "keyboard");
  expect(sent.slice(4)).toEqual([{ kind: "input", data: "e" }]);
});

test("the late events of an old connection leave the new one alone", async () => {
  const { page, host, text } = await attached();
  const old = page.attachment!;
  const wire = page.connection!;
  page.connect();
  page.settle();
  old.detach();
  old.attach({ viewport: { cols: 9, rows: 9 } });
  expect(old.receive({ kind: "output", data: "late", position: 1 })).toBe(false);
  expect(wire.up).toEqual([]);
  page.type("ls\r");
  page.settle();
  expect(text()).toBe("ls\r");
  expect(host.geometry).toEqual(GRID);
});

test("a connection that missed a frame has ended: what is typed next waits for the new one", async () => {
  const { page, host, text } = await attached();
  const wire = page.connection!;
  host.ingest("one");
  wire.down.shift();
  host.ingest("two");
  expect(page.down()).toBe(false);
  page.type("ls\r");
  page.viewer.input("click", "mouse");
  expect(wire.up).toEqual([]);
  page.connect();
  page.settle();
  expect(text()).toBe("ls\r");
  expect(page.lost).toBe(0);
});

test("a watcher says so when it attaches, and then sends nothing, and loses nothing", async () => {
  const sent: TerminalClientFrame[] = [];
  let lost = 0;
  const viewer = new SessionViewer({ sessionId: "s", watch: true, onTypingLost: () => { lost += 1; } });
  for (const applied of [null, 0]) {
    viewer.input("a", "keyboard");
    const connection = viewer.connect((frame) => { sent.push(frame); });
    connection.attach({ viewport: GRID });
    connection.receive({ kind: "attached", sessionId: "s", geometry: GRID, replay: "", position: 0, inputApplied: applied });
    viewer.input("b", "keyboard");
    viewer.input("c", "mouse");
    viewer.propose({ cols: 9, rows: 9 }, CELL);
    connection.detach();
  }
  expect(sent.map((frame) => frame.kind)).toEqual(["attach", "attach"]);
  expect(sent.every((frame) => frame.kind === "attach" && frame.watch === true)).toBe(true);
  expect(lost).toBe(0);
});

/** What a network and a program do to one viewer in `steps` turns. `busy` is output that keeps the viewer busy. */
async function ordeal(seed: number, steps: number, busy = ""): Promise<Page> {
  const next = random(seed);
  const chance = (p: number) => next() < p;
  const at = await program(chance(0.7));
  const page = new Page(at.host);
  const clock = spyOn(performance, "now").mockImplementation(() => page.clock);
  const typedAt: number[] = [];
  for (let step = 0; step < steps; step++) {
    page.clock += Math.floor(next() * (chance(0.03) ? 40_000 : chance(0.2) ? 1_500 : 150));
    if (chance(0.35)) {
      page.type(`${typedAt.length},`);
      typedAt.push(page.clock);
    }
    if (chance(busy ? 0.7 : 0.2)) at.host.ingest(`${busy}out ${step}\r\n`);
    if (!page.connection) {
      if (chance(0.3)) page.connect({ cols: 20 + Math.floor(next() * 40), rows: 8 });
      continue;
    }
    if (chance(busy ? 0.01 : 0.04)) page.connection.dead = true;
    if (chance(busy ? 0.02 : 0.06)) page.cut();
    if (chance(busy ? 0.02 : 0.05)) page.connection?.down.splice(Math.floor(next() * page.connection.down.length), 1);
    for (let i = Math.floor(next() * 4); i > 0; i--) page.up();
    for (let i = Math.floor(next() * (busy ? 2 : 4)); i > 0; i--) page.down();
  }
  // The network recovers. Half the time the connection it left is still good, and what it lost shows at the next frame.
  if (page.connection?.dead || chance(0.5)) page.cut();
  const recover = () => {
    page.settle();
    if (page.connection) return;
    page.connect();
    page.settle();
  };
  recover();
  at.host.ingest("end");
  recover();
  clock.mockRestore();

  const got = at.got.join("").split(",").slice(0, -1).map(Number);
  let before = -1;
  let holes = 0;
  for (const token of [...got, typedAt.length]) {
    expect(token).toBeGreaterThan(before);
    if (token !== before + 1) {
      holes += 1;
      // What follows a loss is a new run, not the tail of the lost one.
      if (token < typedAt.length) expect(typedAt[token]! - typedAt[token - 1]!).toBeGreaterThanOrEqual(TYPING_RUN_MS);
    }
    before = token;
  }
  expect(page.lost).toBeGreaterThanOrEqual(holes);
  expect(page.screen.screen()).toEqual(at.host["mirror"].screen());
  page.screen.dispose();
  at.host.dispose();
  return page;
}

test("on a network that delays, cuts, goes dead and drops output: no hole, no repeat, and the right screen", async () => {
  for (let seed = 1; seed <= 300; seed++) await ordeal(seed, 150);
}, 30_000);

test("and the same when the program prints more than the viewer can take, so that it skips ahead", async () => {
  let skips = 0;
  for (let seed = 1; seed <= 40; seed++) skips += (await ordeal(seed, 60, "\x1b[m".repeat(CONFIRM_EVERY / 4))).skips;
  expect(skips).toBeGreaterThan(15);
}, 30_000);

test("legacy mouse bytes are transient and never advance a viewer's typing sequence", async () => {
  const writes: Uint8Array[] = [];
  const { host, got } = await program(false, { pty: {
    write: data => got.push(data), writeBytes: bytes => writes.push(bytes), resize() {}, kill() {},
  } });
  const page = new Page(host);
  const report = "\x1b[Ma\xc3\xa9".repeat(3);
  try {
    page.connect();
    page.settle();
    page.viewer.input(report, "mouse", true);
    page.settle();
    expect(writes).toEqual([Uint8Array.from(report, c => c.charCodeAt(0))]);
    page.cut();
    page.viewer.input(report, "mouse", true);
    page.connect();
    page.settle();
    const client = page.connection!.client;
    host.handle(client, { kind: "input", data: report, binary: true, seq: 1 });
    host.handle(client, { kind: "input", data: "界", binary: true });
    page.type("x");
    page.settle();
    expect(writes).toHaveLength(1);
    expect(got).toEqual(["x"]);
  } finally { host.dispose(); page.screen.dispose(); }
});

test("a text-only PTY reproduces complete UTF-8 packets and rejects an unrepresentable batch as a whole", async () => {
  const { host, page, got } = await attached(false);
  try {
    page.viewer.input("\x1b[Ma!!", "mouse", true);
    page.viewer.input("\x1b[Ma\xc3\xa9", "mouse", true);
    page.viewer.input("\x1b[Ma!!\x1b[Ma\x8f#", "mouse", true);
    page.up();
    page.up();
    page.up();
    expect(got.map(text => Buffer.from(text).toString("hex"))).toEqual(["1b5b4d612121", "1b5b4d61c3a9"]);
    expect(page.connection!.down.map(s => JSON.parse(s).kind)).toEqual(["error"]);
  } finally { host.dispose(); page.screen.dispose(); }
});
