/**
 * Tests for how `<GhosttyTerminal>` applies a host's frame: the grid before the screen it replays, and `onAttach`
 * called for the host's `attached` alone, after the screen is written, so a caller can say the terminal is back.
 *
 * Run: bun test test/server-frame.test.mts
 */

import { test } from "bun:test";
import { strict as assert } from "node:assert";

import { applyServerFrame } from "../src/react/server-frame.ts";
import { snapshotToWire } from "../src/protocol/index.ts";

const record = () => {
  const done: string[] = [];
  return {
    done,
    terminal: {
      applyGeometry: (g: { cols: number; rows: number }) => done.push(`geometry ${g.cols}x${g.rows}`),
      write: (data: string) => done.push(`write ${JSON.stringify(data)}`),
      restore: (snapshot: Uint8Array) => done.push(`restore ${[...snapshot].join(",")}`),
    },
    callbacks: { onAttach: () => done.push("onAttach"), onExit: (code: number | null) => done.push(`onExit ${code}`), onError: (message: string) => done.push(`onError ${message}`) },
  };
};

test("attached: the grid, the screen, then onAttach", () => {
  const { done, terminal, callbacks } = record();
  const attached = applyServerFrame({ kind: "attached", sessionId: "s", geometry: { cols: 80, rows: 24 }, replay: "\x1bcscreen" }, terminal, callbacks);
  assert.equal(attached, true, "an attach says so, so the backoff starts again");
  assert.deepEqual(done, ["geometry 80x24", `write ${JSON.stringify("\x1bcscreen")}`, "onAttach"], "the grid, then the screen, then onAttach");
});

test("attached with a snapshot: the grid, the snapshot's bytes restored, then onAttach", () => {
  const { done, terminal, callbacks } = record();
  const attached = applyServerFrame({ kind: "attached", sessionId: "s", geometry: { cols: 80, rows: 24 }, snapshot: snapshotToWire(new Uint8Array([71, 0, 255, 1])) }, terminal, callbacks);
  assert.equal(attached, true);
  assert.deepEqual(done, ["geometry 80x24", "restore 71,0,255,1", "onAttach"]);
});

test("other frames: as before, and never onAttach", () => {
  const { done, terminal, callbacks } = record();
  const frames = [
    { kind: "geometry", geometry: { cols: 100, rows: 30 } },
    { kind: "output", data: "hi" },
    { kind: "exit", code: 2 },
    { kind: "error", message: "no such session" },
  ] as const;
  assert.deepEqual(frames.map((frame) => applyServerFrame(frame, terminal, callbacks)), [false, false, false, false], "no other frame is an attach");
  assert.ok(!done.includes("onAttach"), "and none calls onAttach");
  assert.deepEqual(done, ["geometry 100x30", `write "hi"`, "onExit 2", `write ${JSON.stringify("\r\n\x1b[31mno such session\x1b[0m\r\n")}`, "onError no such session"], "each frame does what it did before");
});

test("no callbacks: an attach with none is fine", () => {
  const { done, terminal } = record();
  assert.equal(applyServerFrame({ kind: "attached", sessionId: "s", geometry: { cols: 1, rows: 1 }, replay: "" }, terminal, {}), true, "a caller with no callbacks is fine");
  assert.equal(done.length, 2);
});
