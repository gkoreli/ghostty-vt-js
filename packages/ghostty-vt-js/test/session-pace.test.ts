// The protocol's rule 7: a viewer that falls behind skips ahead, and nobody else waits for it.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import { SessionViewer, type TerminalClientFrame, type TerminalServerFrame } from "../src/protocol/index.ts";
import { CONFIRM_EVERY } from "../src/server/delivery.ts";
import type { TerminalSessionHost } from "../src/server/index.ts";
import { CELL, GRID, Page, program } from "./session-network.ts";

/** The host's clock. */
let now = 0;
let clock: ReturnType<typeof spyOn>;
beforeEach(() => { now = 0; clock = spyOn(performance, "now").mockImplementation(() => now); });
afterEach(() => { clock.mockRestore(); });

/** Output that is confirmed by itself: one confirmation's worth, in lines that say which it is. */
const chunk = (n: number) => `chunk ${n}\r\n`.padEnd(CONFIRM_EVERY - 7, " \b") + "\r\nend\r\n";
const flood = (host: TerminalSessionHost, count: number, from = 0) => { for (let i = 0; i < count; i++) host.ingest(chunk(from + i)); };
const screenOf = (host: TerminalSessionHost) => host["mirror"].screen();

async function viewers(count: number, options?: Parameters<typeof program>[1]) {
  const at = await program(true, options);
  const pages = Array.from({ length: count }, () => new Page(at.host));
  for (const page of pages) {
    page.connect();
    page.settle();
  }
  return { ...at, pages, page: pages[0]!, other: pages[1]! };
}

test("a viewer that is late gets no more output, then the current screen, and the others get everything", async () => {
  const { host, page, other } = await viewers(2);
  flood(host, 3);
  other.settle();
  now = 2_001;
  flood(host, 10, 3);
  expect(page.connection!.down).toHaveLength(3);
  expect(other.connection!.down).toHaveLength(10);
  other.settle();
  // Its new screen waits until little is on the way, or a slow link would carry both.
  page.down();
  page.up();
  expect(page.connection!.down).toHaveLength(2);
  page.settle();
  expect([page.screens, other.screens]).toEqual([2, 1]);
  for (const { screen } of [page, other]) expect(screen.screen()).toEqual(screenOf(host));
  // And it goes on from there, one frame after the other.
  host.ingest("after");
  page.settle();
  expect(page.screen.screen()).toEqual(screenOf(host));
  expect(page.screens).toBe(2);
});

test("a viewer that is not late yet still takes a bounded part of the server's memory", async () => {
  const { host, page } = await viewers(1);
  flood(host, 200);
  // 1 Mi units, and the one that is too many.
  expect(page.connection!.down).toHaveLength(17);
  // A little less on the way is no reason to go on: what it was not sent is missing.
  page.down();
  page.up();
  flood(host, 1, 200);
  expect(page.connection!.down).toHaveLength(16);
  page.settle();
  expect(page.screens).toBe(2);
  expect(page.screen.screen()).toEqual(screenOf(host));
});

test("a skip in the middle of an escape sequence and of a history shows neither half, by replay or snapshot", async () => {
  const { host } = await program();
  const pages = [new Page(host), new Page(host, "0.0.1"), new Page(host, host["mirror"].engineVersion)];
  for (const page of pages) {
    page.connect();
    page.settle();
  }
  for (let round = 1; round <= 3; round++) {
    flood(host, 20);
    host.ingest("\x1b[2J\x1b[H\x1b[38;5;");
    for (const page of pages) page.settle();
    host.ingest(`196mred ${round}\x1b[0m done`);
    for (const page of pages) {
      page.settle();
      expect([page.screens, page.skips]).toEqual([1 + round, round]);
      expect(page.screen.screen()).toEqual(screenOf(host));
      expect(page.screen.screen().lines[0]!.text).toBe(`red ${round} done`);
    }
  }
});

test("a slow link with one thing on its way is not late: a new screen would take it as long", async () => {
  const { host, page } = await viewers(1);
  flood(host, 1);
  now = 60_000;
  host.ingest("$ ");
  page.settle();
  expect(page.screens).toBe(1);
  expect(page.screen.screen()).toEqual(screenOf(host));
});

