import { expect, test } from 'bun:test';
import { Terminal, type ITerminalOptions } from '../src/browser-terminal/index.ts';
import { headlessTerminal } from './headless-terminal.ts';
import { OffscreenFrames } from '../src/browser-terminal/gpu/offscreen-frames.ts';

// Use the shipped parser, effects, write queue and frame snapshot. Drive the display clock by hand.
async function scene(run: (t: Terminal, tick: (ms: number) => void, requests: () => number) => Promise<void>, options: ITerminalOptions = {}) {
  const t = await headlessTerminal(options);
  const originalRequest = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  globalThis.requestAnimationFrame = callback => { frames.set(id, callback); return id++; };
  globalThis.cancelAnimationFrame = handle => { frames.delete(handle); };
  Object.assign(t, { requestRender: Terminal.prototype['requestRender'] });
  const renderer = t.renderer!;
  renderer.setLigatures = () => {};
  const draw = renderer.render.bind(renderer);
  renderer.render = (...args) => { draw(...args); return { start: 0, end: t.rows - 1 }; };
  const tick = (ms: number) => {
    const batch = [...frames.values()];
    frames.clear();
    for (const callback of batch) callback(ms);
  };
  try {
    await run(t, tick, () => id);
  } finally {
    t.dispose();
    globalThis.requestAnimationFrame = originalRequest;
    globalThis.cancelAnimationFrame = originalCancel;
    expect(frames.size).toBe(0);
  }
}

function write(t: Terminal, data: string | Uint8Array) {
  return new Promise<void>(done => t.write(data, done));
}

function transfer(t: Terminal) {
  const timeline: { currentTime: number | null } = { currentTime: 0 };
  const outputFrames = new OffscreenFrames({ timeline } as unknown as Document);
  Object.assign(t.renderer!, { outputFrames });
  return timeline;
}

test('a transferred surface can revise once at one document time and then joins the window', () => {
  const timeline = { currentTime: 0 };
  const frames = new OffscreenFrames({ timeline } as unknown as Document);
  for (const t of [0, 0.5, 16.67, 500]) {
    timeline.currentTime = t;
    // Availability checks at enqueue never spend the reservation.
    expect(frames.available()).toBe(true);
    expect(frames.available()).toBe(true);
    frames.submitted();
    expect(frames.available()).toBe(true);
    frames.submitted();
    expect(frames.available()).toBe(false);
    // An independent repaint cannot silently start a new interval.
    frames.submitted();
    expect(frames.available()).toBe(false);
  }
  for (const invalid of [NaN, Infinity, -Infinity]) {
    timeline.currentTime = invalid;
    expect(frames.available()).toBe(false);
  }
  expect(new OffscreenFrames({} as Document).available()).toBe(false);
});

