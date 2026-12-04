/**
 * Grapheme widths by default (ADR-032 decision 6): mode 2027 as the reset default in the browser terminal's engine and
 * in the headless screen, as Ghostty's grapheme-width-method = unicode; legacy on request.
 */

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty, type Terminal } from "../src/browser-terminal/ghostty.ts";
import { installEffects } from "../src/browser-terminal/vt/effects.ts";
import { createTerminalScreen } from "../src/terminal-screen-emulator/index.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import { formatTerminal } from "../src/wasm/formatter.ts";
import type { GraphemeWidthMethod } from "../src/wasm/terminal.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports as never });
});

const FAMILY = "👨\u200d👩\u200d👧";
const FLAG = "🇯🇵";
const SKIN = "👍🏽";
const HEART = "❤️";
const SAMPLES = [FAMILY, FLAG, SKIN, HEART, "日"] as const;

/** The cells `text` takes in a terminal: where the cursor ends after writing it on an empty line. */
function cells(terminal: Terminal, text: string): number {
  // "X" lands one past the text; the formatter's line shows where, as columns of a 20-wide row of dots.
  terminal.write(`\r\x1b[2K${".".repeat(20)}\r${text}X`);
  const line = formatTerminal(ghostty.exports, terminal.handle, { format: 0, unwrap: false, trim: true }).split("\n")[0];
  const after = line.slice(line.indexOf("X") + 1);
  return 20 - after.length - 1;
}

const widths = (method?: GraphemeWidthMethod) => {
  const terminal = ghostty.createTerminal({ cols: 20, rows: 2, ...(method ? { graphemeWidthMethod: method } : {}) });
  const measured = SAMPLES.map((s) => cells(terminal, s));
  terminal.free();
  return measured;
};

test("by default each grapheme cluster takes its cells: emoji sequences two", () => {
  expect(widths()).toEqual([2, 2, 2, 2, 2]);
});

test("legacy measures each codepoint, as wcswidth does", () => {
  expect(widths("legacy")).toEqual([6, 4, 4, 1, 2]);
});

test("a program switches mode 2027 until a reset, which restores the default", () => {
  const terminal = ghostty.createTerminal({ cols: 20, rows: 2 });
  terminal.write("\x1b[?2027l");
  expect(cells(terminal, FAMILY)).toBe(6);
  terminal.write("\x1bc");
  expect(cells(terminal, FAMILY)).toBe(2);
  terminal.free();
  const legacy = ghostty.createTerminal({ cols: 20, rows: 2, graphemeWidthMethod: "legacy" });
  legacy.write("\x1b[?2027h");
  expect(cells(legacy, FAMILY)).toBe(2);
  legacy.write("\x1bc");
  expect(cells(legacy, FAMILY)).toBe(6);
  legacy.free();
});

test("a program that asks (DECRQM) hears the mode set, and reset under legacy", () => {
  const answer = (method: GraphemeWidthMethod) => {
    const terminal = ghostty.createTerminal({ cols: 20, rows: 2, graphemeWidthMethod: method });
    const written: string[] = [];
    const effects = installEffects(ghostty.exports, terminal.handle, { onWritePty: (bytes) => written.push(new TextDecoder().decode(bytes)) });
    terminal.write("\x1b[?2027$p");
    effects.dispose();
    terminal.free();
    return written.join("");
  };
  expect([answer("unicode"), answer("legacy")]).toEqual(["\x1b[?2027;1$y", "\x1b[?2027;2$y"]);
});

test("the headless screen measures as the browser terminal does", async () => {
  // Four columns: a skin-tone emoji and X fit in three cells, or the emoji fills the row and X wraps.
  const layout = async (method?: GraphemeWidthMethod) => {
    const screen = await createTerminalScreen({ columns: 4, rows: 2, ...(method ? { graphemeWidthMethod: method } : {}) });
    screen.write(`${SKIN}X`);
    const text = screen.render({ format: 0, unwrapSoftWraps: false, trimTrailingWhitespace: true });
    screen.dispose();
    return text;
  };
  expect(await layout()).toBe(`${SKIN}X`);
  expect(await layout("legacy")).toBe(`${SKIN}\nX`);
});
