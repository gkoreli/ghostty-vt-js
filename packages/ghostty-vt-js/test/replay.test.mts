/**
 * Tests for TerminalScreen.replay: a sequence that, written into another terminal of the same size, reconstructs this
 * one, its modes and cursor as well as its cells (Ghostty's formatter extras, formatter.h).
 *
 * Run: bun test test/replay.test.mts
 */

import { test } from "bun:test";
import { strict as assert } from "node:assert";

import { createHeadlessTerminal } from "../src/headless/index.ts";
import { TerminalSessionHost, type PtyHandle, type TerminalClient } from "../src/server/index.ts";
import type { TerminalServerFrame } from "../src/protocol/index.ts";
import { createTerminalScreen } from "../src/terminal-screen-emulator/index.ts";


/** What a full-screen agent TUI writes before it goes idle: the alternate screen, its own cursor drawn as an inverse
 * cell, the terminal's cursor hidden and parked at the caret, bracketed paste and application cursor keys on. */
const IDLE_FULL_SCREEN_PROMPT =
  "\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1h\x1b[1;1H> \x1b[7m \x1b[0mask a question \u21b5\x1b[1;3H";

const ROUND_TRIPS: Record<string, string> = {
  "an idle full-screen prompt": IDLE_FULL_SCREEN_PROMPT,
  "a shell with its cursor mid-line": "$ ls\r\nREADME.md  src\r\n$ git sta\x1b[3D",
  "a scrolling region and a styled cursor": "\x1b[2;3r\x1b[3;1Hline\x1b[1;32m",
  "a hyperlink left open": "\x1b]8;;https://example.com\x1b\\link",
};

/** Where a terminal of the same size has its cursor once it has read a replay. */
async function cursorAfter(replay: string) {
  const terminal = await createHeadlessTerminal({ columns: 40, rows: 6 });
  terminal.write(replay);
  const { x, y, visible } = terminal.screen().cursor!;
  terminal.dispose();
  return { x, y, visible };
}

/** The replay reconstructs the terminal: written into a terminal that showed something else, it leaves one whose own
 * replay is the same (a round trip). */
test("replay: a round trip through another terminal changes nothing", async () => {
  for (const [name, bytes] of Object.entries(ROUND_TRIPS)) {
    const source = await createTerminalScreen({ columns: 40, rows: 6 });
    source.write(bytes);
    const target = await createTerminalScreen({ columns: 40, rows: 6 });
    target.write("\x1b[?1000hstale content the replay must replace\r\n");
    target.write(source.replay());
    assert.equal(target.replay(), source.replay(), `${name}: the replayed terminal replays the same`);
    source.dispose();
    target.dispose();
  }
});

/** The state of the case that showed two cursors: the hidden cursor stays hidden, at the caret, on the alternate
 * screen, with the program's input modes. */
test("replay: an idle full-screen program's cursor stays hidden and at its caret", async () => {
  const screen = await createTerminalScreen({ columns: 40, rows: 6 });
  screen.write(IDLE_FULL_SCREEN_PROMPT);
  const replay = screen.replay();
  const cells = replay.indexOf("ask a question");

  assert.ok(replay.startsWith("\x1bc"), "it starts from a reset terminal");
  assert.ok(replay.includes("\x1b[?25l"), "the cursor the program hid stays hidden");
  assert.deepEqual(await cursorAfter(replay), { x: 2, y: 0, visible: false }, "the cursor ends at the caret, not after the last cell");
  assert.ok(replay.indexOf("\x1b[?1049h") < cells, "the alternate screen is entered before its cells are drawn");
  assert.ok(replay.includes("\x1b[?2004h") && replay.includes("\x1b[?1h"), "bracketed paste and application cursor keys stay on");
  assert.ok(!replay.includes("\x1b]4;"), "no palette: the viewer's theme owns the colors");
  screen.dispose();
});

/** A terminal nothing changed replays as before: RIS and its cells, with no modes. */
test("replay: a terminal at its defaults carries no modes", async () => {
  const screen = await createTerminalScreen({ columns: 40, rows: 6 });
  screen.write("plain");
  // eslint-disable-next-line no-control-regex -- Match the ESC prefix of a DEC private mode set or reset.
  assert.ok(!/\x1b\[\?\d+[hl]/.test(screen.replay()), "no mode at its default is emitted");
  screen.dispose();
});

/** A client that attaches while the program is idle gets the program's cursor state in its replay. */
test("replay: attaching to an idle program does not show a second cursor", async () => {
  const pty: PtyHandle = { write: () => {}, resize: () => {}, kill: () => {} };
  const host = await TerminalSessionHost.create({ sessionId: "s1", pty, initialGeometry: { cols: 40, rows: 6 } });
  host.ingest(IDLE_FULL_SCREEN_PROMPT);
  const frames: TerminalServerFrame[] = [];
  const client: TerminalClient = { send: (frame) => frames.push(frame) };
  host.attach(client, { cols: 40, rows: 6 });
  const attached = frames[0];
  assert.ok(attached?.kind === "attached" && attached.replay !== undefined, "a client that asks for no snapshot gets a replay");
  assert.deepEqual(await cursorAfter(attached.replay), { x: 2, y: 0, visible: false }, "the attach replay hides the cursor and parks it at the caret");
  host.dispose();
});


