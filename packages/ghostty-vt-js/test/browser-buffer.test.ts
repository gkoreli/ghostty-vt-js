import { expect, test } from "bun:test";
import { createHeadlessTerminal } from "../src/headless/index.ts";
import { GhosttyTerminalData } from "../src/wasm/abi.ts";
import { getScalar } from "../src/wasm/conventions.ts";
import type { ILink } from "../src/browser-terminal/links.ts";
import { OSC8LinkProvider } from "../src/browser-terminal/providers/osc8-link-provider.ts";
import { headlessTerminal } from "./headless-terminal.ts";

test("a browser resumes a snapshot mid-character without collecting a second prefix for export", async () => {
  const source = await createHeadlessTerminal();
  const t = await headlessTerminal();
  const trackingLimit = () => {
    const vt = t.wasmTerm!;
    const ex = vt._ghostty.exports;
    return getScalar(ex, "tracking limit", "u32", ptr =>
      ex.ghostty_terminal_get(vt.handle, GhosttyTerminalData.CONTINUATION_MAX_BYTES, ptr));
  };
  try {
    expect(trackingLimit()).toBe(0);
    source.write(Uint8Array.of(0xf0, 0x9f));
    const replies: string[] = [];
    t.onData(data => replies.push(data));
    await new Promise<void>(done => t.restore(source.snapshot(), done));
    expect(trackingLimit()).toBe(0);
    t.write(Uint8Array.of(0x98, 0x80));
    await new Promise<void>(done => t.write("\x1b[6n", done));
    t.renderer!.render(t.wasmTerm!, true, 0, t);
    expect(t.buffer.active.getLine(0)!.translateToString(true)).toBe("😀");
    expect(replies).toEqual(["\x1b[1;3R"]);
  } finally { source.dispose(); t.dispose(); }
});

test("buffer text keeps blank columns before a character at the right margin", async () => {
  const terminal = await headlessTerminal();
  try {
    terminal.resize(101, 2);
    await new Promise<void>((done) => terminal.write("ready\x1b[999G#", done));
    terminal.resize(101, 3); // Paint the write in the absence of an animation loop.
    const line = terminal.buffer.active.getLine(0)!;
    expect(line.getCell(5)?.getChars()).toBe("");
    expect(line.getCell(100)?.getChars()).toBe("#");
    expect(line.translateToString(true)).toBe("ready".padEnd(100) + "#");
    expect(line.translateToString(false, 98, 101)).toBe("  #");
    expect(line.translateToString(false, 2, 7)).toBe("ady  ");
    expect(line.translateToString(true, 2, 7)).toBe("ady");
    const blank = terminal.buffer.active.getLine(1)!;
    expect(blank.translateToString()).toBe(" ".repeat(101));
    expect(blank.translateToString(true)).toBe("");
  } finally {
    terminal.dispose();
  }
});

test("a buffer line keeps wide cells and complete graphemes from one frame", async () => {
  const terminal = await headlessTerminal();
  try {
    await new Promise<void>((done) => terminal.write("漢e\u0301\x1b[6GX", done));
    terminal.resize(80, 25);
    const line = terminal.buffer.active.getLine(0)!;
    expect(line.getCell(0)?.getWidth()).toBe(2);
    expect(line.getCell(1)?.getWidth()).toBe(0);
    expect(line.getCell(2)?.getChars()).toBe("e\u0301");
    expect(line.translateToString(false, 0, 3)).toBe("漢e\u0301");
    expect(line.translateToString(false, 1, 3)).toBe(" e\u0301");
    expect(line.translateToString(true)).toBe("漢e\u0301  X");

    // The parser can advance before the next paint. The base and combining marks must share a snapshot.
    await new Promise<void>((done) => terminal.write("\x1b[3Ga\u0308", done));
    expect(terminal.buffer.active.getLine(0)?.getCell(2)?.getChars()).toBe("e\u0301");
    terminal.resize(80, 24);
    expect(terminal.buffer.active.getLine(0)?.getCell(2)?.getChars()).toBe("a\u0308");
    expect(line.getCell(2)?.getChars()).toBe("e\u0301");
  } finally {
    terminal.dispose();
  }
});

