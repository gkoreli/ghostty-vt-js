import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ghostty } from "../src/engine/ghostty.ts";
import { Key, KeyAction, Mods } from "../src/engine/types.ts";
import { MouseAction, MouseButton } from "../src/engine/vt/mouse.ts";
import { TerminalSearch } from "../src/wasm/search.ts";
import { GhosttyRenderStateRowData, GhosttyResult, GhosttySearchOption } from "../src/wasm/abi.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";
import { readOutput, ScratchBuffer } from "../src/wasm/conventions.ts";

async function fixture() {
  const wasm = readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"));
  const { exports: ex } = await instantiateModule(await compileFromBytes(wasm));
  const live = new Map<number, number>();
  const counts = { alloc: 0, needles: 0, batches: 0, event: 0, freed: 0, cell: 0, style: 0, wraps: 0, decoded: 0, uri: 0, cluster: 0 };
  const ghostty = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_wasm_alloc(size) {
      const ptr = ex.ghostty_wasm_alloc(size);
      live.set(ptr, size);
      counts.alloc++;
      return ptr;
    },
    ghostty_wasm_free(ptr, size) {
      expect(live.get(ptr)).toBe(size);
      live.delete(ptr);
      ex.ghostty_wasm_free(ptr, size);
    },
    ghostty_search_set(...args) {
      if (args[1] === GhosttySearchOption.NEEDLE) counts.needles++;
      return ex.ghostty_search_set(...args);
    },
    ghostty_search_get_multi(...args) {
      const result = ex.ghostty_search_get_multi(...args);
      if (++counts.batches === 2) ex.memory.grow(1);
      return result;
    },
    ghostty_key_event_new(...args) { counts.event++; return ex.ghostty_key_event_new(...args); },
    ghostty_key_event_free(evt) { counts.freed++; ex.ghostty_key_event_free(evt); },
    ghostty_render_state_row_get(...args) {
      if (args[1] === GhosttyRenderStateRowData.CELLS_RAW) counts.decoded++;
      return ex.ghostty_render_state_row_get(...args);
    },
    ghostty_row_get_multi(...args) {
      const result = ex.ghostty_row_get_multi(...args);
      if (++counts.wraps === 1) ex.memory.grow(1);
      return result;
    },
    ghostty_grid_ref_cell(...args) {
      const result = ex.ghostty_grid_ref_cell(...args);
      if (++counts.cell === 2) ex.memory.grow(1);
      return result;
    },
    ghostty_grid_ref_style(...args) { counts.style++; return ex.ghostty_grid_ref_style(...args); },
    ghostty_grid_ref_hyperlink_uri(...args) { counts.uri++; return ex.ghostty_grid_ref_hyperlink_uri(...args); },
    ghostty_grid_ref_graphemes(...args) { counts.cluster++; return ex.ghostty_grid_ref_graphemes(...args); },
  } });
  return { ex, ghostty, counts, live };
}

test("only buffer inspection reads wrap metadata, once per requested row and snapshot", async () => {
  const { ghostty, counts, live } = await fixture();
  const t = ghostty.createTerminal({ cols: 4, rows: 3, maxScrollback: 50 });
  try {
    t.write("abcdef\r\nghijklmnop\r\nZ");
    t.beginFrame();
    t.getLine(0);
    t.getScrollbackLine(2);
    t.endFrame();
    expect(counts.wraps).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(t.rowWrap(0, false)).toEqual({ wrapsToNext: true, continuesPrevious: true });
      expect(t.rowWrap(2, true)).toEqual({ wrapsToNext: true, continuesPrevious: false });
    }
    expect(counts.wraps).toBe(2);
    t.beginFrame();
    t.endFrame();
    expect(t.isRowWrapped(0)).toBe(true);
    expect(t.rowWrap(2, true)?.wrapsToNext).toBe(true);
    expect(counts.wraps).toBe(3);
    expect(counts.decoded).toBe(1); // One getLine, even across memory growth and a new snapshot.
    t.write("\r\n");
    expect(t.rowWrap(2, true)?.wrapsToNext).toBe(true);
    expect(counts.wraps).toBe(4);
  } finally {
    t.dispose();
  }
  expect(live.size).toBe(0);
});

test("random history reads agree with visible cells and defer link and grapheme text", async () => {
  const { ghostty, counts, live } = await fixture();
  const t = ghostty.createTerminal({ cols: 120, rows: 4, maxScrollback: 1000 });
  t.write("\x1b[31;1mred\x1b[0m \x1b]8;;https://example.org\x1b\\link\x1b]8;;\x1b\\ 界 👋 e\u0301 👩‍💻" +
    "\x1b[48;2;10;20;30m\x1b[K\x1b[0m\r\n\x1b[44m\x1b[K\x1b[0m\r\nplain");
  t.beginFrame();
  const rows = [t.getLine(0), t.getLine(1), t.getLine(2)];
  t.endFrame();
  t.write("\r\n".repeat(4));
  t.beginFrame();
  t.endFrame();
  const before = counts.alloc;
  expect(t.getScrollbackLine(0)).toEqual(rows[0]);
  expect(counts.style).toBe(1);
  expect(counts.cluster).toBe(2);
  expect(counts.uri).toBe(0);
  expect(counts.alloc - before).toBeLessThanOrEqual(1);
  const warmed = counts.alloc;
  expect(t.getScrollbackLine(1)).toEqual(rows[1]);
  expect(t.getScrollbackLine(2)).toEqual(rows[2]);
  expect(counts.cell).toBe(360);
  expect(counts.alloc).toBe(warmed);
  expect(t.getScrollbackLine(9999)).toBeNull();
  expect(t.getScrollbackHyperlinkUri(0, 4)).toBe("https://example.org");
  const x = rows[0]!.findIndex(c => c.codepoint === 0x1f469);
  expect(t.getScrollbackGraphemeString(0, x)).toBe("👩‍💻");
  t.dispose();
  expect(live.size).toBe(0);
});

