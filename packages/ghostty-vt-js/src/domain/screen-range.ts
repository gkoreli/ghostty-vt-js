/**
 * A range of terminal content: the value selections, search matches and (with OSC 133) command output share
 * (ADR-031). It depends on nothing, so the engine adapters, the renderers and the engine-blind GPU core all use it.
 *
 * Coordinates are the screen's: column `x`, row `y` counted from the oldest scrollback row
 * (`GHOSTTY_POINT_TAG_SCREEN`), which is what xterm.js and our `IBufferRange` call a buffer position.
 */

/** A cell on the screen: column `x`, row `y` counted from the oldest scrollback row. */
export interface ScreenCell {
  readonly x: number;
  readonly y: number;
}

/** Coordinates that can name a cell. Only the terminal can say if that cell still exists. */
export function isCellCoordinate(x: number, y: number): boolean {
  return Number.isInteger(x) && x >= 0 && x <= 0xffff && Number.isInteger(y) && y >= 0 && y <= 0xffff_ffff;
}

/** A range of cells, both ends included, `start` before `end` in reading order. */
export interface ScreenRange {
  readonly start: ScreenCell;
  readonly end: ScreenCell;
  /** A block with `start` and `end` at opposite corners, instead of text flowing from row to row. */
  readonly rectangle: boolean;
}

/** The first and last columns of `row` that `range` covers on a grid `columns` wide, or null when it misses the row. */
export function rangeColumns(range: ScreenRange | null, row: number, columns: number): readonly [number, number] | null {
  if (!range || row < range.start.y || row > range.end.y) return null;
  if (range.rectangle) return [Math.min(range.start.x, range.end.x), Math.max(range.start.x, range.end.x)];
  return [row === range.start.y ? range.start.x : 0, row === range.end.y ? range.end.x : columns - 1];
}

/** Whether two ranges cover the same cells the same way. */
export function sameRange(a: ScreenRange | null, b: ScreenRange | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.rectangle === b.rectangle && a.start.x === b.start.x && a.start.y === b.start.y && a.end.x === b.end.x && a.end.y === b.end.y;
}

/** `range` with its rows counted from `top` instead of from the oldest scrollback row. */
export function rangeFrom(range: ScreenRange | null, top: number): ScreenRange | null {
  if (!range) return null;
  return { start: { x: range.start.x, y: range.start.y - top }, end: { x: range.end.x, y: range.end.y - top }, rectangle: range.rectangle };
}
