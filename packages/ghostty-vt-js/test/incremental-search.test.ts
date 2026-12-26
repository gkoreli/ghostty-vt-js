import { expect, test } from 'bun:test';
import { BrowserSearch } from '../src/browser-terminal/search.ts';
import { Ghostty } from '../src/engine/ghostty.ts';
import { instantiateEmulator } from '../src/terminal-screen-emulator/wasm-loader.ts';
import { TerminalSearch } from '../src/wasm/search.ts';
import { headlessTerminal } from './headless-terminal.ts';

async function fixture(cols = 80, rows = 24) {
  const { exports } = await instantiateEmulator();
  const calls = { feed: 0, tick: 0, run: 0, free: 0 };
  const g = Ghostty.fromInstance({ exports: {
    ...exports,
    ghostty_search_run(...args) { calls.run++; return exports.ghostty_search_run(...args); },
    ghostty_search_feed(...args) { calls.feed++; return exports.ghostty_search_feed(...args); },
    ghostty_search_tick(...args) { calls.tick++; return exports.ghostty_search_tick(...args); },
    ghostty_search_free(...args) { calls.free++; exports.ghostty_search_free(...args); },
  } });
  const vt = g.createTerminal({ cols, rows, maxScrollback: 12000 });
  const search = new TerminalSearch(g.exports, vt.handle);
  const bar = new BrowserSearch(search);
  return { vt, bar, search, calls, dispose() { bar.free(); vt.dispose(); } };
}

test('one native step can yield, a new query supersedes it and a settled display sleeps', async () => {
  const { vt, search, bar, calls, dispose } = await fixture();
  try {
    vt.write('one two\r\n'.repeat(10000));
    search.setNeedle('one');
    search.feed();
    expect(search.advance(-Infinity)).toBe(false);
    expect(calls.tick).toBe(1);
    const top = vt.getScrollbackLength();
    bar.start('absent');
    bar.start('two');
    let result;
    for (let n = 0; n < 1000 && bar.pending; n++) result = bar.frame(vt, top) ?? result;
    expect(result).toEqual({ total: 10000, index: null, complete: true });
    expect(calls.run).toBe(0);
    expect(bar.rows[0]?.[4]).toBe(1);
    expect(bar.rows[0]?.[0]).toBe(0);
    const before = { ...calls };
    expect(bar.frame(vt, top)).toBeUndefined();
    expect(calls).toEqual(before);
  } finally { dispose(); }
  expect(calls.free).toBe(1);
});

test('read every visible match beyond 1,000, scroll to earlier pages and leave the live viewport at the bottom', async () => {
  const { vt, bar, dispose } = await fixture();
  try {
    vt.write('a'.repeat(60).concat('\r\n').repeat(40) + 'other\r\n'.repeat(1200));
    bar.start('a');
    bar.frame(vt, vt.getScrollbackLength());
    expect(bar.rows).toHaveLength(0);
    bar.frame(vt, 0);
    expect(bar.rows.reduce((n, row) => n + (row?.filter(Boolean).length ?? 0), 0)).toBe(24 * 60);
    vt.beginFrame();
    expect(vt.getLine(0)?.[0]?.codepoint).toBe('o'.charCodeAt(0));
    vt.endFrame();
    bar.frame(vt, vt.getScrollbackLength());
    expect(bar.rows).toHaveLength(0);
  } finally { dispose(); }
});

test('a wrap split across native storage pages is highlighted even when the full search misses it', async () => {
  const { vt, bar, dispose } = await fixture(120, 32);
  try {
    vt.write('ordinary\r\n'.repeat(382) + 'x'.repeat(118) + 'error\r\n');
    const top = vt.getScrollbackLength();
    bar.start('error');
    let result = bar.frame(vt, top);
    expect(bar.rows[382 - top]?.slice(118)).toEqual(Uint8Array.of(1, 1));
    expect(bar.rows[383 - top]?.slice(0, 4)).toEqual(Uint8Array.of(1, 1, 1, 0));
    // Highlighting is immediate. The final count can take more than one frame.
    for (let i = 0; i < 100 && bar.pending; i++) result = bar.frame(vt, top) ?? result;
    expect(result).toEqual({ total: 1, index: null, complete: true });
    expect(bar.move('older').match?.start).toEqual({ x: 118, y: 382 });
  } finally { dispose(); }
});

test('a scrolled live search counts page overlaps once and navigates in physical order', async () => {
  const { vt, bar, dispose } = await fixture(120, 32);
  try {
    vt.write('log\r\n'.repeat(382) + 'log' + 'x'.repeat(118) + '\r\n'.repeat(31));
    bar.start('log');
    let result;
    for (let i = 0; i < 100 && bar.pending; i++) result = bar.frame(vt, 0) ?? result;
    expect(result).toEqual({ total: 383, index: null, complete: true });
    expect(bar.move('older').match?.start.y).toBe(382);
    expect(bar.move('older').match?.start.y).toBe(381);
    expect(bar.move('newer').match?.start.y).toBe(382);
  } finally { dispose(); }
});

test('refresh after edits, navigation, screen switches and reflow', async () => {
  const { vt, bar, dispose } = await fixture(12, 5);
  try {
    const refresh = () => { bar.invalidate(); return bar.frame(vt, vt.getScrollbackLength()); };
    vt.write('aAa bbb AaA');
    bar.start('aaa');
    expect(refresh()?.total).toBe(2);
    const row = bar.rows[0];
    vt.write('!');
    refresh();
    expect(bar.rows[0]).toBe(row);
    expect(bar.move('older').index).toBe(0);
    bar.frame(vt, 0);
    expect(bar.rows[0]?.filter(v => v === 2)).toHaveLength(3);
    vt.write('\x1b[?1049h\x1b[Haaa');
    expect(refresh()?.total).toBe(1);
    vt.write('\x1b[?1049l');
    expect(refresh()?.total).toBe(2);
    vt.resize(9, 5);
    refresh();
    expect(bar.rows[1 - vt.getScrollbackLength()]?.slice(0, 2)).toEqual(Uint8Array.of(1, 1));
    vt.write('\x1b[2J\x1b[3J');
    expect(refresh()?.total).toBe(0);
    expect(bar.rows).toHaveLength(0);
  } finally { dispose(); }
});

test('live navigation keeps the selection independent, synchronous navigation still selects', async () => {
  const t = await headlessTerminal();
  const hits: number[] = [];
  t.onSearchResults(e => hits.push(e.total));
  try {
    await new Promise<void>(done => t.write('one one two', done));
    t.search('one');
    expect(t.findNext()).toBe(true);
    expect(t.findPrevious()).toBe(true);
    expect(t.hasSelection()).toBe(false);
    expect(t.findNext('two')).toBe(true);
    t.clearSearch();
    expect(t.findNext()).toBe(false);
    t.search('one');
    t.reset();
    expect(t.findNext()).toBe(false);
    expect(hits).toEqual([2, 2, 1, 0, 0]);
  } finally { t.dispose(); }
});
