// `HeadlessTerminal.screen()` reads again only the rows that changed (src/headless/terminal.ts, engine/vt/screen-lines.ts).
// What it says must not depend on whether, or when, somebody asked before.
import { beforeAll, expect, test } from "bun:test";
import { loadEngine, type Engine, type TextStyle, textOf, text, until } from "../src/headless/index.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { NativeEngine } from "../src/engine/instance.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";

let engine: Engine;
beforeAll(async () => {
  engine = await loadEngine();
});

/** `other` as the same terminal, which nobody has read yet: a restored terminal is a new one to the engine. */
function unread(terminal: HeadlessTerminal, other: HeadlessTerminal): HeadlessTerminal {
  if (other.columns !== terminal.columns || other.rows !== terminal.rows) other.resize(terminal.columns, terminal.rows);
  other.restore(terminal.snapshot());
  return other;
}

function randomOf(seed: number) {
  let state = seed;
  const below = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % n;
  };
  return { below, pick: <T>(from: readonly T[]): T => from[below(from.length)]! };
}

test("a screen read many times says what one read for the first time says", () => {
  for (let seed = 1; seed <= 4; seed++) {
    const { below, pick } = randomOf(seed);
    const terminal = engine.createTerminal({ columns: 14, rows: 6, scrollback: 200 });
    const other = engine.createTerminal({ columns: 14, rows: 6, scrollback: 200 });
    const move = () => `\x1b[${1 + below(terminal.rows)};${1 + below(terminal.columns)}H`;
    const words = ["a", "word", "漢字", "👩‍🚀", "e\u0301", "𝒙", " ", "    ", "\u0301", "exactly fourteen, and on"];
    const outputs: (() => string)[] = [
      () => pick(words),
      () => pick(words),
      () => move() + pick(words),
      () => `\x1b[${pick(["0", "1", "3", "7", "31", "44", "38;5;200", "48;2;1;2;3", "4:3", "0;32"])}m${pick(words)}`,
      () => "\r\n",
      () => `${pick(words)}\r\n`.repeat(below(9)),
      () => `${move()}\x1b[${pick(["K", "1K", "2K", "J", "2J", "3J", "3X", "2P", "2@", "L", "M", "2S", "2T"])}`,
      () => `\x1b[${1 + below(3)};${4 + below(3)}r${move()}${pick(["\x1bM", "\n\n\n", "\x1b[L"])}\x1b[r`,
      () => pick(["\x1b[?1049h", "\x1b[?1049l", "\x1b[?5h", "\x1b[?5l", "\x1b#8", "\x1b[?25l", "\x1b[?25h", "\x1b[3 q", "\x1b[!p"]),
      () => `\x1b]8;;https://${pick(["a", "b"])}.example\x07${pick(words)}\x1b]8;;\x07`,
      () => `\x1b]133;${pick(["A", "B", "C", "D"])}\x07${pick(words)}`,
      () => pick(["\x1b]4;1;#123456\x07", "\x1b]104\x07", "\x1b]11;#222222\x07", "\x1b]2;title\x07"]),
    ];
    for (let step = 0; step < 120; step++) {
      for (let i = below(3); i >= 0; i--) terminal.write(pick(outputs)());
      switch (below(30)) {
        case 0: terminal.resize(10 + below(8), 4 + below(4)); break;
        // There and back: a snapshot does not have the view.
        case 1: terminal.scroll("top"); terminal.screen(); terminal.scroll("bottom"); break;
        // Others who bring the engine's render state up to date.
        case 2: terminal.colors(); break;
        case 3: terminal.replay(); break;
        case 4: terminal.restore(terminal.snapshot()); break;
        case 5: terminal.reset(); break;
      }
      const scrollback = below(6) === 0 ? below(12) : 0;
      const [seen, fresh] = [terminal, unread(terminal, other)].map((one) => one.screen({ scrollback }));
      // Comparing text first is a tenth of the time, and this runs a few hundred times.
      if (JSON.stringify(seen) !== JSON.stringify(fresh)) expect({ seed, step, ...seen }).toEqual({ seed, step, ...fresh! });
    }
    terminal.dispose();
    other.dispose();
  }
});

