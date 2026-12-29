import type { ScreenRange } from "../domain/screen-range.ts";

/** One physical buffer row. The text and its coordinates belong to the same read. */
export interface LineText {
  /** Complete graphemes and blank columns, including trailing spaces. */
  readonly text: string;
  /**
   * The cells covered by text.slice(start, end). Offsets count UTF-16 code units, as in a regex match.
   * A partial grapheme covers the whole cell, including both columns of a wide character.
   * An empty, reversed or out-of-bounds interval returns null.
   */
  range(start: number, end: number): ScreenRange | null;
}

/** The URL provider also accepts rows with only a code point per column. */
export interface TextRow {
  readonly length: number;
  getCell(x: number): { getCodepoint(): number; getChars?(): string; getWidth?(): number } | undefined;
}

/** Copy once so a provider can resolve a match asynchronously without reading a different frame. */
export function readLineText(line: TextRow, y: number): LineText {
  let text = "";
  // One UTF-16 unit in one cell is an identity mapping. Only index the suffix that needs it.
  const columns: number[] = [];
  for (let x = 0; x < line.length;) {
    const cell = line.getCell(x);
    const code = cell?.getCodepoint() ?? 0;
    const chars = code < 32 ? " " : cell?.getChars?.() || String.fromCodePoint(code);
    const width = cell?.getWidth?.() === 2 ? 2 : 1;
    if (columns.length || chars.length !== 1 || width !== 1) {
      for (let i = 0; i < chars.length; i++) columns.push(x);
    }
    text += chars;
    x += width;
  }
  // The first column beyond a match is also known when it reaches the right margin.
  const first = text.length - columns.length;
  columns.push(line.length);
  const column = (offset: number) => (offset < first ? offset : columns[offset - first]);
  return {
    text,
    range(start, end) {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > text.length)
        return null;
      while (column(end) === column(end - 1)) end++;
      return { start: { x: column(start), y }, end: { x: column(end) - 1, y }, rectangle: false };
    },
  };
}
