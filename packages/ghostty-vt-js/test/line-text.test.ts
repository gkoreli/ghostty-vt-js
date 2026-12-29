import { expect, test } from "bun:test";
import { UrlRegexProvider } from "../src/browser-terminal/providers/url-regex-provider.ts";
import type { ILink } from "../src/browser-terminal/links.ts";
import { headlessTerminal } from "./headless-terminal.ts";

async function terminalWith(text: string) {
  const term = await headlessTerminal({ cols: 64, rows: 2, scrollback: 100 });
  await new Promise<void>((done) => term.write(text, done));
  term.renderer!.render(term.wasmTerm!, true, 0, term);
  return term;
}

function links(provider: UrlRegexProvider, y: number) {
  return new Promise<ILink[] | undefined>((done) => provider.provideLinks(y, done));
}

test("plain URLs use the columns that were painted after emoji and a single-cell supplementary icon", async () => {
  const url = "https://example.org";
  const term = await terminalWith("文🐝 \u{f0615} " + url + ". https://two.dev!");
  try {
    const found = (await links(new UrlRegexProvider(term), 0))!;
    expect(found.map((link) => [link.text, link.range.start.x, link.range.end.x])).toEqual([
      [url, 7, 25],
      ["https://two.dev", 28, 42],
    ]);
    for (const link of found) {
      const { start, end } = link.range;
      expect(term.buffer.active.getLine(start.y)!.translateToString(false, start.x, end.x + 1)).toBe(link.text);
    }
  } finally {
    term.dispose();
  }
});

test("a text match maps to whole cells even when it starts or ends inside a cluster", async () => {
  const prefix = "e\u0301 🐝 👨‍👩‍👧 ";
  const path = "src/文.ts:7";
  const term = await terminalWith(prefix + path);
  try {
    const line = term.lineText(0)!;
    expect(line.text).toBe(term.buffer.active.getLine(0)!.translateToString());
    expect(line.text.trimEnd()).toBe(prefix + path);
    expect(line.range(1, 2)).toEqual({ start: { x: 0, y: 0 }, end: { x: 0, y: 0 }, rectangle: false });
    expect(line.range(3, 4)).toMatchObject({ start: { x: 2 }, end: { x: 3 } });
    expect(line.range(7, 8)).toMatchObject({ start: { x: 5 }, end: { x: 6 } });
    const offset = line.text.indexOf(path);
    expect(line.range(offset, offset + path.length)).toMatchObject({ start: { x: 8 }, end: { x: 18 } });
    expect(line.range(offset + 4, offset + 5)).toMatchObject({ start: { x: 12 }, end: { x: 13 } });
    expect(line.range(line.text.length - 1, line.text.length)).toMatchObject({ start: { x: 63 }, end: { x: 63 } });
    for (const [from, to] of [
      [0, 0],
      [-1, 1],
      [2, 1],
      [0, Infinity],
      [NaN, 1],
      [1, 1.25],
      [0, line.text.length + 1],
    ]) {
      expect(line.range(from, to)).toBeNull();
    }
    expect(term.lineText(-1)).toBeUndefined();
    expect(term.lineText(2)).toBeUndefined();
  } finally {
    term.dispose();
  }
});

test("a line keeps absolute history coordinates and owns its text and ranges across subsequent writes", async () => {
  const term = await terminalWith("first\r\n🐝 a.ts\r\nthird\r\nfourth");
  try {
    const line = term.lineText(1)!;
    expect(term.buffer.active.baseY).toBe(2);
    expect(line.text.trimEnd()).toBe("🐝 a.ts");
    const at = line.text.indexOf("a.ts");
    term.reset();
    expect(term.buffer.active.baseY).toBe(0);
    expect(line.text.trimEnd()).toBe("🐝 a.ts");
    expect(line.range(at, at + 4)).toEqual({ start: { x: 3, y: 1 }, end: { x: 6, y: 1 }, rectangle: false });
  } finally {
    term.dispose();
  }
});

test("a URL provider constructed with only code points keeps its single-cell contract", async () => {
  const text = [..."🐝 https://example.org"];
  const provider = new UrlRegexProvider({
    buffer: {
      active: {
        getLine: () => ({
          length: text.length,
          getCell: (x) => ({ getCodepoint: () => text[x]!.codePointAt(0)! }),
        }),
      },
    },
  });
  const found = await links(provider, 9);
  expect(found?.[0]?.range).toMatchObject({ start: { x: 2, y: 9 }, end: { x: 20, y: 9 } });
});

test("reading, rejecting or dropping a range leaves the next write, reflow and cursor report alone", async () => {
  async function run(read: "none" | "keep" | "reject" | "drop") {
    const term = await terminalWith("first\r\n🐝 a.ts\r\n" + "x".repeat(63) + "文");
    const replies: string[] = [];
    term.onData((data) => replies.push(data));
    try {
      const held = read === "keep" ? term.lineText(1) : undefined;
      if (read === "reject") expect(term.lineText(1)?.range(-1, 3)).toBeNull();
      if (read === "drop") term.lineText(1)?.range(3, 7);
      term.resize(64, 4);
      await new Promise<void>((done) => term.write("!\x1b[6n", done));
      term.resize(32, 5);
      await new Promise<void>((done) => term.write("e\u0301\x1b[6n", done));
      term.renderer!.render(term.wasmTerm!, true, 0, term);
      if (held) expect(held.text.trimEnd()).toBe("🐝 a.ts");
      const buffer = term.buffer.active;
      const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)!.translateToString());
      return { lines, cursor: [buffer.cursorX, buffer.cursorY], replies };
    } finally {
      term.dispose();
    }
  }
  const control = await run("none");
  expect(control.replies).toHaveLength(2);
  expect(control.lines.join("").trimEnd()).toEndWith("文!e\u0301");
  for (const mode of ["keep", "reject", "drop"] as const) expect(await run(mode)).toEqual(control);
});