test("scrollback uses its own graphemes and column widths", async () => {
  const terminal = await headlessTerminal();
  try {
    terminal.resize(10, 2);
    terminal.options.scrollback = 10;
    terminal.reset();
    await new Promise<void>((done) => terminal.write("漢e\u0301\x1b[6GX\r\nnew\r\nlast", done));
    expect(terminal.buffer.active.length).toBe(3);
    const history = terminal.buffer.active.getLine(0)!;
    expect(history.translateToString()).toBe("漢e\u0301  X    ");
    expect(history.getCell(2)?.getChars()).toBe("e\u0301");
  } finally {
    terminal.dispose();
  }
});


test("evicting a cached history row preserves a held line and rereads its wrap, style and graphemes", async () => {
  const terminal = await headlessTerminal({ cols: 10, rows: 2, scrollback: 100 });
  try {
    const cluster = "e" + "\u0301".repeat(10);
    const output = `\x1b[1;3;38;2;10;20;30m漢${cluster}abcdefgXYZ\x1b[0m\r\n`;
    await new Promise<void>(done => terminal.write(output + "tail\r\n".repeat(12), done));
    const buffer = terminal.buffer.active;
    const held = buffer.getLine(0)!;
    const packed = terminal.getScrollbackLine(0);
    expect(buffer.getLine(0)?.translateToString()).toBe(held.translateToString());
    for (let y = 1; y <= 8; y++) expect(buffer.getLine(y)).toBeDefined();
    expect(terminal.getScrollbackLine(0)).not.toBe(packed);
    for (const line of [held, buffer.getLine(0)!]) {
      expect(line.translateToString()).toBe(`漢${cluster}abcdefg`);
      expect(line.isWrapped).toBe(true);
      expect(line.isWrapContinuation).toBe(false);
      expect(line.getCell(0)?.getWidth()).toBe(2);
      expect(line.getCell(1)?.getWidth()).toBe(0);
      expect(line.getCell(2)?.getFgColor()).toBe(0x0a141e);
      expect(line.getCell(2)?.isBold()).toBe(1);
      expect(line.getCell(2)?.isItalic()).toBe(1);
    }
    expect(buffer.getLine(1)?.isWrapContinuation).toBe(true);
    expect(buffer.getLine(1)?.isWrapped).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test("cached history resolves current colors before paint and held buffer lines keep their colors", async () => {
  const terminal = await headlessTerminal({
    cols: 8, rows: 2, scrollback: 100,
    theme: { foreground: "#223344", background: "#334455", red: "#aa1010" },
  });
  const write = (data: string) => new Promise<void>(done => terminal.write(data, done));
  try {
    const vt = terminal.wasmTerm!;
    await write("\x1b[31mR\x1b[0mD\r\nnext\r\nlast");
    const buffer = terminal.buffer.active;
    const old = buffer.getLine(0)!;
    expect(old.getCell(0)?.getFgColor()).toBe(0xaa1010);
    expect(old.getCell(1)?.getFgColor()).toBe(0x223344);
    terminal["core"]!.setTheme({ foreground: "#556677", background: "#667788", red: "#bb2020" });
    const themed = buffer.getLine(0)!;
    expect(themed.getCell(0)?.getFgColor()).toBe(0xbb2020);
    expect(themed.getCell(1)?.getFgColor()).toBe(0x556677);

    await write("\x1b]4;1;rgb:10/20/30\x07\x1b]10;rgb:40/50/60\x07");
    const overridden = buffer.getLine(0)!;
    expect(overridden.getCell(0)?.getFgColor()).toBe(0x102030);
    expect(overridden.getCell(1)?.getFgColor()).toBe(0x405060);
    expect(vt.getColors().foreground).toEqual({ r: 0x22, g: 0x33, b: 0x44 });
    expect(old.getCell(0)?.getFgColor()).toBe(0xaa1010);
    expect(themed.getCell(1)?.getFgColor()).toBe(0x556677);
    await write("\x1b[?5h");
    const reversed = buffer.getLine(0)!;
    expect(reversed.getCell(0)?.getFgColor()).toBe(0x102030);
    expect(reversed.getCell(1)?.getFgColor()).toBe(0x667788);
    expect(reversed.getCell(1)?.getBgColor()).toBe(0x405060);
  } finally {
    terminal.dispose();
  }
});

test("writeln dispatches both byte and text input through the same write override", async () => {
  const t = await headlessTerminal();
  try {
    const seen: (string | Uint8Array)[] = [];
    t.write = data => { seen.push(data); };
    t.writeln("A");
    t.writeln(Uint8Array.of(65));
    expect(seen).toEqual(["A\r\n", Uint8Array.of(65, 13, 10)]);
  } finally { t.dispose(); }
});

test("a queued byte snapshot survives transfer across multiple input windows and preserves callback order", async () => {
  const t = await headlessTerminal({ cols: 24, rows: 2 });
  const events: string[] = [];
  try {
    const bytes = new Uint8Array(2 * 65536 + 32);
    const encoder = new TextEncoder();
    bytes.set(encoder.encode("A\x1b[6n"));
    bytes.set(encoder.encode("東"), 65527);
    bytes.set(encoder.encode("B\x1b[6n"), 2 * 65536 + 1);
    t.onData(data => {
      events.push(data);
      if (events.length === 1) t.write("D", () => events.push("nested"));
    });
    t.write(bytes, () => events.push("large"));
    structuredClone(bytes, { transfer: [bytes.buffer] });
    await new Promise<void>(done => t.write("C", () => { events.push("small"); done(); }));
    await new Promise<void>(done => t.write("", done));
    expect(events).toEqual(["\x1b[1;2R", "\x1b[1;5R", "large", "small", "nested"]);
    t.renderer!.render(t.wasmTerm!, true, 0, t);
    expect(t.buffer.active.getLine(0)!.translateToString(true)).toBe("A東BCD");
  } finally { t.dispose(); }
});

test("the browser owns queued subarrays, lines and snapshots before a transport reuses or transfers them", async () => {
  const t = await headlessTerminal({ cols: 24, rows: 2 });
  const source = await createHeadlessTerminal({ columns: 24, rows: 2 });
  const firstLine = () => {
    t.renderer!.render(t.wasmTerm!, true, 0, t);
    return t.buffer.active.getLine(0)!.translateToString(true);
  };
  const done: string[] = [];
  try {
    const chunk = new TextEncoder().encode(".first.");
    const line = Buffer.from(" next");
    const drained = new Promise<void>(resolve => {
      t.write(chunk.subarray(1, 6), () => done.push("write"));
      t.writeln(line, () => { done.push("line"); resolve(); });
    });
    structuredClone(chunk, { transfer: [chunk.buffer] });
    line.fill(0);
    expect(done).toEqual([]);
    await drained;
    expect(done).toEqual(["write", "line"]);
    expect(firstLine()).toContain("first next");
    source.write("first next");
    const saved = source.snapshot();
    for (const attach of [false, true]) {
      const snapshot = saved.slice();
      t.write("\x1b[H\x1b[2Jdiscard");
      const applied = new Promise<void>(resolve => {
        if (attach) t.showAttachment(snapshot, resolve);
        else t.restore(snapshot, resolve);
      });
      snapshot.fill(0);
      await applied;
      expect(firstLine()).toContain("first next");
    }
  } finally { source.dispose(); t.dispose(); }
});

test("OSC 8 segments distinguish adjacent destinations in history and the active row", async () => {
  const terminal = await headlessTerminal({ cols: 20, rows: 2, scrollback: 32 });
  const links = new OSC8LinkProvider(terminal);
  const link = (path: string, text: string) => `\x1b]8;;https://example.org/${path}\x1b\\${text}\x1b]8;;\x1b\\`;
  try {
    const pair = link("a", "ab") + link("b", "cd");
    await new Promise<void>((done) => terminal.write(`${pair}\r\n${pair}\r\nplain`, done));
    terminal.renderer!.render(terminal.wasmTerm!, true, 0, terminal);
    expect(terminal.buffer.active.baseY).toBe(1);
    for (const y of [0, 1]) {
      const row = await new Promise<ILink[] | undefined>((done) => links.provideLinks(y, done));
      expect(row?.map(({ text, range }) => [text, range])).toEqual([
        ["https://example.org/a", { start: { x: 0, y }, end: { x: 1, y } }],
        ["https://example.org/b", { start: { x: 2, y }, end: { x: 3, y } }],
      ]);
    }
  } finally {
    links.dispose();
    terminal.dispose();
  }
});
