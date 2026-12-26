/**
 * Physical row targets (src/wasm/terminal.ts). libghostty-vt's byte limit, 10,000 bytes and a single
 * page by default, no longer ends a terminal's history at about 800 lines whatever line limit is set.
 *
 * Run: bun test test/scrollback.test.mts
 */

import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty } from "../src/engine/ghostty.ts";
import { Engine } from "../src/headless/index.ts";
import { GhosttyTerminalData } from "../src/wasm/abi.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import { getScalar, withMemory } from "../src/wasm/conventions.ts";
import { newTerminal } from "../src/wasm/terminal.ts";

const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
const { exports } = instance;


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

test("before the row target is reached, history can span several pages", () => {
  const terminal = newTerminal(exports, 80, 24, 10_000);
  for (let i = 0; i < 10; i++) write(terminal, lines(1000, i * 1000));
  // 10,000 lines and the cursor's empty one: all but the 24 on the screen are history.
  assert.equal(scrollbackRows(terminal), 10_000 + 1 - 24, "every line scrolled off is kept");
  exports.ghostty_terminal_free(terminal);
});

test("a 2,000-line limit prunes 10,000 lines to about 2,000, at page granularity", () => {
  const terminal = newTerminal(exports, 80, 24, 2_000);
  for (let i = 0; i < 10; i++) write(terminal, lines(1000, i * 1000));
  const kept = scrollbackRows(terminal);
  // libghostty-vt prunes whole pages ("only prunes lines up to a page-granularity", terminal.h), so what is kept lands
  // near the limit, not on it: 1,955 at 80 columns on 1.0.2.
  assert.ok(kept > 1_800 && kept < 3_000, `a 2,000-line limit keeps about 2,000 lines, kept ${kept}`);
  exports.ghostty_terminal_free(terminal);
});

test("0 lines of scrollback keep none", () => {
  const terminal = newTerminal(exports, 80, 24, 0);
  write(terminal, lines(500));
  assert.equal(scrollbackRows(terminal), 0, "0 disables scrollback, as TerminalScreenConfig.maxScrollbackLines says");
  exports.ghostty_terminal_free(terminal);
});

test("the browser terminal's default scrollback keeps 10,000 lines at 200 columns", () => {
  const ghostty = Ghostty.fromInstance({ exports });
  // The browser Terminal's default `scrollback` option.
  const terminal = ghostty.createTerminal({ cols: 200, rows: 40, maxScrollback: 10_000 });
  for (let i = 0; i < 10; i++) terminal.write(lines(1000, i * 1000));
  assert.equal(terminal.scrollbackRows(), 10_000 + 1 - 40);
  terminal.free();
});


test("a short history survives repeated page evictions, including after width changes", () => {
  const t = Ghostty.fromInstance(instance).createTerminal({ cols: 80, rows: 20, maxScrollback: 100 });
  try {
    for (const cols of [80, 240, 40, 120]) {
      t.resize(cols, 20);
      t.write("\x1b[3J\x1b[2J\x1b[H");
      let min = Infinity, max = 0;
      for (let i = 0; i < 33; i++) {
        t.write(lines(513, i * 513));
        const depth = t.scrollbackRows();
        min = Math.min(min, depth);
        max = Math.max(max, depth);
        const cells = t.getScrollbackLine(depth - 1)!;
        const last = String.fromCodePoint(...cells.map(c => c.codepoint));
        assert.ok(last.startsWith(`line ${(i + 1) * 513 - 20} `), last);
      }
      assert.ok(min >= 100, `${cols} columns retained as few as ${min} rows`);
      assert.ok(max < 100 + 60_000 / cols, `${cols} columns retained up to ${max} rows`);
    }
  } finally { t.dispose(); }
});

test("snapshot adoption and reset use the receiver's history target, including zero", () => {
  const engine = new Engine(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm")));
  const source = engine.createTerminal({ columns: 160, rows: 20, scrollback: 10_000 });
  source.write(lines(2000));
  const snapshot = source.snapshot();
  source.dispose();
  for (const scrollback of [100, 0]) {
    const t = engine.createTerminal({ columns: 80, rows: 20, scrollback });
    try {
      t.restore(snapshot);
      for (const reset of [false, true]) {
        if (reset) t.reset();
        for (let i = 0; i < 12; i++) {
          t.write(lines(513, i * 513));
          const depth = t.screen().history;
          if (scrollback === 0) assert.equal(depth, 0);
          else assert.ok(depth >= 100 && depth < 1000, `unexpected history depth ${depth}`);
        }
      }
    } finally { t.dispose(); }
  }
});