test("normal input, viewport changes and mode reads stop allocating after warmup", async () => {
  const { ex, ghostty, counts, live } = await fixture();
  const t = ghostty.createTerminal({ cols: 80, rows: 24 });
  t.write("\x1b[?1000h\x1b[?1006h");
  const keys = ghostty.createKeyEncoder();
  const mouse = ghostty.createMouseEncoder();
  const key = { action: KeyAction.PRESS, key: Key.A, mods: 0 } as const;
  const send = () => {
    expect(t.getMode(1006, false)).toBe(true);
    t.scrollViewportBottom();
    mouse.setSize({ screenWidth: 800, screenHeight: 240, cellWidth: 10, cellHeight: 10 });
    mouse.setAnyButtonPressed(true);
    mouse.syncFromTerminal(t.handle);
    const click = mouse.encode({ action: MouseAction.PRESS, button: MouseButton.LEFT, mods: 0, x: 55, y: 45 });
    expect(new TextDecoder().decode(click!)).toBe("\x1b[<0;6;5M");
    return keys.encodeFor(t, { ...key, utf8: "a" });
  };
  const original = send();
  const warmed = counts.alloc;
  ex.memory.grow(1);
  for (let i = 0; i < 20; i++) {
    keys.encodeFor(t, { ...key, consumedMods: Mods.SHIFT, composing: true, unshiftedCodepoint: 97, utf8: "É" });
    expect(new TextDecoder().decode(keys.encodeFor(t, { ...key, key: Key.ENTER }))).toBe("\r");
    expect(send()).toEqual(original);
  }
  expect(counts.alloc).toBe(warmed);
  expect(counts.event).toBe(1);
  const long = "東京".repeat(50);
  expect(new TextDecoder().decode(keys.encodeFor(t, { ...key, utf8: long }))).toBe(long);
  expect(new TextDecoder().decode(original)).toBe("a");
  expect(new TextDecoder().decode(keys.encodeFor(t, { ...key, key: Key.ENTER }))).toBe("\r");
  keys.dispose();
  keys.dispose();
  mouse.dispose();
  t.dispose();
  expect(counts.freed).toBe(1);
  expect(live.size).toBe(0);
});

test("scratch survives nesting, throws, growth and a large output retry", async () => {
  const { ex } = await fixture();
  const scratch = new ScratchBuffer(ex);
  scratch.with(8, ptr => {
    new DataView(ex.memory.buffer).setUint8(ptr, 42);
    expect(() => scratch.with(8, nested => {
      expect(nested).not.toBe(ptr);
      throw new Error("inner");
    })).toThrow("inner");
    expect(new DataView(ex.memory.buffer).getUint8(ptr)).toBe(42);
  });
  const result = readOutput(ex, "fill", (buf, len, written) => {
    new DataView(ex.memory.buffer).setUint32(written, 512, true);
    if (len < 512) return GhosttyResult.OUT_OF_SPACE;
    new Uint8Array(ex.memory.buffer, buf, len).fill(123);
    ex.memory.grow(1);
    return GhosttyResult.SUCCESS;
  }, 64, scratch);
  expect(result).toEqual(new Uint8Array(512).fill(123));
  scratch.dispose();
});

test("find again batches the selection with its count but refreshes live results", async () => {
  const { ghostty, counts, live } = await fixture();
  const t = ghostty.createTerminal({ cols: 80, rows: 4 });
  t.write("東京\r\nunrelated\r\n東京");
  const search = new TerminalSearch(ghostty.exports, t.handle);
  expect(search.state()).toEqual({ total: 0, index: null, match: null });
  expect(search.find("東京", "older").match?.start.y).toBe(2);
  const warmed = counts.alloc;
  expect(search.find("東京", "older").match?.start.y).toBe(0);
  t.write("\r\n東京");
  expect(search.find("東京", "newer").total).toBe(3);
  expect(counts.batches).toBe(4);
  expect(counts.needles).toBe(1);
  expect(counts.alloc).toBe(warmed);
  expect(search.find("absent", "older")).toEqual({ total: 0, index: null, match: null });
  expect(search.find("", "older").match).toBeNull();
  expect(search.find("東京", "older").total).toBe(3);
  expect(counts.needles).toBe(4);
  search.free();
  t.dispose();
  expect(live.size).toBe(0);
});

test("headless Unicode reads reuse the codepoint window across long clusters and WASM growth", async () => {
  const { ghostty, ex, counts, live } = await fixture();
  const t = new HeadlessTerminal(ghostty, { columns: 120, rows: 2 });
  try {
    const read = (text: string) => {
      t.write("\x1b[H\x1b[2K" + text);
      const before = counts.alloc;
      expect(t.screen().lines[0]!.text).toBe(text);
      return counts.alloc - before;
    };
    read("a");
    const plain = read("b");
    const many = "e\u0301".repeat(100);
    expect(read(many)).toBe(plain);
    const long = "x" + "\u0301".repeat(40);
    expect(read(long)).toBe(plain + 1);
    ex.memory.grow(1);
    expect(read(long + many)).toBe(plain);
  } finally { t.dispose(); }
  expect(live.size).toBe(0);
});