test("a viewer that never confirms is an older one, and gets everything", async () => {
  const { host } = await program();
  const frames: TerminalServerFrame[] = [];
  host.handle({ send: (frame) => { frames.push(frame); } }, { kind: "attach", sessionId: "s", viewport: GRID, viewer: "old" });
  flood(host, 200);
  now = 60_000;
  flood(host, 1);
  expect(frames).toHaveLength(202);
});

test("maxLagMs Infinity sends everything, and asks for no confirmation", async () => {
  const { host, page } = await viewers(1, { maxLagMs: Infinity });
  flood(host, 200);
  now = 1e9;
  flood(host, 1);
  expect(page.connection!.down).toHaveLength(201);
  page.settle();
  expect(page.screens).toBe(1);
  page.viewer.input("x", "mouse");
  expect(page.connection!.up).toHaveLength(1);
});

test("maxLagMs Infinity with a program that can wait loses nothing, even of what it prints regardless", async () => {
  const { pauses, pty } = waiting();
  const { host, page } = await viewers(1, { pty, maxLagMs: Infinity });
  flood(host, 200);
  expect(pauses).toEqual(["pause"]);
  expect(page.connection!.down).toHaveLength(200);
  page.settle();
  expect(pauses).toEqual(["pause", "resume"]);
  expect(page.screens).toBe(1);
});

test("what is typed at a screen that is behind arrives once, in order, and is not reported lost", async () => {
  const { host, page, got } = await viewers(1);
  page.type("a");
  page.settle();
  flood(host, 2);
  now = 3_000;
  flood(host, 5);
  page.down();
  page.down();
  page.up();
  page.up();
  expect(JSON.parse(page.connection!.down[0]!).kind).toBe("attached");
  // The new screen arrives long after this left. On a new connection that would be too late to send it again.
  page.type("b");
  page.clock = 60_000;
  page.settle();
  page.type("c");
  page.settle();
  expect(got.join("")).toBe("abc");
  expect(page.lost).toBe(0);
  expect(page.screens).toBe(2);
});

test("the size and the exit it missed are part of what it is shown", async () => {
  const { host, page, other } = await viewers(2);
  flood(host, 2);
  other.settle();
  now = 3_000;
  other.viewer.propose({ cols: 100, rows: 30 }, CELL);
  other.settle();
  flood(host, 1);
  host.notifyExit(3);
  page.settle();
  other.settle();
  expect(page.screen.screen()).toEqual(screenOf(host));
  expect([page.screen.columns, page.screen.rows]).toEqual([100, 30]);
  // Behind once more, it is not told again.
  flood(host, 2);
  now = 6_000;
  flood(host, 1);
  page.settle();
  expect(page.screens).toBe(3);
  expect([page.exits, other.exits]).toEqual([[3], [3]]);
});

test("a viewer that reconnects while it is behind starts afresh", async () => {
  const { host, page } = await viewers(1);
  flood(host, 2);
  now = 3_000;
  flood(host, 3);
  page.cut();
  page.connect();
  page.settle();
  flood(host, 1);
  page.settle();
  expect(page.screens).toBe(2);
  expect(page.screen.screen()).toEqual(screenOf(host));
});

test("a skip keeps the history that the session keeps", async () => {
  const { host, page } = await viewers(1);
  host.ingest(Array.from({ length: 100 }, (_, i) => `line ${i}\r\n`).join(""));
  page.settle();
  // Two confirmations' worth that leaves the screen alone.
  for (let i = 0; i < 2; i++) host.ingest("\x1b[m".repeat(CONFIRM_EVERY / 2));
  now = 3_000;
  host.ingest("now");
  page.settle();
  expect(page.screens).toBe(2);
  expect(page.screen.screen({ scrollback: 200 })).toEqual(host["mirror"].screen({ scrollback: 200 }));
  expect(page.screen.screen({ scrollback: 200 }).lines[0]!.text).toBe("line 0");
});

