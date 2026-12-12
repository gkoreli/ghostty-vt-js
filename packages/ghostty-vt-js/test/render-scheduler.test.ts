import { expect, test } from 'bun:test';
import { Terminal } from '../src/browser-terminal/terminal.ts';
import { headlessTerminal } from './headless-terminal.ts';

// Use the shipped parser, effects, write queue and frame snapshot. Drive the display clock by hand.
async function scene(run: (t: Terminal, tick: (ms: number) => void, requests: () => number) => Promise<void>) {
  const t = await headlessTerminal();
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

function write(t: Terminal, data: string) {
  return new Promise<void>(done => t.write(data, done));
}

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
    expect(trace).toEqual(['parsed', 'parsed']);
    tick(300);
    expect(trace.at(-1)).toBe('ab');
    const before = requests();
    tick(330);
    expect(requests()).toBe(before);
    await write(t, release + hold + 'c');
    tick(350);
    expect(trace.at(-1)).toBe('parsed');
    await write(t, 'd' + release);
    tick(366);
    expect(trace.at(-1)).toBe('abcd');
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
