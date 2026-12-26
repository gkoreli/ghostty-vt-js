/**
 * Real-WASM coverage for shared render-state snapshots and their object and typed readers.
 * Run: bun test test/gpu-render-state.test.mts
 */

import { test } from "bun:test";
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { GpuFrame } from '../src/browser-terminal/gpu/core/frame.ts';
import { Ghostty } from '../src/engine/ghostty.ts';
import { defaultIndexedColor } from '../src/browser-terminal/terminal.ts';
import { CellFlags, CursorVisualStyle, RenderStateDirty, type GhosttyCell } from '../src/engine/types.ts';
import { RenderState } from '../src/engine/vt/render-state.ts';
import { GhosttyRenderStateData as Data, GhosttyRenderStateRowData as Row } from '../src/wasm/abi.ts';
import { compileFromBytes, instantiateModule } from '../src/wasm/compile.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));


async function makeGhostty(): Promise<Ghostty> {
  const bytes = readFileSync(join(__dirname, '../wasm/ghostty-vt.wasm'));
  const module = await compileFromBytes(bytes);
  const instance = await instantiateModule(module);
  return Ghostty.fromInstance({ exports: instance.exports });
}

test('object readers decode only requested rows, including after a typed frame', async () => {
  const { exports: ex } = await makeGhostty();
  const reads = { rows: 0, flags: 0, advances: 0, palettes: 0 };
  let allocations = 0;
  const ghostty = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_wasm_alloc(size) {
      allocations++;
      return ex.ghostty_wasm_alloc(size);
    },
    ghostty_render_state_row_get(...args) {
      if (args[1] === Row.CELLS_RAW) reads.rows++;
      if (args[1] === Row.DIRTY) reads.flags++;
      return ex.ghostty_render_state_row_get(...args);
    },
    ghostty_render_state_row_iterator_next(iter) {
      reads.advances++;
      return ex.ghostty_render_state_row_iterator_next(iter);
    },
    ghostty_render_state_get(...args) {
      if (args[1] === Data.COLORS) reads.palettes++;
      return ex.ghostty_render_state_get(...args);
    },
  } });
  const terminal = ghostty.createTerminal({ cols: 200, rows: 50, maxScrollback: 0 });
  const state = terminal.renderState;
  try {
    terminal.write('A\x1b[50;1HZ');
    assert.equal(terminal.beginFrame(), RenderStateDirty.FULL);
    for (let y = 0; y < 50; y++) assert.equal(terminal.getLine(y)?.length, 200);
    assert.deepEqual(reads, { rows: 50, flags: 0, advances: 50, palettes: 1 });
    terminal.endFrame();

    reads.rows = reads.advances = reads.palettes = 0;
    const warm = allocations;
    assert.equal(terminal.beginFrame(), RenderStateDirty.NONE);
    for (let y = 0; y < 50; y++) assert.equal(terminal.isRowDirty(y), false);
    assert.equal(state.getRow(50), null);
    terminal.endFrame();
    assert.deepEqual(reads, { rows: 0, flags: 0, advances: 0, palettes: 0 });
    assert.equal(allocations, warm);

    terminal.write('\x1b[20;1HBe\u0301\x1b[50;2H');
    const beforeSparse = allocations;
    assert.equal(terminal.beginFrame(), RenderStateDirty.PARTIAL);
    const changed = Array.from({ length: 50 }, (_, y) => y).filter(y => terminal.isRowDirty(y));
    assert.deepEqual(changed, [19, 49]);
    assert.equal(reads.rows, 0);
    for (const y of changed) terminal.getLine(y);
    assert.equal(state.getRow(19)?.[0].codepoint, 66);
    assert.deepEqual(reads, { rows: 2, flags: 0, advances: 50, palettes: 1 });
    assert.equal(allocations, beforeSparse, 'the partial frame reuses WASM scratch');
    terminal.endFrame();
    assert.equal(terminal.isRowDirty(19), false);

    const frame = new GpuFrame();
    state.updateInto(terminal.handle, frame);
    state.clearDirty();
    reads.rows = reads.advances = reads.palettes = 0;
    assert.equal(state.updateInto(terminal.handle, frame), RenderStateDirty.NONE);
    assert.equal(terminal.getLine(19)?.[0].codepoint, 66);
    assert.equal(state.getRowGraphemes(19)[1], 'e\u0301');
    assert.deepEqual(reads, { rows: 1, flags: 0, advances: 20, palettes: 1 });
  } finally {
    terminal.dispose();
  }
});

