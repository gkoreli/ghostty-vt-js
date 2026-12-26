/**
 * The shared core of ADR-031 against the real engine: ranges, the terminal's selection, Ghostty's gesture, the
 * formatter's copy text, search and paste.
 */

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ghostty, type Terminal } from "../src/engine/ghostty.ts";
import { ptyString } from "../src/engine/encoding.ts";
import { mouseGoesToProgram } from "../src/browser-terminal/pointer.ts";
import { installEffects } from "../src/engine/vt/effects.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import { selectionContents, rangeText } from "../src/wasm/formatter.ts";
import { pasteIsSafe, pasteText, type PasteRequest } from "../src/wasm/paste.ts";
import { TerminalSearch } from "../src/wasm/search.ts";
import { rangeColumns, sameRange, type ScreenRange } from "../src/domain/screen-range.ts";
import { SelectionGesture, selectAll, setTerminalSelection, terminalSelection } from "../src/wasm/selection.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports });
});

function terminal(content: string, cols = 20, rows = 4, maxScrollback = 100): Terminal {
  const term = ghostty.createTerminal({ cols, rows, maxScrollback });
  term.write(content);
  return term;
}

const range = (sx: number, sy: number, ex: number, ey: number, rectangle = false): ScreenRange => ({ start: { x: sx, y: sy }, end: { x: ex, y: ey }, rectangle });

test("a range covers whole middle rows, part of its first and last, and one column span when rectangular", () => {
  const linear = range(5, 2, 3, 4);
  expect([1, 2, 3, 4, 5].map((row) => rangeColumns(linear, row, 10))).toEqual([null, [5, 9], [0, 9], [0, 3], null]);
  expect(rangeColumns(range(2, 7, 6, 7), 7, 10)).toEqual([2, 6]);
  expect([2, 3, 4].map((row) => rangeColumns(range(6, 2, 3, 4, true), row, 10))).toEqual([[3, 6], [3, 6], [3, 6]]);
  expect(rangeColumns(null, 0, 10)).toBeNull();
  expect([sameRange(linear, range(5, 2, 3, 4)), sameRange(linear, range(5, 2, 3, 4, true)), sameRange(null, null)]).toEqual([true, false, true]);
});