test("a line that says the same is the same object, so === finds the ones that changed", () => {
  const terminal = engine.createTerminal({ columns: 20, rows: 4 });
  terminal.write("one\r\ntwo\r\nthree\r\nfour");
  const before = terminal.screen().lines;
  const changed = () => terminal.screen().lines.flatMap((line, y) => (line === before[y] ? [] : [y]));
  expect(changed()).toEqual([]);
  // The cursor leaves the last row, and the first is written again as it was.
  terminal.write("\x1b[1;1Hone\x1b[2;1Hzwei");
  expect(changed()).toEqual([1]);
  // Asking for colors is not reading the screen.
  terminal.write("\x1b[3;1Hdrei");
  terminal.colors();
  expect(changed()).toEqual([1, 2]);
  // The same text in another style, on another cell, or with a link is another line.
  terminal.write("\x1b[1;1H\x1b[1mone\x1b[0m\x1b[4;1H\x1b]8;;https://ghostty.org\x07four\x1b]8;;\x07");
  expect(changed()).toEqual([0, 1, 2, 3]);
  // Text that moved is new where it is now.
  const now = terminal.screen({ scrollback: 1 }).lines;
  terminal.write("\r\n");
  expect(terminal.screen().lines.slice(0, 3)).toEqual(now.slice(1));
});

test("the lines a caller has are the caller's: changing the array changes no later screen", () => {
  const terminal = engine.createTerminal({ columns: 20, rows: 2 });
  terminal.write("one\r\ntwo");
  (terminal.screen().lines as unknown[]).length = 0;
  (terminal.screen().lines as unknown[]).reverse();
  expect(terminal.screen().lines.map((line) => line.text)).toEqual(["one", "two"]);
});

test("reading with history between two readings hides no change", () => {
  const terminal = engine.createTerminal({ columns: 20, rows: 2 });
  terminal.write("one\r\ntwo\r\nthree\r\nfour");
  terminal.screen();
  terminal.write("\x1b[1;1Hdrei ");
  expect(terminal.screen({ scrollback: 1 }).lines.map((line) => line.text)).toEqual(["two", "drei", "four"]);
  expect(terminal.screen().lines.map((line) => line.text)).toEqual(["drei", "four"]);
});

test("concurrent text waits and readers of a single write use one native frame and independent containers", async () => {
  const { exports: ex } = await instantiateEmulator();
  let frames = 0;
  const t = new HeadlessTerminal(Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_render_state_update(...args) { frames++; return ex.ghostty_render_state_update(...args); },
  } }), { columns: 5, rows: 3 });
  try {
    const waits = [until(t, text("abc  d")), until(t, text("d\n終", { in: "screen" }))];
    expect(frames).toBe(1);
    t.write("abc  d\r\n終");
    const [first, second] = await Promise.all(waits);
    const screen = first.screen;
    expect(textOf(screen)).toBe("abc  d\n終");
    expect(screen.lines[0]).toBe(second.screen.lines[0]);
    expect(screen.lines).not.toBe(second.screen.lines);
    Object.assign(screen.cursor!, { x: 99 });
    Object.assign(screen.modes, { focusEvents: true });
    (screen.lines as unknown[]).length = 0;
    expect(t.screen()).toEqual(second.screen);
    expect(frames).toBe(2);
    t.write("\x1b[?1004h\x1b]2;updated\x07");
    expect(t.screen().modes.focusEvents).toBe(true);
    expect(t.screen().title).toBe("updated");
    expect(frames).toBe(3);
    t.resize(5, 2);
    expect(t.screen().rows).toBe(2);
    expect(textOf(t.screen({ scrollback: 2 }))).toBe("abc  d\n終");
    t.reset();
    expect(textOf(t.screen())).toBe("\n");
  } finally { t.dispose(); }
  expect(() => t.screen()).toThrow(/disposed/);
});