test("a reusable paint row agrees with retained lines without hydrating the frame or palette", async () => {
  const { exports: ex } = await makeGhostty();
  let palettes = 0;
  const module = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_render_state_get(...args) {
      if (args[1] === Data.COLORS) palettes++;
      return ex.ghostty_render_state_get(...args);
    },
  } });
  const t = module.createTerminal({ cols: 40, rows: 4 });
  try {
    const frame = t.renderState;
    const cells: GhosttyCell[] = [];
    t.write("\x1b]10;#123456\x07\x1b]11;#fedcba\x07\x1b[35;1mB\x1b[0m e\u0301漢👩🏽‍💻\r\n" +
      "\x1b[38;2;4;5;6;48;5;1;3;4;9;7mtest\x1b[0m\r\n\x1b]8;;https://example.com\x07link\x1b]8;;\x07");
    t.beginFrame();
    const saved = [0, 1, 2, 3].map(y => {
      const previous = cells.slice();
      assert.equal(t.getPaintLine(y, cells), cells);
      assert.equal(cells.length, 40);
      previous.forEach((cell, x) => assert.equal(cells[x], cell));
      return structuredClone(cells);
    });
    assert.equal(frame["rowCache"].length, 0);
    assert.equal(palettes, 0);
    t.endFrame();
    t.write("\x1b[H\x1b[2J");
    for (const [y, row] of saved.entries()) {
      const line = t.getLine(y)!;
      const clusters = frame.getRowGraphemes(y);
      for (const [x, { grapheme, ...cell }] of row.entries()) {
        assert.deepEqual(cell, line[x]);
        assert.equal(grapheme, clusters[x]);
      }
    }
    assert.equal(palettes, 1);
    t.resize(8, 2);
    t.beginFrame();
    assert.equal(t.getPaintLine(0, cells)!.length, 8);
    assert.equal(t.getPaintLine(2, cells), null);
    t.endFrame();
  } finally { t.dispose(); }
});

test('lazy rows stay on the captured screen across writes, resizes, backward reads and memory growth', async () => {
  const ghostty = await makeGhostty();
  const terminal = ghostty.createTerminal({ cols: 8, rows: 3, maxScrollback: 0 });
  const state = terminal.renderState;
  try {
    terminal.write('\x1b[31mA\x1b[0m\r\ne\u0301\r\nZ');
    terminal.beginFrame();
    const first = state.getRow(0)!;
    const color = { ...first[0].fg! };
    first[0].fg!.r ^= 255;
    first[0].codepoint = 0;
    terminal.endFrame();
    assert.equal(terminal.beginFrame(), RenderStateDirty.NONE);
    terminal.write('\x1b[1;1HB\r\nC\r\nD');
    terminal.resize(12, 4);
    terminal.endFrame();

    const last = state.getRow(2)!;
    assert.equal(last.length, 8);
    assert.equal(last[0].codepoint, 90);
    assert.equal(state.getRow(3), null);
    ghostty.exports.memory.grow(1);
    const captured = state.getRow(0)!;
    assert.equal(captured[0].codepoint, 65);
    assert.deepEqual(captured[0].fg, color);
    assert.equal(state.getRowGraphemes(1)[0], 'e\u0301');
    assert.equal(state.getRow(2), last);

    terminal.beginFrame();
    assert.equal(state.getRow(0)?.length, 12);
    assert.equal(state.getRow(0)?.[0].codepoint, 66);
    assert.equal(captured[0].codepoint, 65);
    assert.equal(last[0].codepoint, 90);
  } finally {
    terminal.dispose();
  }
  assert.throws(() => state.getRow(0), /disposed/);
  assert.throws(() => state.colors, /disposed/);
});

