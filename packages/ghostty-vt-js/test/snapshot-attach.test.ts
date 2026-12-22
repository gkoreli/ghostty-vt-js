/**
 * Reattach by snapshot (ADR-032 decision 4): the session host sends its mirror's snapshot to a client of the same
 * engine version, the client restores it exactly, and anything else gets the VT replay.
 */

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty, type Terminal } from "../src/engine/ghostty.ts";
import { snapshotFromWire, snapshotToWire, type TerminalServerFrame } from "../src/protocol/index.ts";
import { TerminalSessionHost, type PtyHandle, type TerminalClient } from "../src/server/index.ts";
import { createTerminalScreen } from "../src/terminal-screen-emulator/index.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import { formatTerminal } from "../src/wasm/formatter.ts";
import { CONTINUATION_MAX_BYTES } from "../src/wasm/snapshot.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports as never });
});

const pty: PtyHandle = { write: () => {}, resize: () => {}, kill: () => {} };
const text = (terminal: Terminal) => formatTerminal(ghostty.exports, terminal.handle, { format: 0, unwrap: false, trim: true });

/** Attach one client and return the frame it gets. */
async function attachTo(output: string, engine: string | undefined, grid = { cols: 10, rows: 4 }) {
  const host = await TerminalSessionHost.create({ sessionId: "s", pty, initialGeometry: grid });
  host.ingest(output);
  const frames: TerminalServerFrame[] = [];
  const client: TerminalClient = { send: (frame) => frames.push(frame) };
  host.handle(client, { kind: "attach", sessionId: "s", viewport: grid, ...(engine === undefined ? {} : { engine }) });
  host.dispose();
  const attached = frames[0];
  if (attached?.kind !== "attached") throw new Error("no attached frame");
  return attached;
}

// Mouse SGR, a scrolling region with origin mode, a saved cursor, DEC graphics in G0, then a pending wrap: the
// state xterm.js#6232 and #6233 report a replay losing.
const STATE = "\x1b[?1000h\x1b[?1006h\x1b[2;4r\x1b[?6h\x1b[2;3H\x1b7\x1b[1;1H\x1b(0\x1b[4;1H0123456789";
const AFTER = "q\x1b8X";

test("the engine version is the library's own", () => {
  expect(ghostty.version).toMatch(/^\d+\.\d+\.\d+/);
});

test("a client of the host's engine gets a snapshot, and restores the terminal exactly", async () => {
  const attached = await attachTo(STATE, ghostty.version);
  expect(attached.replay).toBeUndefined();
  const { terminal } = ghostty.restoreTerminal(snapshotFromWire(attached.snapshot!));
  const original = ghostty.createTerminal({ cols: 10, rows: 4 });
  original.write(STATE);
  terminal.write(AFTER);
  original.write(AFTER);
  // Origin mode, the saved cursor, G0 and the pending wrap all hold: the same screen after the same input.
  expect(text(terminal)).toBe("\n\n01X3456789\n─");
  expect(text(terminal)).toBe(text(original));
  expect(terminal.hasMouseTracking()).toBe(true);
  terminal.free();
  original.free();
});

test("a client that asks for no snapshot, or runs another engine, gets the replay", async () => {
  for (const engine of [undefined, "0.0.1"]) {
    const attached = await attachTo(STATE, engine);
    expect(attached.snapshot).toBeUndefined();
    expect(attached.replay?.startsWith("\x1bc")).toBe(true);
  }
  // The pending wrap, G0 and origin mode hold. The saved cursor is what a replay cannot carry: X lands at the top left.
  const replayed = ghostty.createTerminal({ cols: 10, rows: 4 });
  replayed.write((await attachTo(STATE, undefined)).replay! + AFTER);
  expect(text(replayed)).toBe("X\n\n0123456789\n─");
  replayed.free();
});

test("an escape sequence a write left unfinished finishes in the restored terminal", async () => {
  const attached = await attachTo("hello\x1b]0;half a ti", ghostty.version);
  const { terminal } = ghostty.restoreTerminal(snapshotFromWire(attached.snapshot!));
  terminal.write("tle\x07");
  expect(terminal.getTitle()).toBe("half a title");
  expect(text(terminal)).toBe("hello");
  terminal.free();
});

test("past what the mirror keeps of an unfinished sequence, the client gets the replay", async () => {
  const screen = await createTerminalScreen({ columns: 10, rows: 4 });
  screen.write("\x1b]52;c;" + "A".repeat(CONTINUATION_MAX_BYTES + 1));
  expect(() => screen.snapshot()).toThrow(/ghostty_snapshot_encode_buf/);
  screen.dispose();
  const attached = await attachTo("\x1b]52;c;" + "A".repeat(CONTINUATION_MAX_BYTES + 1), ghostty.version);
  expect(attached.snapshot).toBeUndefined();
  expect(attached.replay?.startsWith("\x1bc")).toBe(true);
});

test("a snapshot crosses the wire as base64, byte for byte", async () => {
  const screen = await createTerminalScreen({ columns: 80, rows: 24, maxScrollbackLines: 2000 });
  for (let i = 0; i < 1000; i++) screen.write(`\x1b[3${i % 8}mline ${i} ${"x".repeat(60)}\x1b[0m\r\n`);
  const bytes = screen.snapshot();
  screen.dispose();
  // Past two of btoa's 32 KiB chunks.
  expect(bytes.length).toBeGreaterThan(0x10000);
  expect(snapshotFromWire(snapshotToWire(bytes))).toEqual(bytes);
  expect(JSON.parse(JSON.stringify({ snapshot: snapshotToWire(bytes) })).snapshot).toBe(snapshotToWire(bytes));
  // Where Uint8Array has no base64 of its own (Node 22), btoa and atob give the same text.
  const native = snapshotToWire(bytes);
  const prototype = Uint8Array.prototype as { toBase64?: unknown };
  const constructor = Uint8Array as { fromBase64?: unknown };
  const saved = [prototype.toBase64, constructor.fromBase64];
  delete prototype.toBase64;
  delete constructor.fromBase64;
  try {
    expect(snapshotToWire(bytes)).toBe(native);
    expect(snapshotFromWire(native)).toEqual(bytes);
  } finally {
    [prototype.toBase64, constructor.fromBase64] = saved;
  }
});
