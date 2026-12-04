// The preedit's layout (src/domain/preedit.ts), as Ghostty's preeditCallback and Preedit.range lay it out, with the
// engine's own widths (src/wasm/unicode.ts).
import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { placePreedit, preeditCells, preeditWidth, type PreeditCell } from '../src/domain/preedit.ts';
import type { GhosttyExports } from '../src/wasm/abi.ts';
import { compileFromBytes, instantiateModule } from '../src/wasm/compile.ts';
import { codepointWidth } from '../src/wasm/unicode.ts';

const narrow = (text: string): PreeditCell => ({ text, wide: false });
const wide = (text: string): PreeditCell => ({ text, wide: true });

describe("placement, Preedit.range's cases", () => {
  test('a narrow and a wide codepoint start at the cursor', () => {
    expect(placePreedit([narrow('a')], 2, 10)).toEqual({ column: 2, cells: [narrow('a')] });
    expect(placePreedit([wide('가')], 2, 10)).toEqual({ column: 2, cells: [wide('가')] });
  });
  test('at the right edge it shifts left', () => {
    expect(placePreedit([wide('가')], 9, 10)).toEqual({ column: 8, cells: [wide('가')] });
    expect(placePreedit([wide('日'), wide('本')], 8, 10)).toEqual({ column: 6, cells: [wide('日'), wide('本')] });
    // With one cell left, the codepoint that crosses the edge is kept and the ones before it are not.
    expect(placePreedit([wide('日'), wide('本')], 9, 10)).toEqual({ column: 8, cells: [wide('本')] });
  });
  test('wider than the row, it keeps the last codepoints', () => {
    const typed = [...'abcdefghijkl'].map(narrow);
    const placed = placePreedit(typed, 0, 10);
    // Ghostty keeps the codepoint that crossed the edge: eleven cells from column 0, the first one dropped.
    expect(placed).toEqual({ column: 0, cells: typed.slice(1) });
  });
  test('nothing to place stays at the cursor', () => {
    expect(placePreedit([], 4, 10)).toEqual({ column: 4, cells: [] });
  });
});

describe("cells, preeditCallback's widths", () => {
  let exports: GhosttyExports;
  beforeAll(async () => {
    const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, '../wasm/ghostty-vt.wasm'))));
    exports = instance.exports as unknown as GhosttyExports;
  });
  const cells = (text: string) => preeditCells(text, (cp) => codepointWidth(exports, cp));

  test('each codepoint with the width the engine prints it at', () => {
    expect(cells('にほん')).toEqual([wide('に'), wide('ほ'), wide('ん')]);
    expect(cells('ab')).toEqual([narrow('a'), narrow('b')]);
    expect(cells('👍')).toEqual([wide('👍')]);
  });
  test('zero-width codepoints are left out', () => {
    expect(cells('e\u0301')).toEqual([narrow('e')]);
    expect(cells('a\u200db')).toEqual([narrow('a'), narrow('b')]);
  });
  test('the width of a run', () => {
    expect(preeditWidth(cells('日本a'))).toBe(5);
  });
});