test('a previously sized frame catches up after other writers consume damage', async () => {
  const terminal = (await makeGhostty()).createTerminal({ cols: 4, rows: 2 });
  const state = terminal.renderState;
  const a = new GpuFrame();
  const b = new GpuFrame();
  try {
    terminal.write('A');
    state.updateInto(terminal.handle, a);
    state.clearDirty();
    terminal.write('e\u0301');
    state.updateInto(terminal.handle, b);
    state.clearDirty();
    assert.equal(state.updateInto(terminal.handle, a), RenderStateDirty.NONE);
    assert.equal(a.cellText(1), 'e\u0301');
    state.clearDirty();
    terminal.write('\r\nZ');
    terminal.beginFrame();
    assert.equal(state.getRow(1)?.[0].codepoint, 90);
    terminal.endFrame();
    assert.equal(state.updateInto(terminal.handle, a), RenderStateDirty.NONE);
    assert.equal(a.cellText(4), 'Z');
    assert.equal(a.cellText(1), 'e\u0301');
  } finally {
    terminal.dispose();
  }
});

test('real WASM render state fills and preserves the typed frame', async () => {
  const ghostty = await makeGhostty();
  const terminal = ghostty.createTerminal({ cols: 8, rows: 2, maxScrollback: 10 });
  const state = terminal.renderState;
  const frame = new GpuFrame();

  terminal.write('\x1b[6 qA\x1b[1;31mB\x1b[0m e\u0301');
  const dirty = state.updateInto(terminal.handle, frame);

  assert.equal(dirty, RenderStateDirty.FULL);
  assert.equal(frame.cols, 8);
  assert.equal(frame.rows, 2);
  assert.equal(frame.codepoints[0], 'A'.codePointAt(0));
  assert.equal(frame.codepoints[1], 'B'.codePointAt(0));
  assert.ok((frame.styles[1] & CellFlags.BOLD) !== 0, 'style flags are packed directly');
  assert.notEqual(frame.foregrounds[1], frame.defaultForeground, 'explicit ANSI foreground resolved');

  const combiningIndex = 3;
  assert.equal(frame.codepoints[combiningIndex], 'e'.codePointAt(0));
  assert.equal(frame.graphemeLengths[combiningIndex], 2);
  assert.equal(frame.cellText(combiningIndex), 'e\u0301');
  assert.deepEqual([...frame.dirtyRows], [1, 1]);
  assert.equal(terminal.getCursor().x, 4, 'cursor metadata shares the typed snapshot');
  assert.equal(state.cursor.visualStyle, CursorVisualStyle.BAR, 'typed update preserves cursor style');
  assert.equal(
    terminal.getLine(0)?.[0].codepoint,
    'A'.codePointAt(0),
    'legacy row objects materialize only when requested',
  );

  state.clearDirty();
  const clean = state.updateInto(terminal.handle, frame);
  assert.equal(clean, RenderStateDirty.NONE);
  assert.deepEqual([...frame.dirtyRows], [0, 0]);
  assert.equal(frame.cellText(combiningIndex), 'e\u0301', 'clean row preserves sidecar offsets');

  terminal.write('\r\nZ');
  const partial = state.updateInto(terminal.handle, frame);
  assert.notEqual(partial, RenderStateDirty.NONE);
  assert.equal(frame.codepoints[8], 'Z'.codePointAt(0));
  assert.equal(frame.cellText(combiningIndex), 'e\u0301', 'partial update preserves clean row data');

  terminal.write('\r\n1\r\n2\r\n3');
  state.updateInto(terminal.handle, frame);
  const bottomCursor = { ...state.cursor };
  terminal.scrollViewportRow(0);
  state.updateInto(terminal.handle, frame);
  terminal.scrollViewportBottom();
  state.updateInto(terminal.handle, frame);
  assert.deepEqual(state.cursor, bottomCursor, 'bottom resnapshot restores canonical cursor metadata');
  assert.equal(
    terminal.getLine(state.rows - 1)?.[0].codepoint,
    '3'.codePointAt(0),
    'legacy rows materialize from the restored bottom snapshot',
  );

  terminal.dispose();
});

