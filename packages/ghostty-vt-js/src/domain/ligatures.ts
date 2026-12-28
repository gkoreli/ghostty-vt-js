/**
 * Ligatures as joined ranges (ADR-036): which cells of a row are drawn together, so that the browser's shaper forms
 * the font's ligature for them. A font that has no ligature for a joined sequence draws it as it draws its characters
 * one by one. No DOM, no engine, no font.
 */

/**
 * The sequences VS Code (`terminal.integrated.fontLigatures.fallbackLigatures`) and xterm.js's ligatures addon draw
 * together when they cannot read the font: Iosevka's `calt` set.
 */
export const PROGRAMMING_LIGATURES: readonly string[] = [
  '<--', '<---', '<<-', '<-', '->', '->>', '-->', '--->',
  '<==', '<===', '<<=', '<=', '=>', '=>>', '==>', '===>', '>=', '>>=',
  '<->', '<-->', '<--->', '<---->', '<=>', '<==>', '<===>', '<====>', '::', ':::',
  '<~~', '</', '</>', '/>', '~~>', '==', '!=', '/=', '~=', '<>', '===', '!==', '!===',
  '<:', ':=', '*=', '*+', '<*', '<*>', '*>', '<|', '<|>', '|>', '+*', '=*', '=:', ':>',
  '/*', '*/', '+++', '<!--', '<!---',
];

/** The two renderers can answer from their own frame without building a second row. */
export interface LigatureRow {
  readonly length: number;
  /** A single narrow codepoint. Zero excludes blanks, wide cells, spacers and multi-codepoint graphemes. */
  codepoint(x: number): number;
  /** Effective font and foreground. Invisible cells cannot join. Read only after a textual match. */
  style(x: number): string | number | null;
}

/** Compile the matching units once. Both renderers draw the original text without joining strings. */
interface Ligature {
  readonly text: string;
  readonly points: readonly number[];
  readonly columns: number;
}

/** Candidates by first code point, longest first. */
export type LigatureSequences = ReadonlyMap<number, readonly Ligature[]>;

/** No sequences: nothing joins. */
export const NO_LIGATURES: LigatureSequences = new Map();

/** The sequences to join, deduplicated, each of two characters or more, the longest tried first. */
export function ligatureSequences(sequences: readonly string[]): LigatureSequences {
  const byFirst = new Map<number, Ligature[]>();
  for (const text of new Set(sequences)) {
    const points = Array.from(text, character => character.codePointAt(0)!);
    if (points.length < 2) continue;
    const first = points[0]!;
    const list = byFirst.get(first) ?? [];
    list.push({ text, points, columns: points.length });
    byFirst.set(first, list);
  }
  for (const list of byFirst.values()) list.sort((a, b) => b.columns - a.columns);
  return byFirst;
}

/**
 * The longest sequence starting at this column that the font can shape together (ADR-036).
 * Each renderer walks the row once. It can draw the returned text at the first cell and
 * keep painting the backgrounds and decorations of the remaining cells.
 */
export function ligatureAt(
  row: LigatureRow,
  sequences: LigatureSequences,
  x: number,
  cursorColumn: number,
): Ligature | undefined {
  if (x === cursorColumn || x + 1 >= row.length) return;
  const first = row.codepoint(x);
  if (!first) return;
  const candidates = sequences.get(first);
  if (!candidates) return;

  // A colon in a timestamp or slash in a path rarely matches. Check text before resolving paint.
  candidate: for (const sequence of candidates) {
    const end = x + sequence.columns;
    if (end > row.length || (cursorColumn >= x && cursorColumn < end)) continue;
    for (let i = 1; i < sequence.columns; i++) {
      const codepoint = row.codepoint(x + i);
      if (!codepoint || codepoint !== sequence.points[i]) continue candidate;
    }
    const style = row.style(x);
    if (style === null) return;
    for (let i = x + 1; i < end; i++) {
      if (row.style(i) !== style) continue candidate;
    }
    return sequence;
  }
}
