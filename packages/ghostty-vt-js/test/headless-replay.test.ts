// A replay makes another terminal show the same (HeadlessTerminal.replay): compared as screens, not as sequences, so
// what the formatter writes may change and what it means may not.
import { beforeAll, expect, test } from "bun:test";
import { cellsOf, loadEngine, type Engine, type HeadlessTerminal, type ReplayOptions, type Screen, type ScreenLine } from "../src/headless/index.ts";

let engine: Engine;
beforeAll(async () => {
  engine = await loadEngine();
});

const make = (columns = 20, rows = 6, scrollback = 1000) => engine.createTerminal({ columns, rows, scrollback });
const all = (terminal: HeadlessTerminal): Screen => terminal.screen({ scrollback: Infinity });

/** What `source` replays, in a terminal that showed something else. */
function replayed(source: HeadlessTerminal, options?: ReplayOptions): HeadlessTerminal {
  const target = make(source.columns, source.rows);
  target.write("\x1b]2;old\x07\x1b[?1000h\x1b[31mold\r\n\r\nold");
  target.write(source.replay(options));
  return target;
}

test.each([
  ["a shell with its cursor in the line", "$ ls\r\nREADME.md  src\r\n$ git sta\x1b[3D"],
  ["a full-screen program at rest", "\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1h\x1b[1;1H> \x1b[7m \x1b[0mask\x1b[1;3H"],
  ["a cursor of another shape", "\x1b[6 qx"],
  ["a blinking block", "\x1b[1 qx"],
  ["a title", "\x1b]2;vim – a.ts\x07"],
  ["a cursor past the last column", "\x1b[3;1H01234567890123456789"],
  ["origin mode in a scrolling region", "\x1b[2;4r\x1b[?6h\x1b[2;3Hx"],
  ["a sparse screen under history", `${"line\r\n".repeat(20)}\x1b[H\x1b[2Jtop\r\nnext`],
  ["backgrounds without text", "\x1b[44m\x1b[2J\x1b[2;3H"],
  ["a style and a link left open", "\x1b[1;32m\x1b]8;;https://ghostty.org\x1b\\link"],
])("a replay shows the same: %s", (_, output) => {
  const source = make();
  source.write(output);
  const target = replayed(source);
  expect(all(target)).toEqual(all(source));
  expect(source.replayBytes()).toEqual(new TextEncoder().encode(source.replay()));
  // And it goes on the same.
  for (const terminal of [source, target]) terminal.write("more\r\nand more");
  expect(all(target)).toEqual(all(source));
});

test("a replay goes on from the middle of any sequence, whatever is cut", () => {
  for (const sequence of [
    "\x1b[38;5;196mred", "\x1b[2;3Hx", "\x1b[?1049hx", "\x1b]2;a title\x07x", "\x1b]8;;https://ghostty.org\x1b\\link", "\x1b(0q",
    "\x1bP$qm\x1b\\x", "\x1b_Ga=q,i=1;AAAA\x1b\\x", "\x1b7\x1b[1;1Hx",
  ]) {
    for (let cut = 1; cut < sequence.length; cut++) {
      const source = make();
      source.write(`$ ${sequence.slice(0, cut)}`);
      const target = replayed(source);
      for (const terminal of [source, target]) terminal.write(`${sequence.slice(cut)} after`);
      expect(all(target), JSON.stringify([sequence, cut])).toEqual(all(source));
    }
  }
});

test("nor does the rest of a string too long to keep show up as text", () => {
  for (const [start, end] of [["\x1b]1337;File=inline=1:", "\x07"], ["\x1b]52;c;", "\x1b\\"], ["\x1b_Gf=100;", "\x1b\\"], ["\x1bP1$r", "\x1b\\"]] as const) {
    const source = make();
    source.write(`$ ${start}${"QUFB".repeat(30_000)}`);
    const target = replayed(source);
    for (const terminal of [source, target]) terminal.write(`${"QUFB".repeat(100)}${end}after`);
    expect(target.screen().lines[0]!.text, start).toBe("$ after");
    expect(all(target)).toEqual(all(source));
  }
});

test("half a character is left out, and the text goes on", () => {
  const source = make();
  const bytes = new TextEncoder().encode("a é");
  source.write(bytes.subarray(0, 3));
  expect(source.replay().endsWith("\ufffd")).toBe(false);
  expect(replayed(source).screen().lines[0]!.text).toBe("a");
});

test("byte replay reserves exactly the unfinished character before trimming history", () => {
  const encoder = new TextEncoder();
  const source = make(20, 3);
  try {
    for (const character of ["é", "漢", "😀"]) {
      const bytes = encoder.encode(character);
      for (let cut = 1; cut < bytes.length; cut++) {
        source.reset();
        source.write("log\r\n".repeat(12));
        source.write(bytes.subarray(0, cut));
        const exact = source.replayBytes({ scrollback: 3 });
        expect(exact.slice(-cut)).toEqual(bytes.slice(0, cut));
        expect(source.replayBytes({ maxBytes: exact.length })).toEqual(exact);
        expect(source.replayBytes({ maxBytes: exact.length - 1 })).toEqual(source.replayBytes({ scrollback: 2 }));
        const target = make(20, 3);
        try {
          target.write(exact);
          exact.fill(0);
          for (const terminal of [source, target]) terminal.write(bytes.subarray(cut));
          expect(target.screen().lines).toEqual(source.screen().lines);
          expect(target.screen().lines.at(-1)?.text).toBe(character);
        } finally { target.dispose(); }
      }
    }
  } finally { source.dispose(); }
});