test('typed frame reads rebind WASM views after linear-memory growth mid-row', async () => {
  const bytes = readFileSync(join(__dirname, '../wasm/ghostty-vt.wasm'));
  const module = await compileFromBytes(bytes);
  const instance = await instantiateModule(module);
  let growths = 0;
  const originalCellRead = instance.exports.ghostty_render_state_row_cells_get;
  const originalBatch = instance.exports.ghostty_render_state_row_cells_get_multi;
  const originalSelect = instance.exports.ghostty_render_state_row_cells_select;
  const exports = {
    ...instance.exports,
    // Calls in the middle of a row grow memory, which replaces the buffer every view reads; the cells after them are
    // still decoded from the row's raw view. A select alone (a cell whose style the row already read) grows it too.
    ghostty_render_state_row_cells_get(...args: Parameters<typeof originalCellRead>) {
      const result = originalCellRead(...args);
      instance.exports.memory.grow(1);
      growths++;
      return result;
    },
    ghostty_render_state_row_cells_get_multi(...args: Parameters<typeof originalBatch>) {
      const result = originalBatch(...args);
      instance.exports.memory.grow(1);
      growths++;
      return result;
    },
    ghostty_render_state_row_cells_select(...args: Parameters<typeof originalSelect>) {
      const result = originalSelect(...args);
      instance.exports.memory.grow(1);
      growths++;
      return result;
    },
  };
  const ghostty = Ghostty.fromInstance({ exports });
  const terminal = ghostty.createTerminal({ cols: 4, rows: 1, maxScrollback: 0 });
  const state = new RenderState({ exports });
  const frame = new GpuFrame();

  terminal.write('\x1b[31mBB\x1b[0mC\x1b[44mD');
  state.updateInto(terminal.handle, frame);

  assert.ok(growths >= 5, 'the selections, style batches and fallback color read all grew memory');
  assert.equal(frame.codepoints[0], 'B'.codePointAt(0));
  assert.equal(frame.codepoints[1], 'B'.codePointAt(0));
  assert.notEqual(frame.foregrounds[0], frame.defaultForeground, 'the styled cell read across the growth has its color');
  assert.equal(frame.foregrounds[1], frame.foregrounds[0], 'the second cell of the style has the same color');
  assert.equal(frame.codepoints[2], 'C'.codePointAt(0), 'the cell after the growth is read through new views');
  assert.equal(frame.foregrounds[3], frame.defaultForeground);
  assert.notEqual(frame.backgrounds[3], frame.defaultBackground);

  state.dispose();
  terminal.dispose();
});

