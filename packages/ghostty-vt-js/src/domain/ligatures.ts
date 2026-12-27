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
 * The longest sequence starting at this column that the font can shape together (ADR-036).
 * Each renderer walks the row once. It can draw the returned text at the first cell and
 * keep painting the backgrounds and decorations of the remaining cells.
 */
export function ligatureAt(
  row: LigatureRow,
  sequences: LigatureSequences,
  x: number,
  cursorColumn: number,
): readonly string[] | undefined {
  if (x === cursorColumn || x + 1 >= row.length) return;
  const first = row.codepoint(x);
  if (!first) return;
  const candidates = sequences.byFirst.get(String.fromCodePoint(first));
  if (!candidates) return;

  // A colon in a timestamp or slash in a path rarely matches. Check text before resolving paint.
  candidate: for (const sequence of candidates) {
    const end = x + sequence.length;
    if (end > row.length || (cursorColumn >= x && cursorColumn < end)) continue;
    for (let i = 1; i < sequence.length; i++) {
      const codepoint = row.codepoint(x + i);
      if (!codepoint || codepoint !== sequence[i]!.codePointAt(0)) continue candidate;
    }
    const style = row.style(x);
    if (style === null) return;
    for (let i = x + 1; i < end; i++) {
      if (row.style(i) !== style) continue candidate;
    }
    return sequence;
  }
}
