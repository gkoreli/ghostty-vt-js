// Which cells of a row are drawn together for the font's ligatures (ADR-036, src/domain/ligatures.ts).
import { expect, test } from "bun:test";
import { ligatureAt, type LigatureSequences, ligatureSequences, NO_LIGATURES, PROGRAMMING_LIGATURES, type LigatureRow } from "../src/domain/ligatures.ts";

const list = ligatureSequences(PROGRAMMING_LIGATURES);

function ligatureRanges(input: LigatureRow, sequences: LigatureSequences, cursor: number | null = null) {
  const ranges: number[][] = [];
  for (let x = 0; x < input.length; x++) {
    const match = ligatureAt(input, sequences, x, cursor ?? -1);
    if (match) {
      ranges.push([x, x + match.columns]);
      x += match.columns - 1;
    }
  }
  return ranges;
}
/** A row of plain cells, one character each, all in one style; a space is a blank. */
const row = (text: string, style: (x: number) => number | null = () => 0): LigatureRow => {
  const characters = [...text];
  return { length: characters.length, codepoint: x => characters[x] === " " ? 0 : characters[x]!.codePointAt(0)!, style };
};

test("a log row can reject every sequence without reading a single paint attribute", () => {
  const input = row("12:05:01 /tmp/reports/10 +7% #12:43", () => { throw Error("unexpected paint"); });
  expect(ligatureRanges(input, list)).toEqual([]);
  expect(ligatureRanges(row("->", x => x === 1 ? null : 7), list)).toEqual([]);
  expect(ligatureRanges(row("->", () => null), list)).toEqual([]);
  expect(ligatureRanges(row("x𝒜𝒝!"), ligatureSequences(["𝒜𝒝"]))).toEqual([[1, 3]]);
});

test("a sequence of the list on consecutive cells is one range; the longest at each column wins", () => {
  expect(ligatureRanges(row("a -> b"), list)).toEqual([[2, 4]]);
  expect(ligatureRanges(row("<!-- x === y"), list)).toEqual([[0, 4], [7, 10]]);
  expect(ligatureRanges(row("->->"), list)).toEqual([[0, 2], [2, 4]]);
  expect(ligatureRanges(row("if a <= b && c"), list)).toEqual([[5, 7]]);
  expect(ligatureRanges(row("plain text"), list)).toEqual([]);
});

test("a change of style, a blank or a spacer between the characters joins nothing", () => {
  expect(ligatureRanges(row("->", (x) => x), list)).toEqual([]);
  expect(ligatureRanges(row("- >"), list)).toEqual([]);
  expect(ligatureRanges(row("- >"), ligatureSequences(["->", "- >"]))).toEqual([]);
  // "<==" in one style and ">" in another: the shorter "<==" still joins.
  expect(ligatureRanges(row("<==>", (x) => (x < 3 ? 0 : 1)), list)).toEqual([[0, 3]]);
});

test("no range holds the cursor's column; a shorter sequence before it still joins", () => {
  expect(ligatureRanges(row("->"), list, 0)).toEqual([]);
  expect(ligatureRanges(row("->"), list, 1)).toEqual([]);
  expect(ligatureRanges(row("->"), list, 2)).toEqual([[0, 2]]);
  expect(ligatureRanges(row("<--"), list, 2)).toEqual([[0, 2]]);
  expect(ligatureRanges(row("a->"), list, null)).toEqual([[1, 3]]);
});

test("the sequences: VS Code's and xterm.js's 60, or any given; none joins nothing", () => {
  expect(PROGRAMMING_LIGATURES.length).toBe(60);
  expect(new Set(PROGRAMMING_LIGATURES).size).toBe(60);
  const own = ligatureSequences(["ab", "a", "ab", "→→"]);
  expect(ligatureRanges(row("xab→→"), own)).toEqual([[1, 3], [3, 5]]);
  expect(ligatureRanges(row("a"), own)).toEqual([]);
  expect(ligatureRanges(row("a -> b"), NO_LIGATURES)).toEqual([]);
  expect(ligatureRanges(row("a -> b"), ligatureSequences([]))).toEqual([]);
  expect(own.size).toBe(2);
  expect(own.get(97)).toHaveLength(1);
  expect(own.has(98)).toBe(false);
  for (const text of PROGRAMMING_LIGATURES) expect(ligatureAt(row(text), list, 0, -1)?.text).toBe(text);
});

test("a blank or a wide spacer cannot match an embedded zero in a custom sequence", () => {
  expect(ligatureRanges(row("a b"), ligatureSequences(["a\0b"]))).toEqual([]);
});

test("the shared matcher keeps the configured text and counts columns by code point", () => {
  const input = row("𝒜𝒝𝒞");
  const candidates = ligatureSequences(["𝒜𝒝", "𝒜𝒝𝒞"]);
  const longest = ligatureAt(input, candidates, 0, -1);
  expect(longest?.text).toBe("𝒜𝒝𝒞");
  expect(longest?.columns).toBe(3);
  expect(ligatureAt(input, candidates, 0, -1)).toBe(longest);
  expect(ligatureAt(input, candidates, 0, 2)?.text).toBe("𝒜𝒝");
  expect(ligatureAt(input, candidates, 0, 1)).toBeUndefined();
});
