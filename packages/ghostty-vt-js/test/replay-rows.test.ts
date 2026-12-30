import { beforeAll, expect, test } from "bun:test";
import { loadEngine, type Engine, type HeadlessTerminal } from "../src/headless/index.ts";

let engine: Engine;
beforeAll(async () => {
  engine = await loadEngine();
});

const view = (t: HeadlessTerminal) => t.screen({ scrollback: Infinity });

const link = "\x1b]8;;https://example.org/one\x1b\\";
const close = "\x1b]8;;\x1b\\";
const pen = "\x1b[1;2;3;4:3;5;7;8;9;53m\x1b[38;2;23;24;25m\x1b[48;5;0m\x1b[58;2;15;16;17m";
const cases = [
  ["overwritten wide glyph", 8, 4, "\t漢\rabcde", 16],
  ["erased wide glyph", 7, 6, "      漢\x1b[2K", 15],
  ["wide blank where text was deleted", 8, 4, "abcde\x1b[2C漢\bZ", 6],
  ["styled wide glyph on the alternate screen", 8, 6, "\x1b[?1049h\t\x1b[4m漢", 16],
  ["colored wrap on the last row", 8, 3, "\x1b[3;8H\x1b[44m漢\x1b[0m\rnext", 14],
  ["linked wrap on the alternate screen", 9, 4, "\x1b[?1049h\t" + link + "漢", 17],
  ["only a styled blank in a row", 8, 4, pen + "\t漢\rabc", 16],
  ["a new line severed a link", 8, 4, link + "\t漢\x1b[L", 12],
  ["a new line severed a styled wrap", 8, 4, pen + "\t漢\x1b[L", 6],
  ["the same link across rows", 8, 4, link + "abc\t漢\rabcde" + close, 16],
  ["an earlier link cannot fill an empty margin", 8, 4, "\x1b[?1049h\t漢\x1b[2Kabcdef\x1b[H" + link + "a", 16],
  ["an erase in a scrolling region", 7, 6, "xyz".repeat(20) + "\x1b[2;5r\x1b[2J", 15],
  ["the row before a cleared viewport", 8, 2, "12345678".repeat(3) + "X\x1b[2J", 13],
  ["erase above a cursor in a continuation", 6, 6, "0123456789".repeat(7) + "\x1b[2;2H\x1b[1J\x1b[J🌲", 13],
  ["a detached continuation under history", 8, 4, "abc\r\n12345678".repeat(4) + "12\x1b[3;5H\x1b[1J", 13],
  ["a linked spacer above an erased screen", 8, 5, "12345678901234" + link + "\x1b[8G漢\x1b[2S\x1b[1J", 10],
  ["a styled spacer above an erased screen", 8, 4, "123456789012\x1b[44m\x1b[8G漢\x1b[0m\x1b[2S\x1b[2J", 10],
  ["a plain spacer above an erased screen", 8, 4, "123456789012\x1b[8G漢\x1b[2S\x1b[2J", 10],
  ["an overwritten spacer above an erased screen", 8, 4, "123456789012\x1b[8G漢\rZ\x1b[2S\x1b[2J", 10],
  ["one column", 1, 3, "ab", 3],
] as const;
// An unread source and a real receiver. Include attributes on empty
// cells, wrap flags, history, cursor, modes and replies to the next query.
test.each(cases)("a replay preserves %s through the next write and reflow", (_name, columns, rows, input, width) => {
  const make = () => engine.createTerminal({ columns, rows, scrollback: 200 });
  const live = make(),
    source = make(),
    viewer = make();
  const terminals = [live, source, viewer];
  const replies = terminals.map((t) => {
    const out: number[][] = [];
    t.onReply((data) => out.push(Array.from(data)));
    return out;
  });
  try {
    live.write(input);
    source.write(input);
    viewer.write(source.replayBytes());
    const compare = () => {
      expect(view(source)).toEqual(view(live));
      expect(view(viewer)).toEqual(view(live));
      expect(replies[1]).toEqual(replies[0]);
      expect(replies[2]).toEqual(replies[0]);
    };
    compare();
    for (const t of terminals) t.write("XZ\x1b[6n");
    compare();
    for (const t of terminals) {
      t.resize(width, rows);
      t.write("!\x1b[6n");
    }
    compare();
    for (const t of terminals) {
      t.resize(width, rows + 2);
      t.write("?\x1b[6n");
    }
    compare();
  } finally {
    for (const t of terminals) t.dispose();
  }
});

test.each([
  ["an overwritten glyph", 12, "AB🌲\r", "👨🏻‍🎨"],
  ["the same glyph twice", 12, "AB👩‍💻\r", "👩‍💻"],
  ["a link containing the same joiner", 14, "\x1b]8;;https://example.org/👨🏻‍\x1b\\AB🤝\r", "👨🏻‍🎨"],
  ["another joined character to the left", 14, "👩‍💻AB🌲\x1b[3G", "👨🏻‍🎨"],
  ["the previous row's right edge", 4, "abcd⚡\x1b[1;3H", "👨🏻‍🎨"],
  ["a wide spacer at the margin", 3, "\x1b[44m\x1b[3G📝\x1b[H", "👨🏻‍🎨"],
] as const)("a split emoji remains separate from %s", (_label, columns, start, glyph) => {
  const bytes = new TextEncoder().encode(glyph);
  const joined = new TextEncoder().encode(glyph.slice(0, glyph.indexOf("\u200d") + 1)).length;
  for (let cut = joined; cut < bytes.length; cut++) {
    const source = engine.createTerminal({ columns, rows: 5 });
    const viewer = engine.createTerminal({ columns, rows: 5 });
    try {
      source.write(start);
      source.write(bytes.slice(0, cut));
      viewer.write(source.replayBytes());
      expect(view(viewer)).toEqual(view(source));
      for (const t of [source, viewer]) {
        t.write(bytes.slice(cut));
        t.write("Z");
      }
      expect(view(viewer)).toEqual(view(source));
      for (const t of [source, viewer]) {
        t.resize(columns + 8, 6);
        t.write("!");
      }
      expect(view(viewer)).toEqual(view(source));
    } finally {
      source.dispose();
      viewer.dispose();
    }
  }
});

test.each(["44", "48;2;8;26;34"])(
  "a bottom-right blank painted with SGR %s stays empty for the next character",
  (color) => {
    const source = engine.createTerminal({ columns: 6, rows: 2 });
    const viewer = engine.createTerminal({ columns: 6, rows: 2 });
    try {
      // Move an empty, colored spacer to the final row. Leave autowrap off
      // and change the pen before the viewer connects.
      source.write("\x1b[" + color + "m\x1b[1;6H漢\x1b[D\x1b[J\x1b[T\x1b[2;1H\x1b[?7l123🌲\x1b[0;45m");
      const next = new TextEncoder().encode("👨🏻‍🎨Z");
      source.write(next.slice(0, 2));
      viewer.write(source.replayBytes());
      expect(view(viewer)).toEqual(view(source));
      for (const t of [source, viewer]) t.write(next.slice(2));
      expect(view(viewer)).toEqual(view(source));
      for (const t of [source, viewer]) {
        t.resize(10, 4);
        t.write("!");
      }
      expect(view(viewer)).toEqual(view(source));
    } finally {
      source.dispose();
      viewer.dispose();
    }
  },
);