test("long lines stay whole, so the replay wraps with its terminal", () => {
  const source = make(10);
  source.write("a long line that was broken twice\r\nshort");
  const target = replayed(source);
  for (const terminal of [source, target]) terminal.resize(40, 6);
  expect(target.screen().lines[0]!.text).toBe("a long line that was broken twice");
  expect(all(target)).toEqual(all(source));
});

test("a title cannot carry a sequence of its own", () => {
  const source = make();
  source.write("\x1b]2;a\u009b31mb\x07");
  expect(source.replay()).not.toMatch(/\u009b/);
});

test("history is limited by rows", () => {
  const source = make(20, 3);
  source.write(Array.from({ length: 50 }, (_, i) => `row ${i}`).join("\r\n"));
  for (const scrollback of [0, 1, 7, 47, 1000]) {
    const kept = Math.min(scrollback, 47);
    const target = replayed(source, { scrollback });
    expect(target.screen().history).toBe(kept);
    expect(all(target).lines).toEqual(all(source).lines.slice(47 - kept));
  }
});

test("history gives way to a size limit, oldest first, and the screen never does", () => {
  const source = make(20, 3);
  source.write(Array.from({ length: 500 }, (_, i) => `\x1b[3${i % 8}mrow ${i} é\x1b[0m`).join("\r\n"));
  const size = (options?: ReplayOptions) => new TextEncoder().encode(source.replay(options)).length;
  expect(size({ maxBytes: size() })).toBe(size());
  for (const maxBytes of [300, 1000, 5000]) {
    const { history } = replayed(source, { maxBytes }).screen();
    // As much history as fits, and not a row less.
    expect(size({ scrollback: history })).toBeLessThanOrEqual(maxBytes);
    expect(size({ scrollback: history + 1 })).toBeGreaterThan(maxBytes);
  }
  const target = replayed(source, { maxBytes: 1 });
  expect(target.screen().history).toBe(0);
  expect(target.screen().lines).toEqual(source.screen().lines);
});

test.each([
  ["the next row was scrolled away", "\x1b[1;2rabcdefghijklmnopqrstuvwxyz\x1b[2;1H\n\x1b[r\x1b[2;1H\x1b[Knew"],
  ["the next row was erased at its start", "abcdefghijklmnopqrst     uvw\x1b[1K"],
  ["the text has a background at the bottom", "\x1b[6;1H\x1b[42mabcdefghijklmnopqrstuvwxyz"],
  ["wrapping was turned off since", "abcdefghijklmnopqrstuvwxyz\x1b[?7l"],
  ["a wide character did not fit", "abcdefghijklmnopqrs\u6f22\u5b57"],
])("a broken line is replayed as it is where %s", (_, output) => {
  const source = make();
  source.write(output);
  expect(all(replayed(source))).toEqual(all(source));
});

/** A row's cells, without the blank ones: whether a row that is marked as wrapped has them at its end may differ. */
const cells = (line: ScreenLine) => cellsOf(line).filter((cell) => cell.text !== " " || cell.link || Object.keys(cell.style).length > 0);

/**
 * Random output, replayed. Left out of the output is what a replay does not carry: the saved cursor, the screen behind
 * a full-screen program (`CSI ? 1049 l`) and the shell's marks.
 */
test.each([1, 2, 3, 4, 5, 6])("random screens survive a replay (%i)", (start) => {
  let seed = start * 7919;
  const below = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  const pick = <T,>(values: readonly T[]): T => values[below(values.length)]!;
  const pieces: (() => string)[] = [
    () => "abcdefghijklmnop".slice(0, 1 + below(16)), () => "word ".repeat(1 + below(8)), () => "\u6f22\u5b57\u{1f600}".repeat(1 + below(5)),
    () => "\r\n".repeat(1 + below(4)), () => "\t", () => "e\u0301",
    () => `\x1b[${pick(["0", "1", "3", "4:3", "7", "9", "31", "42", "38;5;200", "48;2;9;8;7", "58;5;3", "53"])}m`,
    () => `\x1b[${1 + below(6)};${1 + below(20)}H`, () => `\x1b[${below(4)}${pick([..."ABCDKJLMPX@S"])}`, () => `\x1b[${below(7)} q`,
    () => `\x1b[?${pick([6, 7, 25, 1000, 1004, 2004, 69])}${pick(["h", "l"])}`, () => `\x1b[${1 + below(3)};${4 + below(3)}r`,
    () => pick(["\x1b]8;;https://a.b\x07", "\x1b]8;;\x07", "\x1b(0", "\x1b(B", "\x1b[4h", "\x1b[4l"]), () => `\x1b]2;t${below(9)}\x07`, () => `\x1b]7;file:///${below(9)}\x07`,
  ];
  const [source, target] = [make(), make()];
  for (let run = 0; run < 150; run++) {
    source.reset();
    const output = Array.from({ length: 1 + below(30) }, () => pick(pieces)()).join("");
    source.write(output);
    target.write(source.replay());
    const [shown, expected] = [all(target), all(source)];
    expect({ ...shown, lines: shown.lines.map(cells) }, JSON.stringify(output)).toEqual({ ...expected, lines: expected.lines.map(cells) });
    // A row stays marked as wrapped unless it no longer runs into the next: it is the last, or its end is blank.
    for (const [y, line] of expected.lines.entries()) {
      const end = cells(line).at(-1);
      const runsOn = line.wraps && y < expected.lines.length - 1 && end !== undefined && end.text !== " " && end.x + end.width === source.columns;
      if (shown.lines[y]!.wraps !== line.wraps) expect({ output, y, wraps: line.wraps, runsOn }).toEqual({ output, y, wraps: true, runsOn: false });
    }
  }
});
