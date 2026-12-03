/**
 * Scrollback keeps the lines asked for (src/wasm/terminal.ts): libghostty-vt's byte limit, 10,000 bytes and a single
 * page by default, no longer ends a terminal's history at about 800 lines whatever line limit is set.
 *
 * Run: bun test/scrollback.test.mts
 */

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty } from "../src/browser-terminal/ghostty.js";
import { GhosttyTerminalData } from "../src/wasm/abi.js";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.js";
import { getScalar, withMemory } from "../src/wasm/conventions.js";
import { newTerminal } from "../src/wasm/terminal.js";

const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
const { exports } = instance;

let passed = 0;
function ok(name: string): void {
  passed++;
  console.log(`✅ ${name}`);
}

/** `count` styled lines, each ending in CRLF, as a program's output scrolls. */
function lines(count: number, from = 0): Uint8Array {
  const text = Array.from({ length: count }, (_, i) => `line ${from + i} \x1b[3${i % 8}mcolored\x1b[0m\r\n`).join("");
  return new TextEncoder().encode(text);
}

function write(terminal: number, bytes: Uint8Array): void {
  withMemory(exports, bytes.length, (pointer) => {
    new Uint8Array(exports.memory.buffer).set(bytes, pointer);
    exports.ghostty_terminal_vt_write(terminal, pointer, bytes.length);
  });
}

function scrollbackRows(terminal: number): number {
  return getScalar(exports, "ghostty_terminal_get(SCROLLBACK_ROWS)", "u32", (out) => exports.ghostty_terminal_get(terminal, GhosttyTerminalData.SCROLLBACK_ROWS, out));
}

function testLinesAskedForAreKept(): void {
  const terminal = newTerminal(exports, 80, 24, 10_000);
  for (let i = 0; i < 10; i++) write(terminal, lines(1000, i * 1000));
  // 10,000 lines and the cursor's empty one: all but the 24 on the screen are history.
  assert.equal(scrollbackRows(terminal), 10_000 + 1 - 24, "every line scrolled off is kept");
  exports.ghostty_terminal_free(terminal);
  ok("10,000 lines of scrollback keep 10,000 lines, not the byte limit's one page");
}

function testTheLineLimitStillHolds(): void {
  const terminal = newTerminal(exports, 80, 24, 2_000);
  for (let i = 0; i < 10; i++) write(terminal, lines(1000, i * 1000));
  const kept = scrollbackRows(terminal);
  // libghostty-vt prunes whole pages ("only prunes lines up to a page-granularity", terminal.h), so what is kept lands
  // near the limit, not on it: 1,955 at 80 columns on 1.0.2.
  assert.ok(kept > 1_800 && kept < 3_000, `a 2,000-line limit keeps about 2,000 lines, kept ${kept}`);
  exports.ghostty_terminal_free(terminal);
  ok(`a 2,000-line limit prunes 10,000 lines to ${kept}`);
}

function testZeroKeepsNone(): void {
  const terminal = newTerminal(exports, 80, 24, 0);
  write(terminal, lines(500));
  assert.equal(scrollbackRows(terminal), 0, "0 disables scrollback, as TerminalScreenConfig.maxScrollbackLines says");
  exports.ghostty_terminal_free(terminal);
  ok("0 lines of scrollback keep none");
}

function testTheBrowserTerminalUsesTheSameRule(): void {
  const ghostty = Ghostty.fromInstance({ exports });
  // The browser Terminal's default `scrollback` option.
  const terminal = ghostty.createTerminal({ cols: 200, rows: 40, maxScrollback: 10_000 });
  for (let i = 0; i < 10; i++) terminal.write(lines(1000, i * 1000));
  assert.equal(terminal.scrollbackRows(), 10_000 + 1 - 40);
  terminal.free();
  ok("the browser terminal's default scrollback keeps 10,000 lines at 200 columns");
}

testLinesAskedForAreKept();
testTheLineLimitStillHolds();
testZeroKeepsNone();
testTheBrowserTerminalUsesTheSameRule();
console.log(`\n${passed} scrollback tests passed.`);
