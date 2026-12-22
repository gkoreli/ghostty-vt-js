// The protocol's rule 6: nothing goes missing between a viewer and a session unnoticed, whatever the network does.
import { beforeAll, describe, expect, test } from "bun:test";

import { loadEngine, type Engine, type HeadlessTerminal } from "../src/headless/index.ts";
import {
  SessionViewer, type TerminalClientFrame, type TerminalGrid, type TerminalServerFrame, type ViewerConnection,
} from "../src/protocol/index.ts";
import { TYPING_EXPIRES_MS, TYPING_KEPT_MOST, TYPING_RUN_MS } from "../src/protocol/typed-input.ts";
import { applyServerFrame } from "../src/react/server-frame.ts";
import { TerminalSessionHost, type TerminalClient } from "../src/server/index.ts";

const GRID: TerminalGrid = { cols: 40, rows: 8 };
const CELL = { width: 8, height: 16 };

let engine: Engine;
beforeAll(async () => { engine = await loadEngine(); });

/** A program that repeats its input on the screen when `echo` is on, and notes what it got. */
async function program(echo = true) {
  const got: string[] = [];
  const at = { got, echo, host: undefined! as TerminalSessionHost };
  at.host = await TerminalSessionHost.create({
    sessionId: "s", engine, initialGeometry: GRID,
    pty: { write: (data) => { got.push(data); if (at.echo) at.host.ingest(data); }, resize() {}, kill() {} },
  });
  return at;
}

/** One connection: two lines of frames, delivered when the test says so. */
class Connection {
  readonly up: string[] = [];
  readonly down: string[] = [];
  /** Takes frames and delivers none, and neither end knows. */
  dead = false;
  readonly client: TerminalClient = { send: (frame) => { if (!this.dead) this.down.push(JSON.stringify(frame)); } };
}

/** A page: a viewer and the terminal it keeps up to date. */
class Page {
  connection: Connection | null = null;
  attachment: ViewerConnection | null = null;
  lost = 0;
  clock = 0;
  readonly screen: HeadlessTerminal = engine.createTerminal({ columns: GRID.cols, rows: GRID.rows, scrollback: 0 });
  readonly viewer = new SessionViewer({
    sessionId: "s",
    onTypingLost: () => { this.lost += 1; },
    now: () => this.clock,
  });
  host: TerminalSessionHost;

  constructor(host: TerminalSessionHost) { this.host = host; }

  connect(viewport = GRID): void {
    const connection = this.connection = new Connection();
    this.attachment = this.viewer.connect((frame) => { if (!connection.dead) connection.up.push(JSON.stringify(frame)); });
    this.attachment.attach({ viewport, cellPixels: CELL, canDeferQueries: true });
  }
  cut(): void {
    this.connection = null;
    this.attachment?.detach();
  }
  type(data: string): void { this.viewer.input(data, "keyboard"); }
  up(): void {
    const frame = this.connection?.up.shift();
    if (frame) this.host.handle(this.connection!.client, JSON.parse(frame) as TerminalClientFrame);
  }
  /** False when the page gave the connection up. */
  down(): boolean {
    const text = this.connection?.down.shift();
    if (!text) return true;
    const frame = JSON.parse(text) as TerminalServerFrame;
    if (!this.attachment!.receive(frame)) {
      this.connection = null;
      return false;
    }
    applyServerFrame(frame, {
      applyGeometry: ({ cols, rows }) => this.screen.resize(cols, rows, CELL),
      write: (data) => this.screen.write(data),
      showAttachment: (data) => this.screen.write(data as string),
    }, {});
    return true;
  }
  settle(): void {
    for (let i = 0; i < 10_000 && this.connection && this.connection.up.length + this.connection.down.length > 0; i++) {
      this.up();
      this.down();
    }
  }
}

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

test("output on a new connection before its attach is answered is not taken for a gap", async () => {
  const { page, host } = await attached();
  host.ingest("one");
  page.settle();
  page.cut();
  page.connect();
  expect(page.attachment!.receive({ kind: "output", data: "two", position: 9 })).toBe(true);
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

/** Mulberry32: the same faults on every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("on a network that delays, cuts, goes dead and drops output: no hole, no repeat, and the right screen", async () => {
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed);
    const chance = (p: number) => next() < p;
    const at = await program(chance(0.7));
    const page = new Page(at.host);
    const typedAt: number[] = [];
    for (let step = 0; step < 150; step++) {
      page.clock += Math.floor(next() * (chance(0.03) ? 40_000 : chance(0.2) ? 1_500 : 150));
      if (chance(0.35)) {
        page.type(`${typedAt.length},`);
        typedAt.push(page.clock);
      }
      if (chance(0.2)) at.host.ingest(`out ${step}\r\n`);
      if (!page.connection) {
        if (chance(0.3)) page.connect({ cols: 20 + Math.floor(next() * 40), rows: 8 });
        continue;
      }
      if (chance(0.04)) page.connection.dead = true;
      if (chance(0.06)) page.cut();
      if (chance(0.05)) page.connection?.down.splice(Math.floor(next() * page.connection.down.length), 1);
      for (let i = Math.floor(next() * 4); i > 0; i--) page.up();
      for (let i = Math.floor(next() * 4); i > 0; i--) page.down();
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
  }
});