test('an offscreen drain preserves FIFO callbacks, answers and a single complete screen', () =>
  scene(async (t, tick, requests) => {
    const timeline = transfer(t);
    const trace: string[] = [];
    t.onWriteParsed(() => trace.push('parsed'));
    t.onRender(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    t.onData(data => {
      trace.push(data);
      t.write('c', () => trace.push('third'));
    });
    t.write('a\x1b[6n', () => trace.push('first'));
    const done = new Promise<void>(resolve => t.write('b', () => { trace.push('second'); resolve(); }));
    expect(trace).toEqual([]);
    expect(requests()).toBe(0);
    await done;
    expect(trace).toEqual(['\x1b[1;2R', 'first', 'second', 'third', 'parsed', 'abc']);
    // One more drain can replace the image before the compositor samples it.
    await write(t, 'd');
    expect(trace.slice(-2)).toEqual(['parsed', 'abcd']);
    expect(requests()).toBe(0);
    // A third drain must reserve the usual callback before a host overlay.
    const later = write(t, 'e');
    expect(requests()).toBe(1);
    requestAnimationFrame(() => trace.push('overlay ' + t.buffer.active.getLine(0)!.translateToString(true)));
    const reserved = requests();
    expect(reserved).toBe(2); // One for the terminal and one for the overlay.
    await later;
    await write(t, 'f');
    expect(requests()).toBe(reserved);
    expect(trace.at(-1)).toBe('abcd');
    tick(timeline.currentTime = 16);
    expect(trace.slice(-3)).toEqual(['parsed', 'abcdef', 'overlay abcdef']);
    timeline.currentTime = 32;
    await write(t, 'g');
    expect(trace.slice(-2)).toEqual(['parsed', 'abcdefg']);
    expect(requests()).toBe(reserved);
    for (let i = 3; i <= 63; i++) tick(timeline.currentTime = i * 16);
    expect(requests()).toBe(reserved);
  }));

test('a missing document time falls back to the window and a reservation never parses', () =>
  scene(async (t, tick, requests) => {
    transfer(t).currentTime = null;
    const trace: string[] = [];
    t.onRender(() => trace.push('frame'));
    t.onWriteParsed(() => trace.push('parsed'));
    const parsed = write(t, 'waiting');
    tick(0);
    expect(trace).toEqual([]);
    await parsed;
    expect(trace).toEqual([]);
    expect(requests()).toBe(2);
    tick(16);
    expect(trace).toEqual(['parsed', 'frame']);
  }));

test('a later visual invalidation cannot push a completed offscreen write behind a host overlay', () =>
  scene(async (t, tick, requests) => {
    transfer(t);
    const trace: string[] = [];
    t.onRender(() => trace.push('paint'));
    const pending = write(t, 'ready');
    requestAnimationFrame(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    // A blink or invalidation arrives after the host reserved its overlay but before the writer drains.
    t['requestRender']();
    await pending;
    tick(16);
    expect(trace).toEqual(['paint', 'ready']);
    expect(requests()).toBe(2);
  }));

test('opening search after a write preserves the completed offscreen output ahead of a host overlay', () =>
  scene(async (t, tick) => {
    transfer(t);
    const trace: string[] = [];
    const pending = write(t, 'needle');
    requestAnimationFrame(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    t.search('needle');
    await pending;
    tick(16);
    expect(trace).toEqual(['needle']);
  }));

test('a search started by the completion callback shares the reserved output, then uses window frames', () =>
  scene(async (t, tick) => {
    const time = transfer(t);
    const trace: string[] = [];
    const completed = new Promise<void>(done => t.write('match', () => {
      trace.push('parsed');
      t.search('match');
      done();
    }));
    requestAnimationFrame(() => trace.push('overlay ' + t.buffer.active.getLine(0)!.translateToString(true)));
    t.onRender(() => trace.push('paint'));
    await completed;
    tick(time.currentTime = 16);
    expect(trace.slice(0, 3)).toEqual(['parsed', 'paint', 'overlay match']);
    time.currentTime = 32;
    const n = trace.length;
    await write(t, ' next');
    expect(trace).toHaveLength(n);
    tick(time.currentTime = 48);
    expect(trace).toHaveLength(n + 1);
  }));

test('a single output reservation covers every drain that finishes before an overlay', () =>
  scene(async (t, tick) => {
    const time = transfer(t);
    const trace: string[] = [];
    let clock = 0;
    Object.assign(t['writeBuffer'], { now: () => clock });
    t.write('one', () => { clock = 40; }); // Exhaust this drain's budget.
    const done = write(t, ' two');
    requestAnimationFrame(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    time.currentTime = null;
    await done;
    tick(16);
    expect(trace).toEqual(['one two']);
  }));

test('changing the renderer between enqueue and parse keeps the overlay reservation with the terminal', () =>
  scene(async (t, tick) => {
    transfer(t);
    const trace: string[] = [];
    const pending = write(t, 'reattached');
    requestAnimationFrame(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    // As in replaceRenderer after an auto fallback. Keep the queue, retire the
    // transferred surface, mount a renderer with no separate output clock.
    const { render } = t.renderer!;
    t['retireRenderer']();
    Object.assign(t, { renderer: { render, dispose() {} } });
    t['paint'](true);
    await pending;
    tick(16);
    expect(trace).toEqual(['reattached']);
  }));

test('a queued control operation cannot leave an earlier drain reserved for the next burst', () =>
  scene(async (t, tick) => {
    const timeline = transfer(t);
    let clock = 0;
    Object.assign(t['writeBuffer'], { now: () => clock });
    const trace: string[] = [];
    t.onRender(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    t.write('a', () => { clock = 40; });
    await new Promise<void>(done => t.endProgram(done));
    expect(trace).toEqual(['a']);
    // A leftover reservation would bypass the missing clock.
    timeline.currentTime = null;
    await write(t, 'b');
    expect(trace).toEqual(['a']);
    tick(16);
    expect(trace).toEqual(['a', 'ab']);
  }));

test('an offscreen synchronized update exposes only the completed prefix until release', () =>
  scene(async (t, tick, requests) => {
    const timeline = transfer(t);
    const trace: string[] = [];
    t.onRender(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    await write(t, 'ready\x1b[?2026hworking');
    expect(trace).toEqual(['ready']);
    expect(requests()).toBe(1);
    tick(timeline.currentTime = performance.now());
    expect(requests()).toBe(2);
    expect(trace).toEqual(['ready']);
    await write(t, '\x1b[?2026l');
    tick(timeline.currentTime = performance.now() + 16);
    expect(trace).toEqual(['ready', 'readyworking']);
    expect(requests()).toBe(2);
  }));

test('disposal in a completion callback retires the pending offscreen frame', () =>
  scene(async (t, _tick, requests) => {
    transfer(t);
    const trace: string[] = [];
    t.onRender(() => trace.push('paint'));
    t.onWriteParsed(() => trace.push('parsed'));
    await new Promise<void>(done => t.write('last', () => { t.dispose(); done(); }));
    await Promise.resolve();
    expect(trace).toEqual([]);
    expect(requests()).toBe(0);
  }));

test('an idle screen sleeps, bursts coalesce, replies and parse callbacks do not wait for paint', () =>
  scene(async (t, tick, requests) => {
    const trace: string[] = [];
    t.onPtyData(({ data, source }) => trace.push(source + data));
    t.onWriteParsed(() => trace.push('parsed'));
    t.onRender(({ start, end }) => trace.push(start + '-' + end + ' ' + t.buffer.active.getLine(0)?.translateToString(true)));
    t.write('a', () => trace.push('a'));
    t.write('b', () => trace.push('b'));
    await write(t, 'c\x1b[6n');
    expect(trace).toEqual(['a', 'b', 'reply\x1b[1;4R']);
    expect(requests()).toBe(1);
    for (let frame = 0; frame < 60; frame++) tick(frame * 16);
    expect(requests()).toBe(1);
    expect(trace.slice(3)).toEqual(['parsed', '0-23 abc']);
    await write(t, 'd');
    tick(1000);
    expect(trace.slice(5)).toEqual(['parsed', '0-23 abcd']);
    expect(requests()).toBe(2);
  }));

test('a host overlay scheduled after write sees the new screen if parsing finishes before that frame', () =>
  scene(async (t, tick) => {
    const seen: string[] = [];
    const parsed = write(t, 'ready');
    requestAnimationFrame(() => seen.push(t.buffer.active.getLine(0)!.translateToString(true)));
    expect(seen).toEqual([]);
    await parsed;
    tick(0);
    expect(seen).toEqual(['ready']);
  }));

test('a reserved frame never drains output, announces a parse or paints an unchanged screen', () =>
  scene(async (t, tick, requests) => {
    const seen: string[] = [];
    t.onWriteParsed(() => seen.push('parsed'));
    t.onRender(() => seen.push('paint'));
    const parsed = write(t, 'later\x1b[6n');
    t.onData(() => seen.push('reply'));
    expect(requests()).toBe(1);
    tick(0);
    expect(seen).toEqual([]);
    expect(requests()).toBe(1);
    await parsed;
    expect(seen).toEqual(['reply']);
    expect(requests()).toBe(2);
    tick(16);
    tick(32);
    expect(seen).toEqual(['reply','parsed','paint']);
    expect(requests()).toBe(2);
  }));

test('mode 2026 holds the snapshot, releases on write and gives each hold a fresh 150 ms deadline', () =>
  scene(async (t, tick, requests) => {
    const trace: string[] = [];
    t.onWriteParsed(() => trace.push('parsed'));
    t.onRender(() => trace.push(t.buffer.active.getLine(0)!.translateToString(true)));
    const hold = '\x1b[?2026h', release = '\x1b[?2026l';
    await write(t, hold + 'a');
    tick(0);
    tick(149);
    expect(trace).toEqual(['parsed']);
    expect(t.buffer.active.getLine(0)?.translateToString(true)).toBe('');
    await write(t, release + hold + 'b');
    tick(150);
    tick(299);
    expect(trace).toEqual(['parsed', 'parsed', 'a']);
    tick(300);
    expect(trace.at(-1)).toBe('ab');
    const before = requests();
    tick(330);
    expect(requests()).toBe(before);
    await write(t, release + hold + 'c');
    tick(350);
    expect(trace.at(-1)).toBe('ab');
    await write(t, 'd' + release);
    tick(366);
    expect(trace.at(-1)).toBe('abcd');
  }));

test('a prefix before the first hold is visible without revealing the rest of the same write', () =>
  scene(async (t, tick) => {
    const shown: string[] = [];
    t.onRender(() => shown.push(t.buffer.active.getLine(0)!.translateToString(true)));
    await write(t, 'ready\x1b[?2026hworking');
    tick(0);
    tick(10);
    expect(shown).toEqual(['ready']);
    await write(t, '\x1b[?2026l');
    tick(20);
    expect(shown).toEqual(['ready', 'readyworking']);
  }));

test('a first hold preserves an earlier cursor change even when all rows are clean', () =>
  scene(async (t, tick) => {
    const shown: number[] = [];
    t.onRender(() => shown.push(t.wasmTerm!.getCursor().x));
    await write(t, '\x1b[4G\x1b[?2026h\x1b[7G');
    tick(0);
    tick(40);
    expect(shown).toEqual([3]);
    await write(t, '\x1b[?2026l');
    tick(50);
    expect(shown).toEqual([3, 6]);
  }));

test('a split column switch restores the host width before the queued callback, reply and paint', () =>
  scene(async (t, tick) => {
    const trace: string[] = [];
    t.onData(data => trace.push(data));
    t.write('\x1b[?40h\x1b[?3');
    t.write('h', () => trace.push('parsed'));
    await write(t, '\x1b[120G\x1b[6n');
    expect(trace).toEqual(['parsed', '\x1b[1;80R']);
    tick(0);
    expect(t.wasmTerm!.renderState.cols).toBe(t.cols);
    expect(t.buffer.active.getLine(0)?.length).toBe(t.cols);
  }));

test('a hold opened after a program changes the width protects the unfinished screen', () =>
  scene(async (t, tick) => {
    const drawn: string[] = [];
    t.onRender(() => drawn.push(t.buffer.active.getLine(0)!.translateToString(true)));
    await write(t, '\x1b[?40h\x1b[?3h\x1b[?2026hpartial');
    tick(0);
    expect(drawn).toEqual([]);
    await write(t, ' done\x1b[?2026l');
    tick(10);
    expect(drawn).toEqual(['partial done']);
    expect(t.wasmTerm!.renderState.cols).toBe(t.cols);
  }));

test('a host width correction keeps the new hold until a second silent reset starts another frame', () =>
  scene(async (t, tick) => {
    const drawn: string[] = [];
    t.onRender(() => drawn.push(t.buffer.active.getLine(0)!.translateToString(true)));
    await write(t, '\x1b[?40h\x1b[?3h\x1b[?2026hworking');
    tick(0);
    await write(t, '\x1b[?3ldone\x1b[?2026hpartial');
    tick(10);
    expect(drawn).toEqual(['done']);
    await write(t, '\x1b[?2026l');
    tick(20);
    expect(drawn).toEqual(['done', 'donepartial']);
  }));

test('a silent synchronized-output reset cannot present a stale or wrong-width hold', () =>
  scene(async (t, tick) => {
    const hold = '\x1b[?2026h', release = '\x1b[?2026l';
    const enable = '\x1b[?40h', wide = '\x1b[?3h', normal = '\x1b[?3l';
    for (const prefix of [enable, enable + wide]) {
      // DECCOLM resets mode 2026 without a release callback, even at the current width.
      await write(t, prefix + hold + 'stale' + release + hold + normal + 'fresh');
      tick(10);
      expect(t.wasmTerm!.renderState.cols).toBe(t.cols);
      expect(t.buffer.active.getLine(0)?.translateToString(true)).toBe('fresh');
    }
    await write(t, hold + 'old' + release + hold + normal + 'done' + hold + 'partial');
    tick(20);
    expect(t.buffer.active.getLine(0)?.translateToString(true)).toBe('done');
    await write(t, release);
    tick(30);
    expect(t.buffer.active.getLine(0)?.translateToString(true)).toBe('donepartial');
  }));

test('painting one captured update leaves the next hold active across a silent column reset', () =>
  scene(async (t, tick) => {
    const hold = '\x1b[?2026h', release = '\x1b[?2026l';
    const shown = () => t.buffer.active.getLine(0)?.translateToString(true);
    await write(t, '\x1b[?40h' + hold + 'old' + release + hold + 'working');
    tick(0);
    expect(shown()).toBe('old');
    await write(t, '\x1b[?3ldone' + hold + 'partial');
    tick(10);
    expect(shown()).toBe('done');
    await write(t, release);
    tick(20);
    expect(shown()).toBe('donepartial');
  }));

test('continuous synchronized redraws present each completed update and keep the next one hidden', () =>
  scene(async (t, tick) => {
    const hold = '\x1b[?2026h', release = '\x1b[?2026l';
    const drawn: string[] = [], replies: string[] = [];
    t.onRender(() => drawn.push(t.buffer.active.getLine(0)!.translateToString(true)));
    t.onData(data => replies.push(data));
    await write(t, hold + 'pending');
    tick(0);
    const expected: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const label = 'frame' + String(i).padStart(2, '0');
      const chunk = '\r' + label + release + hold + '\rpending\x1b[6n';
      await write(t, i % 2 ? chunk : new TextEncoder().encode(chunk));
      expect(replies.at(-1)).toBe('\x1b[1;8R');
      expect(replies.length).toBe(i);
      expect(drawn).toEqual(expected);
      tick(16 * i);
      expected.push(label);
      expect(drawn).toEqual(expected);
    }
    await write(t, release);
    tick(336);
    expect(drawn).toEqual([...expected, 'pending']);
  }));

test('history never splices a captured viewport into a newer buffer and continuous holds cannot freeze scrolling', () =>
  scene(async (t, tick) => {
    t['scrollbar'].show = () => {};
    const hold = '\x1b[?2026h', release = '\x1b[?2026l';
    const drawn: string[] = [];
    t.onRender(() => {
      const buffer = t.buffer.active;
      drawn.push([0, 1, 2].map(y => buffer.getLine(buffer.viewportY + y)!.translateToString(true)).join(','));
    });
    await write(t, 'a\r\nb\r\nc\r\nd');
    t.scrollToTop();
    tick(0);
    expect(drawn).toEqual(['a,b,c']);
    await write(t, hold + release + hold + '\r\ne');
    tick(10);
    // The visible part of the captured live screen begins with b. Live history now ends in b as well.
    expect(drawn).toEqual(['a,b,c']);
    await write(t, release);
    tick(20);
    expect(drawn).toEqual(['a,b,c', 'a,b,c']);
    t.scrollLines(1);
    await write(t, hold + release + hold + '\r\nf');
    tick(30);
    await write(t, release + hold);
    tick(179);
    expect(drawn).toHaveLength(2);
    tick(180);
    expect(drawn.at(-1)).toBe('b,c,d');
    expect(t.wasmTerm!.renderState.hasHeldFrame).toBe(false);
    await write(t, release);
    tick(196);
    expect(drawn.at(-1)).toBe('b,c,d');
  }, { cols: 10, rows: 3, scrollback: 100 }));

test('split mode sequences and bursts keep only the latest complete screen, including earlier dirty rows', () =>
  scene(async (t, tick) => {
    const drawn: string[][] = [];
    t.onRender(() => drawn.push([0, 1].map(y => t.buffer.active.getLine(y)!.translateToString(true))));
    await write(t, '\x1b[?2026hfirst\x1b[?20');
    tick(0);
    await write(t, '26l\x1b[?25;2026h\r\nsecond\x1b[?2026l');
    await write(t, '\x1b[?2026h\x1b[2J');
    tick(16);
    tick(32);
    expect(drawn).toEqual([['first', 'second']]);
    await write(t, '\x1b[?2026l');
    tick(48);
    expect(drawn.at(-1)).toEqual(['', '']);
  }));

test('a later release, resize, reset or suspended display supersedes an unpainted capture', () =>
  scene(async (t, tick) => {
    const hold = '\x1b[?2026h', release = '\x1b[?2026l';
    const capture = () => write(t, hold + '\rold' + release + hold + '\rnew');
    const line = () => t.buffer.active.getLine(0)!.translateToString(true);
    await capture();
    await write(t, release);
    tick(0);
    expect(line()).toBe('new');
    await capture();
    t.applyGeometry({ cols: 81, rows: 24 });
    tick(16);
    expect(line()).toBe('new');
    await capture();
    t.reset();
    tick(32);
    expect(line()).toBe('');
    await capture();
    const renderer = t.renderer;
    t.renderer = undefined;
    t.wasmTerm!.releaseCachedRows();
    tick(48);
    await write(t, release + '\rlatest');
    t.renderer = renderer;
    t['requestRender']();
    tick(64);
    expect(line()).toBe('latest');
  }));

test('render invalidations during paint survive, skipped paints emit no damage, disposal cancels request zero', async () => {
  await scene(async (t, tick, requests) => {
    let draws = 0;
    t.onRender(() => {
      draws++;
      if (draws === 1) t.options.ligatures = false;
    });
    await write(t, 'one');
    tick(1);
    expect(requests()).toBe(2);
    tick(2);
    expect(draws).toBe(2);
    t.renderer!.render = () => {};
    await write(t, 'two');
    tick(3);
    expect(draws).toBe(2);
    expect(requests()).toBe(3);
  });
  await scene(async (t, tick) => {
    t.onRender(() => { throw Error('paint after disposal'); });
    await write(t, 'pending');
    t.dispose();
    tick(1);
  });
});

test('a reset wakes an idle pane and an onWriteParsed listener can unmount it safely', () =>
  scene(async (t, tick, requests) => {
    await write(t, 'hello');
    tick(1);
    t.reset();
    tick(2);
    expect(t.buffer.active.getLine(0)?.translateToString(true)).toBe('');
    expect(requests()).toBe(2);
    t.onWriteParsed(() => t.dispose());
    await write(t, 'close');
    tick(3);
    expect(requests()).toBe(3);
  }));

test('a hidden drain publishes parsed output without a frame and stays responsive through geometry and reset', () =>
  scene(async (t, tick, requests) => {
    const events: string[] = [];
    const renderer = t.renderer;
    t.onPtyData(({ source, data }) => events.push(source + data));
    t.onWriteParsed(() => events.push('parsed'));
    t.onRender(() => events.push('paint'));
    t.renderer = undefined;
    t.write('first', () => events.push('first'));
    t.write('second', () => events.push('second'));
    await write(t, '\x1b[6n');
    expect(events).toEqual(['first', 'second', 'reply\x1b[1;12R', 'parsed']);
    t.applyGeometry({ cols: 90, rows: 30 });
    t.reset();
    await write(t, 'latest\x1b[6n');
    expect([t.cols, t.rows]).toEqual([90, 30]);
    expect(events.slice(4)).toEqual(['reply\x1b[1;7R', 'parsed']);
    expect(requests()).toBe(0);
    t.renderer = renderer;
    t['requestRender']();
    tick(100);
    expect(events.slice(6)).toEqual(['paint']);
    expect(t.buffer.active.getLine(0)?.translateToString(true)).toBe('latest');
  }));

test('disposal in the last hidden write callback cancels an outstanding notification', () =>
  scene(async (t, _, requests) => {
    t.renderer = undefined;
    let parsed = 0;
    t.onWriteParsed(() => parsed++);
    await new Promise<void>(resolve => t.write('bye', () => { t.dispose(); resolve(); }));
    expect(parsed).toBe(0);
    expect(requests()).toBe(0);
  }));
