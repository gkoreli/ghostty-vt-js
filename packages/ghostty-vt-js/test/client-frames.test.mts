/**
 * Tests for how a client applies a host's frame: the grid before the screen it replays, and `applied` once the terminal
 * shows what the frame says.
 *
 * Run: bun test test/client-frames.test.mts
 */

import { test } from "bun:test";
import { strict as assert } from "node:assert";

import { applyServerFrame } from "../src/client/frames.ts";
import { bytesToWire, snapshotToWire } from "../src/protocol/index.ts";
import { createTerminalScreen } from "../src/terminal-screen-emulator/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";

const record = () => {
  const done: string[] = [];
  return {
    done,
    terminal: {
      applyGeometry: (g: { cols: number; rows: number }) => done.push(`geometry ${g.cols}x${g.rows}`),
      write(data: string, ready?: () => void) {
        done.push(`write ${JSON.stringify(data)}`);
        ready?.();
      },
      showAttachment(data: string | Uint8Array, ready?: () => void) {
        done.push(typeof data === "string" ? `write ${JSON.stringify(data)}` : `restore ${[...data].join(",")}`);
        ready?.();
      },
    },
    applied: () => { done.push("applied"); },
    events: { onExit: (code: number | null) => done.push(`onExit ${code}`), onError: (message: string) => done.push(`onError ${message}`) },
  };
};

const attached = { kind: "attached", sessionId: "s", geometry: { cols: 80, rows: 24 } } as const;

test("attached: the grid, the screen, then applied", () => {
  const { done, terminal, events, applied } = record();
  applyServerFrame({ ...attached, replay: "\x1bcscreen" }, terminal, events, applied);
  assert.deepEqual(done, ["geometry 80x24", `write ${JSON.stringify("\x1bcscreen")}`, "applied"]);
});

test("attached with a snapshot: the grid, the snapshot's bytes restored, then applied", () => {
  const { done, terminal, events, applied } = record();
  applyServerFrame({ ...attached, snapshot: snapshotToWire(new Uint8Array([71, 0, 255, 1])) }, terminal, events, applied);
  assert.deepEqual(done, ["geometry 80x24", "restore 71,0,255,1", "applied"]);
});

test("VT replay bytes keep an unfinished code point in queue order and never enter the snapshot decoder", async () => {
  const terminal = await headlessTerminal();
  try {
    const history = terminal.trackCommands({ sessionId: "old", epoch: "before", capacity: 1 });
    const seen: string[] = [];
    const replay = Uint8Array.of(27, 99, 65, 240, 159);
    const rest = Uint8Array.of(146, 161, 66);
    terminal.write("\x1b]133;C\x07old\x1b]133;D;3\x07", () => {
      seen.push("old " + history.last()?.exitCode);
    });
    applyServerFrame({ ...attached, replay: bytesToWire(replay), encoding: "base64" }, terminal, {}, () => {
      seen.push(terminal.buffer.active.getLine(0)!.translateToString(true));
      assert.equal(terminal.commands, undefined);
    });
    applyServerFrame({ kind: "output", encoding: "base64", data: bytesToWire(rest) }, terminal, {}, () => seen.push("parsed"));
    assert.deepEqual(seen, []);
    await new Promise<void>((resolve) => terminal.write("", resolve));
    terminal.resize(80, 25);
    assert.deepEqual(seen, ["old 3", "A", "parsed"]);
    assert.equal(terminal.buffer.active.getLine(0)!.translateToString(true), "A💡B");
    assert.equal(history.last(), undefined);
  } finally {
    terminal.dispose();
  }
});

test("a host cannot send base64 as display text to a terminal that didn't request it", () => {
  const { terminal, done, applied, events } = record();
  assert.throws(() => applyServerFrame({ kind: "output", data: "eA==", encoding: "base64" }, terminal, events, applied), /byte output/);
  assert.throws(() => applyServerFrame({ ...attached, replay: "eA==", encoding: "base64" }, terminal, events, applied), /byte replay/);
  assert.deepEqual(done, ["geometry 80x24"]);
});

test("each other frame does its one thing, and is then applied", () => {
  const { done, terminal, events, applied } = record();
  for (const frame of [
    { kind: "geometry", geometry: { cols: 100, rows: 30 } },
    { kind: "output", data: "hi" },
    { kind: "exit", code: 2 },
    { kind: "error", message: "no such session" },
  ] as const) applyServerFrame(frame, terminal, events, applied);
  assert.deepEqual(done, [
    "geometry 100x30", "applied", `write "hi"`, "applied", "onExit 2", "applied",
    `write ${JSON.stringify("\r\n\x1b[31mno such session\x1b[0m\r\n")}`, "onError no such session", "applied",
  ]);
});

test("output on either side of a geometry decision parses at its own width", async () => {
  const terminal = await headlessTerminal();
  try {
    // CHA clamps to the right edge at parse time. Queue both writes and the resize in one turn.
    applyServerFrame({ kind: "output", data: "\x1b[999G#" }, terminal, {}, () => {});
    applyServerFrame({ kind: "geometry", geometry: { cols: 120, rows: 24 } }, terminal, {}, () => {});
    applyServerFrame({ kind: "output", data: "\r\n\x1b[999G!" }, terminal, {}, () => {});
    await new Promise<void>((resolve) => terminal.write("", resolve));
    assert.equal(terminal.cols, 120);
    terminal.resize(120, 25); // Paint the last write in the absence of an animation loop.
    assert.equal(terminal.buffer.active.getLine(0)?.getCell(79)?.getChars(), "#");
    assert.equal(terminal.buffer.active.getLine(1)?.getCell(119)?.getChars(), "!");
  } finally {
    terminal.dispose();
  }
});

test("a queued replay and a reattach each show their own screen and grid once applied", async () => {
  const terminal = await headlessTerminal();
  const screen = await createTerminalScreen({ columns: 80, rows: 24 });
  try {
    const seen: unknown[] = [];
    const applied = () => { seen.push([terminal.cols, terminal.buffer.active.getLine(0)?.translateToString(true)]); };
    const sessionId = "s";
    screen.write("ready\x1b]0;half a ti");
    const titles: string[] = [];
    terminal.onTitleChange((title) => titles.push(title));
    terminal.write("old");
    applyServerFrame({ kind: "attached", sessionId, geometry: { cols: 120, rows: 24 }, replay: "\x1bcfirst" }, terminal, {}, applied);
    // The second decision returns to the initial width before the first one has taken effect.
    applyServerFrame({ kind: "attached", sessionId, geometry: { cols: 80, rows: 24 }, snapshot: snapshotToWire(screen.snapshot()) }, terminal, {}, applied);
    applyServerFrame({ kind: "output", data: "tle\x07!" }, terminal, {}, () => {});
    assert.deepEqual(seen, []);
    await new Promise<void>((resolve) => terminal.write("", resolve));
    assert.deepEqual(seen, [[120, "first"], [80, "ready"]]);
    assert.deepEqual(titles, ["half a title"]);
  } finally {
    screen.dispose();
    terminal.dispose();
  }
});

test("a resize requested by an effect waits until the parse finishes, even on the last write", async () => {
  const terminal = await headlessTerminal();
  try {
    const order: string[] = [];
    terminal.onBell(() => terminal.resize(100, 24));
    terminal.onResize(() => order.push("resize"));
    await new Promise<void>((resolve) => terminal.write("\x07", () => {
      order.push("parsed");
      resolve();
    }));
    await new Promise<void>((resolve) => terminal.write("", resolve));
    assert.deepEqual(order, ["parsed", "resize"]);
  } finally {
    terminal.dispose();
  }
});
