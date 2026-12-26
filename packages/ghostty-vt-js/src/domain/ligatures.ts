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

/** A row's range of columns `[start, end)` drawn together. */
export type LigatureRange = readonly [start: number, end: number];

/** Sequences ready to match: each as its characters, longest first, by first character. */
export interface LigatureSequences {
  readonly byFirst: ReadonlyMap<string, ReadonlyArray<readonly string[]>>;
  /** Every character of every sequence: a cell holding any other joins nothing, and a renderer can skip it. */
  readonly characters: ReadonlySet<string>;
}

/** No sequences: nothing joins. */
export const NO_LIGATURES: LigatureSequences = { byFirst: new Map(), characters: new Set() };

/** The sequences to join, deduplicated, each of two characters or more, the longest tried first. */
export function ligatureSequences(sequences: readonly string[]): LigatureSequences {
  const byFirst = new Map<string, string[][]>();
  const used = new Set<string>();
  for (const sequence of new Set(sequences)) {
    const characters = [...sequence];
    if (characters.length < 2) continue;
    const list = byFirst.get(characters[0]!) ?? [];
    list.push(characters);
    byFirst.set(characters[0]!, list);
    for (const character of characters) used.add(character);
  }
  for (const list of byFirst.values()) list.sort((a, b) => b.length - a.length);
  return { byFirst, characters: used };
}

/**
 * The ranges of a row to draw together: a sequence on consecutive cells of one style, never holding the cursor's
 * column (Ghostty breaks its runs around the cursor, `font-shaping-break = cursor`). At each column the longest
 * sequence that fits wins, as in xterm.js; a range starts after the one before it ends.
 */
export function ligatureRanges(
  row: LigatureRow,
  sequences: LigatureSequences,
  cursorColumn: number | null = null,
): readonly LigatureRange[] {
  if (!sequences.byFirst.size) return NO_RANGES;
  let ranges: LigatureRange[] | undefined;
  for (let x = 0; x + 1 < row.length; x++) {
    const first = row.codepoint(x);
    if (!first || x === cursorColumn) continue;
    const candidates = sequences.byFirst.get(String.fromCodePoint(first));
    if (!candidates) continue;
    // Colons in timestamps and slashes in paths may start a sequence. Most
    // have no matching suffix. Avoid computing paint for any of those rows.
    candidate: for (const sequence of candidates) {
      const end = x + sequence.length;
      if (end > row.length) continue;
      if (cursorColumn !== null && cursorColumn >= x && cursorColumn < end) continue;
      for (let i = 1; i < sequence.length; i++) {
        if (row.codepoint(x + i) !== sequence[i]!.codePointAt(0)) continue candidate;
      }
      const style = row.style(x);
      if (style === null) break;
      for (let i = x + 1; i < end; i++) {
        if (row.style(i) !== style) continue candidate;
      }
      (ranges ??= []).push([x, end]);
      x = end - 1;
      break;
    }
  }
  return ranges ?? NO_RANGES;
}

const NO_RANGES: readonly LigatureRange[] = [];
