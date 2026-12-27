import { expect, test } from "bun:test";
import { CanvasRenderer } from "../src/browser-terminal/renderer.ts";
import { ligatureSequences } from "../src/domain/ligatures.ts";
import type { TerminalGeometry } from "../src/browser-terminal/geometry.ts";
import { headlessTerminal } from "./headless-terminal.ts";

// Record the real Canvas renderer's calls without measuring or rasterizing a font.
function canvasFrame() {
  const glyphs: [string, number, number, string][] = [];
  const fills: [string, number, number, number, number][] = [];
  let reads = 0;
  const metrics = { width: 8, height: 16, baseline: 12 };
  const fonts: string[] = [];
  const strokes: string[] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    set font(value: string) {
      fonts.push(value);
    },
    fillText(text: string, x: number, y: number) {
      glyphs.push([text, x, y, this.fillStyle]);
    },
    stroke() {
      strokes.push(this.strokeStyle);
    },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect(x: number, y: number, width: number, height: number) {
      fills.push([this.fillStyle, x, y, width, height]);
    },
    moveTo() {},
    lineTo() {},
  };
  const canvas = { getContext: () => ctx, width: 64, height: 32 } as unknown as HTMLCanvasElement;
  const geometry = {
    get metrics() {
      reads++;
      return { ...metrics };
    },
    canvasBox: () => ({ deviceWidth: 64, deviceHeight: 32 }),
  } as TerminalGeometry;
  const renderer = new CanvasRenderer(canvas, { geometry, devicePixelRatio: 1, fontFamily: "monospace" });
  return { renderer, glyphs, fonts, strokes, fills, metrics, reads: () => reads };
}