/** A program that can wait, as node-pty's can. */
function waiting() {
  const pauses: string[] = [];
  return { pauses, pty: { write() {}, resize() {}, kill() {}, pause: () => { pauses.push("pause"); }, resume: () => { pauses.push("resume"); } } };
}

test("a program that can wait does so while every viewer has enough to do, and goes on at half of it", async () => {
  const { pauses, pty } = waiting();
  const { host, page, other } = await viewers(2, { pty });
  flood(host, 8);
  expect(pauses).toEqual(["pause"]);
  for (let i = 0; i < 3; i++) page.down();
  for (let i = 0; i < 3; i++) page.up();
  expect(pauses).toEqual(["pause"]);
  // One that keeps up is enough, however far the other one is.
  page.down();
  page.down();
  page.settle();
  expect(pauses).toEqual(["pause", "resume"]);
  flood(host, 4);
  page.settle();
  expect(pauses).toEqual(["pause", "resume"]);
  other.settle();
  expect([page.screens, other.screens]).toEqual([1, 1]);
  host.dispose();
});

test("a program never waits for a viewer whose pace is unknown, or for nobody", async () => {
  const { pauses, pty } = waiting();
  const { host, page } = await viewers(1, { pty });
  const old = { send() {} };
  host.handle(old, { kind: "attach", sessionId: "s", viewport: GRID, viewer: "old" });
  flood(host, 10);
  expect(pauses).toEqual([]);
  host.detach(old);
  expect(pauses).toEqual(["pause"]);
  host.detach(page.connection!.client);
  expect(pauses).toEqual(["pause", "resume"]);
  flood(host, 10);
  expect(pauses).toEqual(["pause", "resume"]);
});

test("a viewer that is gone holds the program for no longer than maxLagMs, and dispose lets it go", async () => {
  const { pauses, pty } = waiting();
  const { host, page } = await viewers(1, { pty, maxLagMs: 20 });
  flood(host, 8);
  expect(pauses).toEqual(["pause"]);
  now = 21;
  while (pauses.length < 2) await Bun.sleep(5);
  expect(pauses).toEqual(["pause", "resume"]);
  flood(host, 5);
  expect(page.connection!.down).toHaveLength(8);
  page.settle();
  expect(page.screen.screen()).toEqual(screenOf(host));
  flood(host, 8);
  expect(pauses).toEqual(["pause", "resume", "pause"]);
  host.dispose();
  expect(pauses).toEqual(["pause", "resume", "pause", "resume"]);
});

test("a failed PTY resume cannot keep a disposed session mirror alive", async () => {
  const { pauses, pty } = waiting();
  const { host } = await viewers(1, { pty: { ...pty, resume() { throw new Error("resume failed"); } } });
  flood(host, 8);
  expect(pauses).toEqual(["pause"]);
  expect(() => host.dispose()).toThrow("resume failed");
  expect(() => host.screen()).toThrow(/disposed/);
  expect(() => host.dispose()).not.toThrow();
});

test("a viewer confirms its screen and then each time enough has been applied, and an old connection confirms nothing", () => {
  const sent: TerminalClientFrame[] = [];
  const viewer = new SessionViewer({ sessionId: "s", onTypingLost() {} });
  const connect = (position: number) => {
    const connection = viewer.connect((frame) => { sent.push(frame); });
    connection.attach({ viewport: GRID });
    const screen: TerminalServerFrame = { kind: "attached", sessionId: "s", geometry: GRID, replay: "", position, inputApplied: 0, confirmEvery: 10 };
    connection.receive(screen);
    connection.applied(screen);
    return connection;
  };
  const connection = connect(5);
  const applied = () => sent.flatMap((frame) => (frame.kind === "applied" ? [frame.position] : []));
  for (const [i, data] of ["1234", "1234", "12", "1234567890", "1", "123456789"].entries()) {
    const frame: TerminalServerFrame = { kind: "output", data, position: 6 + i };
    expect(connection.receive(frame)).toBe(true);
    connection.applied(frame);
  }
  expect(applied()).toEqual([5, 8, 9, 11]);
  connect(20);
  connection.applied({ kind: "output", data: "1234567890", position: 12 });
  expect(applied()).toEqual([5, 8, 9, 11, 20]);
});
