// The screen as a value and keys by name (src/domain/screen.ts, src/domain/input.ts, src/engine/keys.ts): the rules
// that need no engine.
import { expect, test } from "bun:test";
import { cellsOf, LineBuilder, type CellAttributes } from "../src/domain/screen.ts";
import { parseKey } from "../src/engine/keys.ts";

const plain: CellAttributes = { style: {} };
const bold: CellAttributes = { style: { bold: true } };

test("cells that agree make one span, and a gap between them is spaces", () => {
  const line = new LineBuilder();
  line.add(0, 1, "a", bold);
  line.add(1, 1, "b", { style: { bold: true } });
  line.add(4, 1, "c", plain);
  expect(line.line(false)).toEqual({
    text: "ab  c",
    spans: [
      { x: 0, width: 2, cellWidth: 1, text: "ab", style: { bold: true } },
      { x: 2, width: 3, cellWidth: 1, text: "  c", style: {} },
    ],
    wraps: false,
  });
});

test("a cell with a background is there though it has no text; plain blanks at the end are not", () => {
  const line = new LineBuilder();
  line.add(0, 1, "a", plain);
  line.add(1, 1, "", { style: { background: 4 } });
  line.add(2, 1, " ", plain);
  const { text, spans } = line.line(false);
  expect(text).toBe("a");
  expect(spans.map(({ x, width }) => [x, width])).toEqual([[0, 1], [1, 1]]);
});

test("cells added together are what they are one by one, and a space with a mark on it is no blank", () => {
  const together = new LineBuilder();
  together.add(2, 1, "  a b ", plain, 6);
  together.add(8, 1, " \u0301", plain);
  together.add(9, 2, "漢字", plain, 2);
  together.add(13, 1, " x ", bold, 3);
  const apart = new LineBuilder();
  for (const [x, text] of [[4, "a"], [6, "b"], [8, " \u0301"]] as const) apart.add(x, 1, text, plain);
  for (const [x, text] of [[9, "漢"], [11, "字"]] as const) apart.add(x, 2, text, plain);
  for (const [x, text] of [[13, " "], [14, "x"], [15, " "]] as const) apart.add(x, 1, text, bold);
  expect(together.line(false)).toEqual(apart.line(false));
  expect(apart.line(false).spans.map(({ x, width, text }) => [x, width, text])).toEqual([
    [0, 8, "    a b "], [8, 1, " \u0301"], [9, 4, "漢字"], [13, 3, " x "],
  ]);
});

test("a line that wraps keeps the spaces at its end, since the text goes on after them", () => {
  const line = new LineBuilder();
  line.add(0, 1, "a", plain);
  expect(line.line(true, 4).text).toBe("a   ");
});

test("cellsOf gives each cell its columns: wide cells, clusters and characters outside the BMP", () => {
  const line = new LineBuilder();
  line.add(0, 2, "漢", plain);
  line.add(2, 2, "字", plain);
  line.add(4, 2, "👩‍🚀", plain);
  line.add(6, 1, "e\u0301", plain);
  line.add(7, 1, "𝒙", plain);
  line.add(8, 1, "y", plain);
  expect(cellsOf(line.line(false)).map(({ x, width, text }) => [x, width, text])).toEqual([
    [0, 2, "漢"], [2, 2, "字"], [4, 2, "👩‍🚀"], [6, 1, "e\u0301"], [7, 1, "𝒙"], [8, 1, "y"],
  ]);
});

test("parseKey reads Ghostty's names, W3C's and plain characters", () => {
  const key = (code: string, ...modifiers: string[]) => ({ type: "key", code, ...(modifiers.length > 0 ? { modifiers } : {}) });
  const names: Record<string, unknown> = {
    "ctrl+c": key("KeyC", "ctrl"),
    "ctrl+C": key("KeyC", "ctrl"),
    "shift+tab": key("Tab", "shift"),
    "alt+arrow_left": key("ArrowLeft", "alt"),
    up: key("ArrowUp"),
    ArrowUp: key("ArrowUp"),
    f5: key("F5"),
    Q: key("KeyQ", "shift"),
    "?": key("Slash", "shift"),
    "ctrl++": key("Equal", "ctrl", "shift"),
    "é": { ...key(""), text: "é" },
  };
  for (const [name, expected] of Object.entries(names)) expect(parseKey(name) as unknown, name).toEqual(expected);
});

test("parseKey says what is wrong with a name", () => {
  for (const [name, reason] of [["", /names no key/], ["ctrl", /names no key/], ["ctrl+ctrl+a", /twice/], ["a+b", /more than one/], ["esc", /no key "esc"/]] as const) {
    expect(() => parseKey(name), name).toThrow(reason);
  }
});