test("one paint uses one geometry snapshot and merges only equal adjacent background spans", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2 });
  const { renderer, glyphs, fills, metrics, reads } = canvasFrame();
  try {
    const bg = "\x1b[48;2;1;2;3m";
    await new Promise<void>(done => t.write("\x1b[?25l" + bg + "漢AB\x1b[0m " + bg + "\x1b[K", done));
    renderer.render(t.wasmTerm!, true, 0, t);
    expect(reads()).toBe(1);
    const colored = () => fills.filter(([color]) => color === "rgb(1, 2, 3)");
    expect(colored()).toEqual([
      ["rgb(1, 2, 3)", 0, 0, 32, 16],
      ["rgb(1, 2, 3)", 40, 0, 24, 16],
    ]);
    fills.length = glyphs.length = 0;
    metrics.width = 7.5;
    metrics.baseline = 11;
    renderer.render(t.wasmTerm!, true, 0, t);
    expect(reads()).toBe(2);
    expect(glyphs.find(([text]) => text === "A")?.slice(1, 3)).toEqual([15, 11]);
    expect(colored().map(fill => fill.slice(1))).toEqual([[0, 0, 30, 16], [38, 0, 22, 16]]);
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("Canvas joins only matching text with the same effective paint and no cursor inside", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2 });
  const { renderer, glyphs } = canvasFrame();
  renderer.setLigatures(ligatureSequences(["->", "-->", "::", ":="]));
  try {
    await new Promise<void>(done => t.write("\x1b[?25l12:34-->\r\n-\x1b[31m>\x1b[0m::->", done));
    renderer.render(t.wasmTerm!, true, 0, t);
    expect(glyphs.map(([text]) => text)).toEqual(["1","2",":","3","4","-->","-",">","::","->"]);
    glyphs.length = 0;
    await new Promise<void>(done => t.write("\x1b[?25h\x1b[2;6H", done));
    renderer.render(t.wasmTerm!, true, 0, t);
    expect(glyphs.some(([text]) => text === "->")).toBe(false);
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("a hidden cursor rejoins the text even during the off phase of a blink", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2 });
  const { renderer, glyphs } = canvasFrame();
  const browser = Object.getOwnPropertyDescriptor(globalThis, "window");
  let blink!: () => void;
  try {
    try {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: { setInterval(tick: () => void) { blink = tick; return 0; } },
      });
      renderer.setCursorBlink(true);
    } finally {
      if (browser) Object.defineProperty(globalThis, "window", browser);
      else Reflect.deleteProperty(globalThis, "window");
    }
    renderer.setLigatures(ligatureSequences(["->"]));
    const paint = async (input: string) => {
      if (input) await new Promise<void>(done => t.write(input, done));
      glyphs.length = 0;
      renderer.render(t.wasmTerm!, false, 0, t);
      return glyphs.map(([text]) => text);
    };
    await paint("->\r");
    blink();
    expect(await paint("")).toEqual(["-", ">"]);
    expect(await paint("\x1b[?25l")).toEqual(["->"]);
    expect(await paint("\x1b[1;2H")).toEqual([]);
    expect(await paint("\x1b[?25h")).toEqual(["-", ">"]);
    expect(await paint("")).toEqual([]);
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("a custom renderable can still supply clusters for a separate history provider", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2, scrollback: 10 });
  const { renderer, glyphs } = canvasFrame();
  try {
    await new Promise<void>((done) => t.write("a\u0301\r\nb\r\nc", done));
    const vt = t.wasmTerm!;
    renderer.render(
      {
        beginFrame() {
          vt.beginFrame();
        },
        clearDirty() {
          vt.endFrame();
        },
        getDimensions: () => vt.getDimensions(),
        getLine: (y) => vt.getLine(y),
        getGraphemeString: (y, x) => vt.getScrollbackGraphemeString(y, x),
        getCursor: () => vt.getCursor(),
        isRowDirty: (y) => vt.isRowDirty(y),
      },
      true,
      1,
      t,
      0,
    );
    expect(glyphs.map(([text]) => text)).toEqual(["a\u0301", "b"]);
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("a block cursor draws its original cell once more without decoding that row again", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2 });
  const { renderer, glyphs } = canvasFrame();
  try {
    const vt = t.wasmTerm!;
    const requested: number[] = [];
    const get = vt.getPaintLine.bind(vt);
    vt.getPaintLine = (y, into) => {
      requested.push(y);
      return get(y, into);
    };
    const write = (data: string) => new Promise<void>((done) => t.write(data, done));
    await write("a\u0301\r\nB\x1b[H");
    renderer.render(vt, true, 0, t, 0);
    expect(glyphs.map(([s]) => s)).toEqual(["a\u0301", "B", "a\u0301"]);
    expect(requested).toEqual([0, 1]);
    requested.length = glyphs.length = 0;
    expect(renderer.render(vt, false, 0, t, 0)).toBeUndefined();
    expect(requested).toEqual([]);
    await write("\x1b[?25l");
    renderer.render(vt, false, 0, t, 0);
    expect(glyphs.map(([s]) => s)).toEqual(["a\u0301", "B"]);
    glyphs.length = 0;
    await write("\x1b[?25h");
    renderer.render(vt, false, 0, t, 0);
    expect(glyphs.map(([s]) => s)).toEqual(["a\u0301", "B", "a\u0301"]);
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("Canvas paints history and live graphemes from the rows under the pointer", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2, scrollback: 50 });
  const { renderer, glyphs } = canvasFrame();
  try {
    await new Promise<void>((resolve) => t.write("\x1b[?25la\u0301\r\nb\u0308\r\nc\u0302", resolve));
    for (const back of [1, 0.5, 1.5, 0]) {
      glyphs.length = 0;
      renderer.render(t.wasmTerm!, true, back, t, 0);
      const expected = back >= 1 ? ["a\u0301", "b\u0308"] : ["b\u0308", "c\u0302"];
      expect(glyphs.filter(([s]) => s !== " ").map(([s, x, y]) => [s, x, y])).toEqual([
        [expected[0], 0, 12],
        [expected[1], 0, 28],
      ]);
    }
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("a completed frame owns its graphemes and history colors until the next release", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2, scrollback: 50, theme: { foreground: "#ff0000" } });
  const { renderer, glyphs } = canvasFrame();
  const write = (data: string) => new Promise<void>((resolve) => t.write(data, resolve));
  try {
    const vt = t.wasmTerm!;
    await write("\x1b[?25lh\r\nb\u0308\r\nc\u0302");
    await write("\x1b[?2026h\x1b[?2026l\x1b[?2026h\x1b]10;rgb:00/ff/00\x07\x1b[Ha\u0301");
    // A live buffer read before the delayed paint must neither taint the frame nor consume its damage.
    expect(t.buffer.active.getLine(0)!.getCell(0)!.getFgColor()).toBe(0x00ff00);
    renderer.render(vt, true, 1, t, 0);
    const drawn = () => glyphs.filter(([s]) => s !== " ").map(([s, , , color]) => [s, color]);
    expect(drawn()).toEqual([
      ["h", "rgb(255, 0, 0)"],
      ["b\u0308", "rgb(255, 0, 0)"],
    ]);
    expect(t.buffer.active.getLine(0)!.getCell(0)!.getFgColor()).toBe(0x00ff00);
    glyphs.length = 0;
    await write("\x1b[?2026l");
    renderer.render(vt, true, 1, t, 0);
    expect(drawn()).toEqual([
      ["h", "rgb(0, 255, 0)"],
      ["a\u0301", "rgb(0, 255, 0)"],
    ]);
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("paint reuses font variants only for their face, size and flags, and selection only on its own row", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2 });
  const { renderer, glyphs, fonts } = canvasFrame();
  try {
    await new Promise<void>((resolve) => t.write("\x1b[?25la\x1b[1mb\x1b[22;3mc\x1b[1md\x1b[0m\r\nabcd", resolve));
    renderer.setSelectionSource({ current: () => ({ start: { x: 1, y: 0 }, end: { x: 1, y: 0 }, rectangle: false }) });
    for (const base of ["15px monospace", "19px serif"]) {
      glyphs.length = fonts.length = 0;
      renderer.render(t.wasmTerm!, true, 0, t, 0);
      expect(fonts).toEqual([base, "bold " + base, "italic " + base, "italic bold " + base, base]);
      expect(glyphs[1]![3]).not.toBe(glyphs[5]![3]);
      expect(glyphs[0]![3]).toBe(glyphs[4]![3]);
      renderer.setFontSize(19);
      renderer.setFontFamily("serif");
    }
  } finally {
    renderer.dispose();
    t.dispose();
  }
});

test("Canvas skips blank ink, keeps decorations and resets text styles across a block cursor and frames", async () => {
  const t = await headlessTerminal({ cols: 8, rows: 2 });
  const { renderer, glyphs, fonts, strokes } = canvasFrame();
  try {
    await new Promise<void>((resolve) => t.write("AB \x1b[4m \x1b[0;9m \x1b[0m\r\ncd\r", resolve));
    for (let frame = 0; frame < 2; frame++) {
      fonts.length = glyphs.length = strokes.length = 0;
      renderer.render(t.wasmTerm!, true, 0, t, 0);
      expect(glyphs.map(([s]) => s)).toEqual(["A", "B", "c", "d", "c"]);
      expect(glyphs[0]![3]).toBe(glyphs[2]![3]);
      expect(glyphs[0]![3]).not.toBe(glyphs.at(-1)![3]);
      expect(strokes).toHaveLength(2);
      expect(fonts).toEqual(["15px monospace"]);
    }
  } finally {
    renderer.dispose();
    t.dispose();
  }
});
