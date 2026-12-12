// Usage: node repro.mjs [all|search|reflow|growth] [path/to/ghostty-vt.wasm]
// Uses only the official wasm32 C ABI. No JavaScript terminal library or network.
// On the pinned release, expect the controls to pass and the defects to reproduce.
// Exit code 1 indicates at least one failed invariant. Coordinates are zero-based.
// Headers: https://github.com/ghostty-org/ghostty/tree/vt-1.1.0/include/ghostty/vt
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import assert from 'node:assert/strict';

const [scenario = 'all', file, ...extra] = process.argv.slice(2);
if (extra.length || !['all', 'search', 'reflow', 'growth'].includes(scenario)) {
  console.error('Usage: node repro.mjs [all|search|reflow|growth] [path/to/ghostty-vt.wasm]');
  process.exit(2);
}
const path = file ?? new URL('../../../packages/ghostty-vt-js/wasm/ghostty-vt.wasm', import.meta.url);
const wasm = readFileSync(path);
const hash = createHash('sha256').update(wasm).digest('hex');
console.log('WASM SHA-256', hash);
if (hash !== '88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b') {
  console.warn('Different artifact. Confirm wasm32 ABI compatibility and check page boundaries before interpreting the results.');
}
const { instance: { exports: vt } } = await WebAssembly.instantiate(wasm, {});
// One shared wasm32 scratch buffer. Copy out results before the next call
// reuses their storage, and refresh views in case WASM grew its memory.
const capacity = 1024 * 1024;
const p = vt.ghostty_wasm_alloc(capacity);
assert(p);
const mem = () => new DataView(vt.memory.buffer);
const bytes = () => new Uint8Array(vt.memory.buffer, p, capacity);
const store = (at, v) => mem().setUint32(at, v, true);
const word = at => mem().getUint32(at, true);
const half = at => mem().getUint16(at, true);
const ok = result => assert.equal(result, 0, 'Ghostty C call failed');
function handle(result) {
  ok(result);
  return word(p);
}
const failures = [];
function check(label, actual, expected) {
  const pass = same(actual, expected);
  console.log(pass ? 'PASS' : 'FAIL', label, JSON.stringify({ actual, expected }));
  if (!pass) failures.push(label);
}
const open = (cols, rows) => handle(vt.ghostty_terminal_new(0, p, cols, rows));
const free = t => vt.ghostty_terminal_free(t);
const resize = (t, cols, rows) => ok(vt.ghostty_terminal_resize(t, cols, rows, 8, 16));
function write(t, text) {
  const data = Buffer.from(text);
  bytes().set(data);
  vt.ghostty_terminal_vt_write(t, p, data.length);
}
function cursor(t) {
  return [3, 4].map(key => {
    ok(vt.ghostty_terminal_get(t, key, p)); // CURSOR_X, CURSOR_Y
    return half(p);
  });
}
function snapshot(t) {
  ok(vt.ghostty_snapshot_encode_buf(t, p + 8, capacity - 8, p));
  return Buffer.from(bytes().subarray(8, 8 + word(p)));
}
function restore(data) {
  bytes().set(data, 8);
  const d = handle(vt.ghostty_snapshot_decoder_new_buf(0, p, p + 8, data.length));
  try {
    return handle(vt.ghostty_snapshot_decoder_decode(d, p));
  } finally {
    vt.ghostty_snapshot_decoder_free(d);
  }
}
function activeCellRef(t, x, y) {
  bytes().fill(0, 0, 24); // GhosttyPoint, tag ACTIVE
  mem().setUint16(p + 8, x, true);
  store(p + 12, y);
  ok(vt.ghostty_terminal_grid_ref(t, p, p + 24));
  return p + 24;
}
function asciiRow(t, y, cols) {
  let text = '';
  for (let x = 0; x < cols; x++) {
    ok(vt.ghostty_grid_ref_cell(activeCellRef(t, x, y), p + 32));
    const cell = mem().getBigUint64(p + 32, true);
    ok(vt.ghostty_cell_get(cell, 1, p)); // CELL_DATA_CODEPOINT
    text += String.fromCodePoint(word(p) || 32);
  }
  return text.trimEnd();
}
function wrapped(t) {
  const ref = activeCellRef(t, 0, 0);
  ok(vt.ghostty_grid_ref_row(ref, p + 32));
  const row = mem().getBigUint64(p + 32, true);
  ok(vt.ghostty_row_get(row, 1, p)); // ROW_DATA_WRAP
  return Boolean(mem().getUint8(p));
}
function scroll(t, tag, row = 0) {
  bytes().fill(0, 0, 24);
  store(p, tag);
  store(p + 8, row);
  ok(vt.ghostty_terminal_scroll_viewport(t, p));
}

function search(t, needle) {
  const s = handle(vt.ghostty_search_new(0, p, t));
  try {
    const input = Buffer.from(needle);
    bytes().set(input, 8);
    store(p, p + 8);
    store(p + 4, input.length);
    ok(vt.ghostty_search_set(s, 1, p)); // NEEDLE
    ok(vt.ghostty_search_run(s));
    ok(vt.ghostty_search_get(s, 3, p)); // TOTAL_MATCHES
    const count = word(p);
    const coord = ref => {
      ok(vt.ghostty_terminal_point_from_grid_ref(t, ref, 2, p + 16)); // SCREEN
      return [half(p + 16), word(p + 20)];
    };
    function ranges(key) {
      // wasm32 GhosttySelectionBuffer {ptr, cap, len}, 20 bytes per selection.
      store(p, p + 32);
      store(p + 4, Math.floor((capacity - 32) / 20));
      ok(vt.ghostty_search_get(s, key, p));
      return Array.from({ length: word(p + 8) }, (_, i) => {
        const base = p + 32 + i * 20;
        return [coord(base), coord(base + 8)];
      });
    }
    const all = ranges(6); // MATCHES, newest first
    assert.equal(all.length, count);
    return { all, viewport: ranges(7) }; // VIEWPORT_MATCHES, separate search
  } finally {
    vt.ghostty_search_free(s);
  }
}