test("the terminal keeps its selection on its text as output scrolls it into history", () => {
  const term = terminal("alpha\r\nbeta\r\ngamma\r\ndelta", 20, 4, 100);
  const ex = ghostty.exports;
  setTerminalSelection(ex, term.handle, range(0, 1, 3, 1));
  expect([terminalSelection(ex, term.handle), rangeText(ex, term.handle, terminalSelection(ex, term.handle)!)]).toEqual([range(0, 1, 3, 1), "beta"]);
  term.write("\r\n" + Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\r\n"));
  // "beta" is in scrollback now, still screen row 1, and the selection is still on it.
  const kept = terminalSelection(ex, term.handle)!;
  expect([term.getScrollbackLength(), kept, rangeText(ex, term.handle, kept)]).toEqual([30, range(0, 1, 3, 1), "beta"]);
  // Once its page is pruned the engine moves the tracked ends to the first cell left (vt-1.0.2: Screen.selection
  // does not check garbage pins). Pinned so an engine release that changes it shows.
  for (let k = 0; k < 20; k++) term.write("\r\n" + Array.from({ length: 500 }, (_, i) => `more ${k} ${i}`).join("\r\n"));
  expect(terminalSelection(ex, term.handle)).toEqual(range(0, 0, 0, 0));
  setTerminalSelection(ex, term.handle, null);
  expect(terminalSelection(ex, term.handle)).toBeNull();
  // An end off the screen clears rather than installing half a range.
  setTerminalSelection(ex, term.handle, range(0, 0, 3, 0));
  setTerminalSelection(ex, term.handle, range(0, 0, 3, 999_999));
  expect(terminalSelection(ex, term.handle)).toBeNull();
  term.free();
});

test("copy text is Ghostty's: soft wraps joined, trailing blanks dropped, wide characters and graphemes whole", () => {
  const term = terminal("\x1b[31m漢字\x1b[0m ┌─┐ 🚀 é\r\n0123456789abcdefghijKLMN", 20, 4);
  const ex = ghostty.exports;
  expect(rangeText(ex, term.handle, range(0, 0, 19, 0))).toBe("漢字 ┌─┐ 🚀 é");
  // Row 1 wrapped after 20 columns into row 2: one line when copied.
  expect(rangeText(ex, term.handle, range(0, 1, 3, 2))).toBe("0123456789abcdefghijKLMN");
  // Soft-wrapped rows join even in a rectangle; separate lines stay separate.
  expect(rangeText(ex, term.handle, range(2, 1, 3, 2, true))).toBe("23MN");
  // Two more lines scroll the first row into history: "abcd" is screen row 3, "efgh" row 4.
  term.write("\r\nabcd\r\nefgh");
  expect(rangeText(ex, term.handle, range(1, 3, 2, 4, true))).toBe("bc\nfg");
  const [plain, rich] = selectionContents(ex, term.handle, range(0, 0, 3, 0));
  expect([plain.mime, rich.mime]).toEqual(["text/plain", "text/html"]);
  expect(new TextDecoder().decode(plain.data)).toBe("漢字");
  const html = new TextDecoder().decode(rich.data);
  expect([html.startsWith("<style>:root{--vt-palette-0: "), html.endsWith('<div style="display: inline;color: var(--vt-palette-1);">&#28450;&#23383;</div></div>')]).toEqual([true, true]);
  expect(selectAll(ex, term.handle)).toEqual(range(0, 0, 3, 4));
  term.free();
});

test("the HTML formatter neutralizes script links and percent-encodes UTF-8 in allowed links", () => {
  const term = terminal("\x1b]8;;javascript:example\x07bad\x1b]8;;\x07\x1b]8;;https://example.org/über\x07good\x1b]8;;\x07");
  const html = new TextDecoder().decode(selectionContents(ghostty.exports, term.handle, range(0, 0, 6, 0))[1].data);
  expect(html).toContain('<a href="#">bad</a>');
  expect(html).toContain('<a href="https://example.org/%C3%BCber">good</a>');
  term.free();
});

test("Shift selects locally unless a tracking program requests capture with XTSHIFTESCAPE", () => {
  const term = terminal("\x1b[?1000h");
  const routes = () => [false, true].map((shiftKey) => mouseGoesToProgram({ shiftKey }, term));
  expect(term.mouseShiftCapture()).toBeNull();
  expect(routes()).toEqual([true, false]);
  term.write("\x1b[>1s");
  expect(routes()).toEqual([true, true]);
  term.write("\x1b[?1000l");
  expect(routes()).toEqual([false, false]);
  term.write("\x1b[?1000h\x1b[>0s");
  expect(term.mouseShiftCapture()).toBe(false);
  expect(routes()).toEqual([true, false]);
  term.write("\x1b[>1s\x1bc\x1b[?1000h");
  expect(term.mouseShiftCapture()).toBeNull();
  expect(routes()).toEqual([true, false]);
  term.free();
});

test("Ghostty's gesture: a drag selects by cell, a double press the word, a triple press the line", () => {
  const term = terminal("  hey world\r\nsecond line", 20, 4);
  const ex = ghostty.exports;
  const gesture = new SelectionGesture(ex);
  const geometry = { columns: 20, cellWidth: 10, height: 40 };
  const repeat = { intervalNs: 500_000_000n, distance: 10 };
  const cell = (x: number, y: number) => ({ x, y });
  const at = (x: number, y: number) => ({ x: x * 10 + 2, y: y * 10 + 5 });

  expect(gesture.press(term.handle, cell(0, 0), at(0, 0), 1_000_000_000n, repeat)).toBeNull();
  const dragged = gesture.drag(term.handle, cell(4, 0), { x: 4 * 10 + 8, y: 5 }, geometry, false)!;
  expect([dragged, rangeText(ex, term.handle, dragged), gesture.dragged(term.handle), gesture.autoscroll(term.handle)]).toEqual([range(0, 0, 4, 0), "  hey", true, "none"]);
  gesture.release(term.handle, cell(4, 0));

  // Two presses 100 ms apart on "world": the second selects the word; a third, the line.
  expect(gesture.press(term.handle, cell(7, 0), at(7, 0), 3_000_000_000n, repeat)).toBeNull();
  gesture.release(term.handle, cell(7, 0));
  const word = gesture.press(term.handle, cell(7, 0), at(7, 0), 3_100_000_000n, repeat)!;
  gesture.release(term.handle, cell(7, 0));
  const line = gesture.press(term.handle, cell(7, 0), at(7, 0), 3_200_000_000n, repeat)!;
  expect([rangeText(ex, term.handle, word), rangeText(ex, term.handle, line)]).toEqual(["world", "  hey world"]);
  gesture.release(term.handle, cell(7, 0));

  // A press long after starts over; dragging above the grid wants the viewport scrolled up.
  expect(gesture.press(term.handle, cell(3, 1), at(3, 1), 9_000_000_000n, repeat)).toBeNull();
  gesture.drag(term.handle, cell(3, 0), { x: 35, y: -4 }, geometry, false);
  expect(gesture.autoscroll(term.handle)).toBe("up");
  gesture.release(term.handle, null);
  expect(gesture.autoscroll(term.handle)).toBe("none");
  gesture.free(term.handle);
  term.free();
});

test("a press with word behavior selects the word at once and drags by word, as a touch's long press (ADR-034)", () => {
  const term = terminal("alpha beta gamma delta", 30, 3);
  const ex = ghostty.exports;
  const gesture = new SelectionGesture(ex);
  const geometry = { columns: 30, cellWidth: 10, height: 30 };
  const repeat = { intervalNs: 500_000_000n, distance: 10 };
  const at = (x: number) => ({ x: x * 10 + 5, y: 5 });

  const word = gesture.press(term.handle, { x: 7, y: 0 }, at(7), 1_000_000_000n, repeat, "word")!;
  expect(rangeText(ex, term.handle, word)).toBe("beta");
  // Into "gamma": the selection grows to its end; back into "beta", to that word only.
  const grown = gesture.drag(term.handle, { x: 12, y: 0 }, at(12), geometry, false)!;
  expect(rangeText(ex, term.handle, grown)).toBe("beta gamma");
  const back = gesture.drag(term.handle, { x: 6, y: 0 }, at(6), geometry, false)!;
  expect(rangeText(ex, term.handle, back)).toBe("beta");
  gesture.release(term.handle, { x: 6, y: 0 });

  // The table is set on every press: a plain press after it selects nothing again.
  expect(gesture.press(term.handle, { x: 1, y: 0 }, at(1), 5_000_000_000n, repeat)).toBeNull();
  gesture.free(term.handle);
  term.free();
});

test("search steps through matches in scrollback, oldest last, and keeps its place for the same needle", () => {
  const term = terminal(["needle one", "hay", "needle two", "hay", "hay", "needle three"].join("\r\n"), 20, 3);
  const ex = ghostty.exports;
  const search = new TerminalSearch(ex, term.handle);
  const texts = (state: { match: ScreenRange | null }) => (state.match ? rangeText(ex, term.handle, state.match) : null);
  const first = search.find("NEEDLE", "older");
  expect([first.total, first.index, first.match]).toEqual([3, 0, range(0, 5, 5, 5)]);
  const second = search.find("NEEDLE", "older");
  const third = search.find("needle", "older");
  expect([second.index, second.match?.start.y, third.index, third.match?.start.y]).toEqual([1, 2, 2, 0]);
  expect([texts(first), texts(third)]).toEqual(["needle", "needle"]);
  expect(search.find("needle", "newer").index).toBe(1);
  expect(search.find("absent", "older")).toEqual({ total: 0, index: null, match: null });
  expect(search.find("", "older")).toEqual({ total: 0, index: null, match: null });
  search.free();
  term.free();
});

test("paste follows the modes and refuses what could inject commands until allowed", () => {
  const term = ghostty.createTerminal({ cols: 20, rows: 4, maxScrollback: 10 });
  const written: string[] = [];
  const effects = installEffects(ghostty.exports, term.handle, { onWritePty: (bytes) => written.push(ptyString(bytes)) });
  const paste = (text: string, allowUnsafe = false, source: PasteRequest["source"] = "clipboard") => {
    written.length = 0;
    const outcome = pasteText(ghostty.exports, term.handle, { text, allowUnsafe, source });
    return [outcome, written.join("")];
  };
  expect(paste("ls -la")).toEqual(["pasted", "ls -la"]);
  expect(paste("a\nb")).toEqual(["refused", ""]);
  expect(paste("a\nb", true)).toEqual(["pasted", "a\rb"]);
  // NUL and ESC become spaces; tab and BEL pass.
  expect(paste("tab\there\x07bell\x00nul\x1bx")).toEqual(["pasted", "tab\there\x07bell nul x"]);
  expect(paste("")).toEqual(["empty", ""]);
  // What onData carries is the text pasted: UTF-8 from the engine, decoded as UTF-8.
  expect(paste("漢字 🚀 é")).toEqual(["pasted", "漢字 🚀 é"]);
  term.write("\x1b[?2004h");
  expect(paste("a\nb")).toEqual(["pasted", "\x1b[200~a\nb\x1b[201~"]);
  expect(paste("x\x1b[201~rm -rf ~\n")).toEqual(["refused", ""]);
  expect(paste("x\x1b[201~rm", true)).toEqual(["pasted", "\x1b[200~x [201~rm\x1b[201~"]);
  expect([pasteIsSafe(ghostty.exports, "ok"), pasteIsSafe(ghostty.exports, "a\nb")]).toEqual([true, false]);
  effects.dispose();
  term.free();
});

test("bytes bound for the pty: UTF-8 as text, anything else one char per byte", () => {
  expect(ptyString(new TextEncoder().encode("\uFEFF漢\x1b[A"))).toBe("\uFEFF漢\x1b[A");
  // An X10 mouse press at column 129: 0xA1 is no UTF-8.
  expect(ptyString(Uint8Array.of(0x1b, 0x5b, 0x4d, 0x20, 0xa1, 0x21))).toBe("\x1b[M \xa1!");
});