/** The GPU frame and the Canvas rows read a row the same way, every cell at its own column. */
test('the GPU frame and the Canvas rows read every cell at its column (wide, graphemes, styles, links, backgrounds)', async () => {
  const ghostty = await makeGhostty();
  const terminal = ghostty.createTerminal({ cols: 16, rows: 1, maxScrollback: 0 });
  // Wide characters, a grapheme, two styles that alternate (the second use of each comes from the row's memo), a
  // hyperlink, and background-only cells from an erase in a colored background.
  terminal.write(
    '漢字\x1b[31mr\x1b[32mg\x1b[31mr\x1b[0me\u0301\x1b]8;;https://example.com\x1b\\L\x1b]8;;\x1b\\\x1b[1;34mb\x1b[0mz\x1b[44m\x1b[K',
  );
  const state = terminal.renderState;
  const frame = new GpuFrame();
  state.updateInto(terminal.handle, frame);

  const text = (x: number) => (frame.codepoints[x] ? String.fromCodePoint(frame.codepoints[x]) : '');
  assert.deepEqual(
    [...frame.widths.slice(0, 13)],
    [2, 0, 2, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    'a wide cell is 2, its spacer 0',
  );
  assert.equal([0, 2, 4, 5, 6, 7, 8, 9, 10].map(text).join(''), '漢字rgreLbz');
  assert.equal(frame.cellText(7), 'e\u0301', 'the grapheme keeps its combining mark');
  assert.equal(frame.foregrounds[4], frame.foregrounds[6], 'the same style gives the same color');
  assert.notEqual(frame.foregrounds[4], frame.foregrounds[5], 'another style gives another');
  assert.equal(frame.foregrounds[7], frame.defaultForeground, 'an unstyled cell has the default foreground');
  assert.equal(frame.hyperlinks[8], 1, 'the hyperlink cell says so');
  assert.equal(frame.hyperlinks[9], 0);
  assert.ok((frame.styles[9] & CellFlags.BOLD) !== 0, 'bold comes from the style');
  assert.notEqual(frame.backgrounds[12], frame.defaultBackground, 'an erased cell keeps the background it was erased with');
  assert.equal(frame.backgrounds[12], frame.backgrounds[15]);

  const canvasRow = state.getRow(0)!;
  assert.equal(canvasRow.length, 16);
  const line = terminal.getLine(0)!;
  assert.equal(line.map((cell) => (cell.codepoint ? String.fromCodePoint(cell.codepoint) : '')).join(''), '漢字rgreLbz', 'getLine loses no cell after the wide ones');
  for (let x = 0; x < 16; x++) {
    assert.equal(canvasRow[x].codepoint, frame.codepoints[x], `column ${x}: the Canvas row has the frame's codepoint`);
    assert.equal(canvasRow[x].width, frame.widths[x], `column ${x}: and its width`);
    assert.equal(canvasRow[x].flags, frame.styles[x], `column ${x}: and its style`);
  }
  assert.equal(canvasRow[7].graphemeLen, 1, 'the Canvas row counts the extra codepoint');
  assert.equal(canvasRow[7].fg, null, 'a color the cell does not have is null for the Canvas renderer');
  assert.notEqual(canvasRow[12].bg, null);

  terminal.dispose();
});

test('one style batch resolves a foreground and optional background without leaking absent colors', async () => {
  const { exports: ex } = await makeGhostty();
  let batches = 0, singles = 0;
  const term = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_render_state_row_cells_get_multi(...args) {
      batches++;
      return ex.ghostty_render_state_row_cells_get_multi(...args);
    },
    ghostty_render_state_row_cells_get(...args) {
      singles++;
      return ex.ghostty_render_state_row_cells_get(...args);
    },
  } }).createTerminal({ cols: 12, rows: 1 });
  try {
    term.write('\x1b[1;38;2;1;2;3;48;2;4;5;6mAA\x1b[49mBB\x1b[39mCC\x1b[48;2;7;8;9mDD');
    term.beginFrame();
    const row = term.renderState.getRow(0)!;
    assert.equal(batches, 4);
    assert.equal(singles, 2, 'a missing foreground stops the batch before background');
    assert.deepEqual(row.slice(0,8).map(cell => [cell.fg?.r,cell.bg?.r]), [
      [1,4], [1,4], [1,undefined], [1,undefined],
      [undefined,undefined], [undefined,undefined], [undefined,7], [undefined,7],
    ]);
    assert.ok(row.slice(0,8).every(cell => cell.flags & CellFlags.BOLD));
    term.endFrame();
  } finally { term.dispose(); }
});

test('incomplete style metadata never reuses a previous color and the next frame can retry', async () => {
  const { exports: ex } = await makeGhostty();
  let fail = true;
  const term = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_render_state_row_cells_get_multi(handle, count, keys, values, written) {
      return ex.ghostty_render_state_row_cells_get_multi(handle, fail ? 1 : count, keys, values, written);
    },
  } }).createTerminal({ cols: 4, rows: 1 });
  const frame = new GpuFrame();
  try {
    term.write('\x1b[38;2;1;2;3mA');
    assert.throws(() => term.renderState.updateInto(term.handle, frame), /Incomplete cell style/);
    fail = false;
    term.renderState.updateInto(term.handle, frame);
    assert.equal(frame.foregrounds[0], 0xff030201);
    assert.equal(frame.backgrounds[0], frame.defaultBackground);
  } finally { term.dispose(); }
});

