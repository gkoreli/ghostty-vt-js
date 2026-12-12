import { expect, test } from "bun:test";
import { headlessTerminal } from "./headless-terminal.ts";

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
