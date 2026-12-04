/**
 * The text an input method is composing, as Ghostty lays it out (ADR-032 decision 3): `preeditCallback` in
 * `src/Surface.zig` turns it into cells, and `Preedit.range` in `src/renderer/State.zig` places them at the cursor.
 * Pure: the engine's width table comes in as a function.
 */

/** One codepoint of the preedit and whether it takes two cells. */
export interface PreeditCell {
  readonly text: string;
  readonly wide: boolean;
}

/** Where the preedit goes on the cursor's row: its first column, and the cells that fit from there. */
export interface PreeditPlacement {
  readonly column: number;
  readonly cells: readonly PreeditCell[];
}

/**
 * The preedit's cells: each codepoint with the width the terminal gives it, zero-width ones left out, as
 * `preeditCallback` does ("I've never seen a preedit text with a zero-width character").
 */
export function preeditCells(text: string, codepointWidth: (codepoint: number) => number): PreeditCell[] {
  const cells: PreeditCell[] = [];
  for (const character of text) {
    const width = codepointWidth(character.codePointAt(0)!);
    if (width > 0) cells.push({ text: character, wide: width >= 2 });
  }
  return cells;
}

/** The columns a run of preedit cells covers. */
export function preeditWidth(cells: readonly PreeditCell[]): number {
  return cells.reduce((width, cell) => width + (cell.wide ? 2 : 1), 0);
}

/**
 * Place the preedit at the cursor, as `Preedit.range` does: it starts at the cursor's column, shifts left when it would
 * pass the last column, and when it is wider than the row it keeps its last codepoints, the ones being typed.
 */
export function placePreedit(cells: readonly PreeditCell[], cursorColumn: number, columns: number): PreeditPlacement {
  const room = columns - cursorColumn;
  let kept = cells.length;
  let width = 0;
  for (let i = cells.length - 1; i >= 0; i--) {
    const next = width + (cells[i].wide ? 2 : 1);
    if (next > room) {
      // Ghostty keeps the codepoint that crossed the edge and shifts left for it.
      width = next;
      kept = cells.length - i;
      break;
    }
    width = next;
  }
  const shown = cells.slice(cells.length - kept);
  const end = width > 0 ? cursorColumn + width - 1 : cursorColumn;
  const shift = Math.max(0, end - (columns - 1));
  return { column: Math.max(0, cursorColumn - shift), cells: shown };
}