test("a partial headless frame traverses its dirty rows only once across resets and restores", async () => {
  const { exports: ex } = await instantiateEmulator();
  let passes = 0;
  const t = new HeadlessTerminal(NativeEngine.fromInstance({ exports: {
    ...ex,
    ghostty_render_state_row_iterator_next_dirty(...args) {
      const found = ex.ghostty_render_state_row_iterator_next_dirty(...args);
      if (!found) passes++;
      return found;
    },
  } }), { columns: 80, rows: 24 });
  try {
    for (const replace of [() => {}, () => t.restore(t.snapshot()), () => t.reset()]) {
      replace();
      t.write("\x1b[5;1HA");
      const before = t.screen();
      passes = 0;
      t.write("B");
      const after = t.screen();
      expect(after.lines[4].text).toBe("AB");
      expect(after.lines[3]).toBe(before.lines[3]);
      expect(passes).toBe(1);
    }
  } finally { t.dispose(); }
});

test("a borrowed engine can write and consume damage between two screen reads", () => {
  const t = engine.createTerminal({ columns: 10, rows: 1 });
  try {
    t.write("first");
    expect(textOf(t.screen())).toBe("first");
    const borrowed = t.vt;
    expect(textOf(t.screen())).toBe("first");
    borrowed.write("\rsecond");
    borrowed.beginFrame();
    borrowed.endFrame();
    expect(textOf(t.screen())).toBe("second");
    borrowed.write("!");
    expect(textOf(t.screen())).toBe("second!");
  } finally { t.dispose(); }
});

test("a sparse screen keeps erased colors and spaces that only carry a hyperlink", () => {
  const t = engine.createTerminal({ columns: 8, rows: 4 });
  try {
    t.write("A\x1b[48;5;0m\x1b[K\x1b[0m\r\nB\x1b[48;2;7;33;255m\x1b[K\x1b[0m\r\n");
    t.write("C\x1b]8;;https://example.org\x1b\\  \x1b]8;;\x1b\\");
    const before = t.screen();
    expect(textOf(before)).toBe("A\nB\nC\n");
    const blank = { x: 1, width: 7, cellWidth: 1, text: "       " } as const;
    expect(before.lines[0].spans[1]).toEqual({ ...blank, style: { background: 0 } });
    expect(before.lines[1].spans[1]).toEqual({ ...blank, style: { background: "#0721ff" } });
    expect(before.lines[2].spans[1]).toEqual({
      x: 1, width: 2, cellWidth: 1, text: "  ", style: {}, link: "https://example.org",
    });
    expect(before.lines[3].spans).toEqual([]);
    t.write("\x1b[H\x1b[2K");
    const after = t.screen();
    expect(after.lines[0].spans).toEqual([]);
    expect(after.lines[1]).toBe(before.lines[1]);
    expect(before.lines[0].spans[1].style.background).toBe(0);
  } finally { t.dispose(); }
});

test("screen text keeps the last column of a soft wrap and skips a wide-character spacer", () => {
  const t = engine.createTerminal({ columns: 8, rows: 3 });
  try {
    t.write("a\x1b[8G Z");
    expect(textOf(t.screen())).toBe("a       Z\n");
    t.write("\x1b[H\x1b[2J1234567漢字");
    const screen = t.screen();
    expect(screen.lines[0].wraps).toBe(true);
    expect(screen.lines[1].spans[0].width).toBe(4);
    expect(textOf(screen)).toBe("1234567漢字\n");
  } finally { t.dispose(); }
});

test("a styled run keeps palette index zero, underline color and all enabled attributes", () => {
  const t = engine.createTerminal({ columns: 8, rows: 1 });
  try {
    t.write("\x1b[38;5;0;48;5;0;1;2;3;4:3;58:5:0;5;7;8;9;53mZ  \x1b[0m");
    const expected = {
      foreground: 0, background: 0, bold: true, faint: true, italic: true,
      underline: "curly", underlineColor: 0, blink: true, inverse: true,
      invisible: true, strikethrough: true, overline: true,
    } satisfies Required<TextStyle>;
    const line = t.screen().lines[0];
    expect(line.text).toBe("Z");
    expect(line.spans).toEqual([{ x: 0, width: 3, cellWidth: 1, text: "Z  ", style: expected }]);
    expect(Object.isFrozen(line.spans[0].style)).toBe(true);
    t.write("\r\x1b[2KZ");
    expect(t.screen().lines[0].spans[0].style).toEqual({});
    expect(line.spans[0].style).toEqual(expected);
  } finally { t.dispose(); }
});