if (scenario === 'all' || scenario === 'search') {
  console.log('\nSearch at 120 columns, 32 rows. The first page ends at line 383 on 1.1.0 ReleaseSmall.');
  {
    const t = open(120, 32);
    for (let line = 1; line <= 414; line++) {
      write(t, 'log' + line + '\r\n');
      if ([383, 384, 400, 413, 414].includes(line)) {
        const { all } = search(t, 'log');
        check('newest line at ' + line, all.length ? all[0][0][1] + 1 : null, line);
      }
    }
    free(t);
  }
  for (const prefix of [381, 382, 383]) {
    for (const [label, tail, expected] of [
      ['newest first', 'error A\r\nerror B\r\n', [prefix + 1, prefix]],
      ['wrapped word', 'x'.repeat(118) + 'error\r\n', [prefix]],
      ['single hit', 'error' + 'x'.repeat(116) + '\r\n' + 'other\r\n'.repeat(30), [prefix]],
    ]) {
      const t = open(120, 32);
      write(t, 'ordinary\r\n'.repeat(prefix) + tail);
      const { all, viewport } = search(t, 'error');
      check(label + ' after ' + prefix + ' lines', all.map(m => m[0][1]), expected);
      if (label === 'wrapped word' && prefix === 382) {
        check('viewport sees both fragments', viewport, [[[118, 382], [2, 383]]]);
      }
      free(t);
    }
  }
  {
    const t = open(120, 32);
    write(t, 'log\r\n'.repeat(382) + 'log' + 'x'.repeat(118) + '\r\n'.repeat(31));
    const { all } = search(t, 'log');
    check('distinct physical matches', new Set(all.map(m => JSON.stringify(m))).size, 383);
    check('one result per occurrence', all.length, 383);
    free(t);
  }
}

if (scenario === 'all' || scenario === 'reflow') {
  console.log('\nBlank continuation followed by a hard line break');
  for (const erase of [false, true]) {
    const t = open(4, 4);
    write(t, erase ? 'abcde\x1b[2K\r\nZ' : 'abcde\r\nZ');
    resize(t, 6, 4);
    const rows = [asciiRow(t, 0, 6), asciiRow(t, 1, 6)];
    check(erase ? 'erased continuation' : 'intact continuation',
      { rows, cursor: cursor(t) }, { rows: [erase ? 'abcd' : 'abcde', 'Z'], cursor: [1, 1] });
    free(t);
  }
  {
    const a = open(4, 2);
    write(a, 'abcdefghi\x1b[H\x1b[K\n');
    const saved = snapshot(a);
    const b = restore(saved);
    check('snapshot round trip is byte-identical', saved.equals(snapshot(b)), true);
    for (const t of [a, b]) resize(t, 6, 2);
    check('cursor after restore vs uninterrupted', cursor(b), cursor(a));
    free(a);
    free(b);
  }
  {
    const a = open(4, 2);
    const b = open(4, 2);
    for (const t of [a, b]) write(t, 'abcde\x1b[2K\r\n12345');
    scroll(b, 3, 1); // absolute row 1
    scroll(b, 1);    // return to bottom
    check('two live terminals before resize', snapshot(a).equals(snapshot(b)), true);
    for (const t of [a, b]) resize(t, 6, 2);
    check('cursor after a scroll round trip vs no scrolling', cursor(b), cursor(a));
    free(a);
    free(b);
  }
}

if (scenario === 'all' || scenario === 'growth') {
  console.log('\nWidening without reflow');
  for (const alt of [false, true]) {
    const label = alt ? 'alternate' : 'primary';
    const a = open(6, 2);
    write(a, alt ? '\x1b[?1049h' : '\x1b[?7l');
    resize(a, 2, 2);
    const b = restore(snapshot(a));
    for (const t of [a, b]) write(t, alt ? 'abc' : '\x1b[?7habc\x1b[?7l');
    check(label + ' wraps before growth', [wrapped(a), wrapped(b)], [true, true]);
    for (const t of [a, b]) resize(t, 3, 2);
    check(label + ' wrap after growth, restored vs live', wrapped(b), wrapped(a));
    if (!alt) {
      for (const t of [a, b]) {
        write(t, '\x1b[?7h');
        resize(t, 6, 2);
      }
      check('cursor after re-enabling wrap, restored vs live', cursor(b), cursor(a));
    }
    free(a);
    free(b);
  }
  // Same logical width but different allocation histories. No snapshot is decoded.
  // At 3 both fit in place. At 4 only the larger page fits. At 7 both must grow.
  console.log('\nTwo live terminals with different original widths');
  for (const width of [3, 4, 7]) {
    const a = open(6, 2);
    const b = open(3, 2);
    for (const t of [a, b]) {
      write(t, '\x1b[?7l');
      resize(t, 2, 2);
      write(t, '\x1b[?7habc\x1b[?7l');
    }
    check('identical snapshots before growing to ' + width, snapshot(a).equals(snapshot(b)), true);
    for (const t of [a, b]) resize(t, width, 2);
    check('equal wrap flags at width ' + width, wrapped(b), wrapped(a));
    for (const t of [a, b]) {
      write(t, '\x1b[?7h');
      resize(t, 10, 2);
    }
    check('equal cursors after reflow via width ' + width, cursor(b), cursor(a));
    free(a);
    free(b);
  }
}

vt.ghostty_wasm_free(p, capacity);
console.log('\nFailed invariants:', failures.length);
if (failures.length) process.exitCode = 1;