test('erased areas read true color from packed cells and resolve a palette fill once per row', async () => {
  const original = await makeGhostty();
  const ex = original.exports;
  let selects = 0, reads = 0;
  const term = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_render_state_row_cells_select(...args) {
      selects++;
      return ex.ghostty_render_state_row_cells_select(...args);
    },
    ghostty_render_state_row_cells_get(...args) {
      reads++;
      return ex.ghostty_render_state_row_cells_get(...args);
    },
  } }).createTerminal({ cols: 80, rows: 1 });
  const frame = new GpuFrame();
  try {
    const check = (rgb: number, calls: number) => {
      selects = reads = 0;
      term.renderState.updateInto(term.handle, frame);
      assert.equal(selects, calls);
      assert.equal(reads, calls);
      for (let x = 0; x < 80; x++) {
        assert.equal(frame.backgrounds[x], rgb);
        assert.equal(frame.styles[x], CellFlags.EXPLICIT_BACKGROUND);
      }
      term.renderState.clearDirty();
    };
    term.write('\x1b[48;2;253;17;128m\x1b[2K');
    check(0xff8011fd, 0);
    term.write('\x1b]4;4;#123456\x07\x1b[44m\x1b[2K');
    check(0xff563412, 1);
    term.write('\x1b]4;4;#abcdef\x07\x1b[2K');
    check(0xffefcdab, 1);
    term.write('\x1b[0m\x1b[2K');
    term.renderState.updateInto(term.handle, frame);
    assert.ok(frame.backgrounds.every(value => value === frame.defaultBackground));
    assert.ok(frame.styles.every(value => value === 0));
  } finally { term.dispose(); }
});

test('an explicit background survives color resolution, erasure, and scrolling into history', async () => {
  const term = (await makeGhostty()).createTerminal({ cols: 8, rows: 2, maxScrollback: 100 });
  const frame = new GpuFrame();
  try {
    const green = { r: 0, g: 200, b: 0 };
    term.setForegroundColor({ r: 255, g: 255, b: 255 });
    term.setBackgroundColor(green);
    term.setPalette(Array.from({ length: 256 }, (_, i) => i === 4 ? green : defaultIndexedColor(i)));
    term.write('A\x1b[44mB\x1b[48;2;0;200;0mC\x1b[K\x1b[0m');
    const check = (flags: number, x: number) => {
      assert.equal(!!(flags & CellFlags.EXPLICIT_BACKGROUND), x !== 0, 'column ' + x);
    };
    term.renderState.updateInto(term.handle, frame);
    const line = term.getLine(0)!;
    for (let x = 0; x < 8; x++) {
      assert.equal(frame.backgrounds[x], frame.defaultBackground);
      check(frame.styles[x], x);
      check(line[x].flags, x);
    }
    term.write('\r\n\r\n');
    const history = term.getScrollbackLine(0)!;
    for (let x = 0; x < 8; x++) check(history[x].flags, x);
  } finally { term.dispose(); }
});

test('indexed palette colors agree across typed and Canvas extraction', async () => {
  const ghostty = await makeGhostty();
  const terminal = ghostty.createTerminal({ cols: 4, rows: 1, maxScrollback: 0 });
  const state = terminal.renderState;
  const frame = new GpuFrame();
  const palette = Array.from({ length: 256 }, (_, index) => defaultIndexedColor(index));

  terminal.setPalette(palette);
  terminal.write('\x1b[38;5;45mP');
  state.updateInto(terminal.handle, frame);

  const expected = { r: 0, g: 215, b: 255 };
  assert.deepEqual(defaultIndexedColor(45), expected, 'indexed fallback uses the xterm color cube');
  assert.equal(frame.foregrounds[0], 0xffffd700, 'typed frame resolves indexed SGR to packed RGB');
  const legacyCell = terminal.getLine(0)?.[0];
  assert.deepEqual(
    legacyCell && { r: legacyCell.fg_r, g: legacyCell.fg_g, b: legacyCell.fg_b },
    expected,
    'Canvas row materialization preserves the same resolved indexed RGB',
  );

  terminal.dispose();
});



