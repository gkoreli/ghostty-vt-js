import { expect, test } from "bun:test";
import { Ghostty } from "../src/engine/ghostty.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";
import { headlessTerminal } from "./headless-terminal.ts";

test("releasing cached rows keeps the last painted frame and caller-owned lines readable", async () => {
  const terminal = await headlessTerminal({ cols: 4, rows: 2, scrollback: 100 });
  const vt = terminal.wasmTerm!;
  const write = (data: string) => new Promise<void>(done => terminal.write(data, done));
  const paint = () => terminal.renderer!.render(vt, true, 0, terminal);
  try {
    await write("old1\r\nold2\r\n漢e\u0301!Z");
    paint();
    const buffer = terminal.buffer.active;
    const history = buffer.getLine(0)!;
    const visible = buffer.getLine(2)!;
    const state = vt.renderState;
    const historyCells = vt.getScrollbackLine(0);
    const visibleCells = state.getRow(0);
    const cursor = vt.getCursor();

    vt.releaseCachedRows();
    expect(vt.getScrollbackLine(0)).not.toBe(historyCells);
    expect(vt.getScrollbackLine(0)).toEqual(historyCells);

    // The parser advances while the pane has no renderer. Reads still use the last painted snapshot.
    await write("\x1b[H\x1b[2Jnew");
    expect(vt.renderState).toBe(state);
    expect(vt.getCursor()).toEqual(cursor);
    expect(state.getRow(0)).not.toBe(visibleCells);
    expect(state.getRow(0)).toEqual(visibleCells);
    expect(buffer.getLine(2)?.translateToString()).toBe("漢e\u0301!");
    expect(buffer.getLine(2)?.isWrapped).toBe(true);
    expect(buffer.getLine(3)?.isWrapContinuation).toBe(true);

    paint();
    expect(buffer.getLine(2)?.translateToString(true)).toBe("new");
    expect(history.translateToString()).toBe("old1");
    expect(visible.translateToString()).toBe("漢e\u0301!");
  } finally {
    terminal.dispose();
  }
});

test("a retained terminal releases its scrollback on disposal and cannot allocate again", async () => {
  const ghostty = Ghostty.fromInstance(await instantiateEmulator());
  const vt = ghostty.createTerminal({ cols: 80, rows: 24, maxScrollback: 1000 });
  vt.write("history\r\n".repeat(100));
  const rows = vt.getScrollbackLength();
  for (let y = 0; y < rows; y++) vt.getScrollbackLine(y);
  expect(rows).toBeGreaterThan(48);
  expect(vt["scrollbackRowCache"].size).toBe(48); // Two 24-row viewports.
  vt.free();
  vt.dispose();
  expect(vt["scrollbackRowCache"].size).toBe(0);
  expect(() => vt.getScrollbackLine(0)).toThrow(/disposed/);
  expect(() => vt.renderState).toThrow(/disposed/);
  expect(() => vt.getScrollbackLength()).toThrow(/disposed/);
  expect(() => vt.hasMouseTracking()).toThrow(/disposed/);
  expect(() => vt.getTitle()).toThrow(/disposed/);
});


test("the history cache keeps neighboring rows warm within its cell budget after a resize", async () => {
  const ghostty = Ghostty.fromInstance(await instantiateEmulator());
  const vt = ghostty.createTerminal({ cols: 512, rows: 32, maxScrollback: 1000 });
  try {
    vt.write(Array.from({ length: 180 }, (_, y) => `row ${y}\r\n`).join(""));
    const oldest = vt.getScrollbackLine(0);
    const second = vt.getScrollbackLine(1);
    for (let y = 2; y < 64; y++) expect(vt.getScrollbackLine(y)).toHaveLength(512);
    expect(vt.getScrollbackLine(0)).toBe(oldest);
    expect(vt.getScrollbackLine(64)).toHaveLength(512);
    expect(vt["scrollbackRowCache"].size).toBe(64);
    expect(vt.getScrollbackLine(0)).toBe(oldest);
    const reread = vt.getScrollbackLine(1);
    expect(reread).not.toBe(second);
    expect(reread).toEqual(second);
    for (const offset of [-1, 0.5, NaN, 2 ** 32, 9999]) expect(vt.getScrollbackLine(offset)).toBeNull();
    expect(vt["scrollbackRowCache"].size).toBe(64);

    vt.resize(1024, 32);
    expect(vt["scrollbackRowCache"].size).toBe(0);
    for (let y = 0; y < 64; y++) expect(vt.getScrollbackLine(y)).toHaveLength(1024);
    expect(vt["scrollbackRowCache"].size).toBe(32);
    expect(oldest).toHaveLength(512);
  } finally {
    vt.dispose();
  }
});