test('native dirty iteration keeps sparse row indices and fills a fresh frame on a clean screen', async () => {
  const terminal = (await makeGhostty()).createTerminal({ cols: 12, rows: 8, maxScrollback: 0 });
  try {
    const state = terminal.renderState;
    const frame = new GpuFrame();
    terminal.write('A\x1b[4;1H漢\x1b[8;1HZ');
    state.updateInto(terminal.handle, frame);
    state.clearDirty();

    terminal.write('\x1b[2;1HB\x1b[7;1He\u0301\x1b[8;2H');
    assert.equal(state.updateInto(terminal.handle, frame), RenderStateDirty.PARTIAL);
    assert.equal(frame.dirtyRows[1], 1);
    assert.equal(frame.dirtyRows[3], 0);
    assert.equal(frame.dirtyRows[6], 1);
    assert.equal(frame.cellText(12), 'B');
    assert.equal(frame.cellText(3 * 12), '漢');
    assert.equal(frame.cellText(6 * 12), 'e\u0301');

    state.clearDirty();
    assert.equal(state.updateInto(terminal.handle, frame), RenderStateDirty.NONE);
    assert.ok(!frame.dirtyRows.some(Boolean));
    const replacement = new GpuFrame();
    state.updateInto(terminal.handle, replacement);
    assert.equal(replacement.fullRedraw, true);
    assert.deepEqual(replacement.codepoints, frame.codepoints);
    assert.equal(replacement.cellText(6 * 12), 'e\u0301');
  } finally {
    terminal.dispose();
  }
});

test("each frame reads one structured cursor, including growth, offscreen rows and optional colors", async () => {
  const { exports: ex } = await makeGhostty();
  const reads: number[][] = [];
  let incomplete = false;
  const module = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_render_state_get_multi(handle, count, keys, values, written) {
      reads.push(Array.from(new Uint32Array(ex.memory.buffer, keys, count)));
      const result = ex.ghostty_render_state_get_multi(handle, count, keys, values, written);
      ex.memory.grow(1);
      if (incomplete) new DataView(ex.memory.buffer).setUint32(written, 1, true);
      return result;
    },
    ghostty_render_state_get(handle, key, ptr) {
      assert.equal(key, Data.ROW_ITERATOR, "no per-scalar getter for a frame");
      return ex.ghostty_render_state_get(handle, key, ptr);
    },
  } });
  const t = module.createTerminal({ cols: 12, rows: 2, maxScrollback: 30 });
  const state = t.renderState;
  const frame = new GpuFrame();
  try {
    t.write("first\r\nsecond\r\nlast\x1b[6 q");
    state.update(t.handle);
    const base = [Data.COLS, Data.ROWS, Data.DIRTY, Data.CURSOR];
    assert.deepEqual(reads, [base]);
    const live = state.cursor;
    assert.equal(live.x, 4);
    assert.equal(live.y, 1);
    state.updateInto(t.handle, frame);
    assert.deepEqual(reads[1], [...base, Data.COLOR_FOREGROUND, Data.COLOR_BACKGROUND, Data.COLOR_CURSOR]);
    assert.equal(frame.cursorColor, frame.defaultForeground);
    assert.deepEqual(state.cursor, live);
    t.write("\x1b]12;#123456\x07");
    state.updateInto(t.handle, frame);
    assert.equal(frame.cursorColor, 0xff563412);
    t.scrollViewportRow(0);
    state.updateInto(t.handle, frame);
    assert.equal(state.cursor.hasValue, false);
    assert.deepEqual(frame.cursor, { x: 0, y: 0, visible: false });
    assert.equal(reads.length, 4);

    // A truncated mandatory batch must not be mistaken for an absent cursor color.
    t.scrollViewportBottom();
    incomplete = true;
    assert.throws(() => state.update(t.handle), /Incomplete render state/);
    incomplete = false;
    state.update(t.handle);
    assert.deepEqual(state.cursor, live);
  } finally { t.dispose(); }
});
