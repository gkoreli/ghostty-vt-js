// Compare the wheel to the actual individual presses a program would have received.
import { expect, test } from 'bun:test';
import { loadEngine, type MouseButtonName, type WheelInput } from '../src/headless/index.ts';
import { InputHandler } from '../src/browser-terminal/input-handler.ts';
import type { PtyData } from '../src/browser-terminal/index.ts';
import { headlessTerminal } from './headless-terminal.ts';

const engine = await loadEngine();
const at = { x: 162, y: 136, modifiers: ['ctrl', 'shift'] } as const;
const wheel = { type: 'wheel', ...at } as const;
const grid = { columns: 200, rows: 150, cellPixels: { width: 8, height: 16 } };

test('every batch matches the same single presses and leaves the same motion state', () => {
  const batch = engine.createTerminal(grid);
  const single = engine.createTerminal(grid);
  try {
    for (const tracking of [9, 1000, 1002, 1003]) {
      for (const format of ['', ';1005', ';1006', ';1015', ';1016']) {
        const modes = '\x1bc\x1b[?' + tracking + format + 'h';
        batch.write(modes);
        single.write(modes);
        for (const [rows, columns] of [[0, 0], [1, 0], [-3, 2], [0, -4], [2, -1], [19, 0]]) {
          const bytes: number[] = [];
          const press = (button: MouseButtonName, n: number) => {
            for (let i = 0; i < Math.abs(n); i++) {
              bytes.push(...single.encode({ type: 'mouse', action: 'press', button, ...at }));
            }
          };
          press(rows < 0 ? 'wheel-up' : 'wheel-down', rows);
          press(columns < 0 ? 'wheel-left' : 'wheel-right', columns);
          expect(batch.encode({ ...wheel, rows, columns })).toEqual(Uint8Array.from(bytes));
          if (tracking === 9) expect(bytes).toHaveLength(0);
          else if (rows || columns) expect(bytes.length).toBeGreaterThan(0);
          for (const x of [at.x, at.x + 1]) {
            const move = { type: 'mouse', action: 'move', x, y: at.y } as const;
            expect(batch.encode(move)).toEqual(single.encode(move));
          }
        }
      }
    }
  } finally { batch.dispose(); single.dispose(); }
});

test('agents can send one wheel event without inferring which program owns the scroll', () => {
  const t = engine.createTerminal();
  const scroll = (delta: Partial<WheelInput>) =>
    new TextDecoder().decode(t.encode({ type: 'wheel', x: 1, y: 2, ...delta }));
  try {
    t.write('line\r\n'.repeat(80));
    const before = t.screen().top;
    expect(scroll({ rows: -3 })).toBe('');
    expect(t.screen().top).toBe(before);
    t.write('\x1b[?1049h');
    expect(scroll({ rows: 3 })).toBe('\x1b[B'.repeat(3));
    t.write('\x1b[?1h');
    expect(scroll({ rows: -2 })).toBe('\x1bOA'.repeat(2));
    expect(scroll({ columns: 2 })).toBe('');
    t.write('\x1b[?1007l');
    expect(scroll({ rows: 2 })).toBe('');
    t.write('\x1b[?1000;1006h');
    expect(scroll({ rows: 2, columns: -1 })).toBe('\x1b[<65;2;3M'.repeat(2) + '\x1b[<66;2;3M');
    expect(scroll({ rows: -1, x: 3, modifiers: ['ctrl'] })).toBe('\x1b[<80;4;3M');
    expect(scroll({ rows: 1, x: t.columns })).toBe('');
    expect(scroll({ rows: 1, y: -1 })).toBe('');
    expect(() => scroll({ rows: 1, x: NaN })).toThrow(RangeError);
    expect(scroll({ rows: 0xffff })).toBe('\x1b[<65;2;3M'.repeat(0xffff));
    for (const bad of [NaN, Infinity, 1.5, 65536, -65536]) {
      expect(() => scroll({ rows: bad })).toThrow(RangeError);
      expect(() => scroll({ columns: bad })).toThrow(RangeError);
    }
    t.reset();
    expect(scroll({ rows: 2 })).toBe('');
  } finally { t.dispose(); }
});

test('one synchronous write per event, with the original position, modifiers, ordering and binary flag', async () => {
  const t = await headlessTerminal({ cols: 200, rows: 150 });
  const input = new InputHandler(t['ghostty']!, new EventTarget() as HTMLElement, {
    terminal: () => t.wasmTerm!,
    platform: () => ({ mac: false, macOptionIsMeta: false }),
    onData: (data, source, binary) => t['sendInput'](data, source, binary),
    mouse: {
      hasMouseTracking: () => true,
      getCellDimensions: () => ({ width: 1, height: 1 }),
      getScreenSize: () => ({ width: 200, height: 150 }),
      gridPoint: (x, y) => ({ x, y }),
    },
  });
  const point = { clientX: 162, clientY: 136, altKey: false, shiftKey: false, metaKey: false, ctrlKey: false };
  const events: PtyData[] = [];
  const write = (s: string) => new Promise<void>(done => t.write(s, done));
  t.onPtyData(e => events.push(e));
  try {
    await write('\x1b[?1000h');
    input.reportWheel(point, 3, 0);
    expect(events).toEqual([{ source: 'mouse', data: '\x1b[Ma\xc3\xa9'.repeat(3), binary: true }]);
    await write('\x1b[?1005h');
    input.reportWheel({ ...point, clientX: 1, clientY: 2 }, -2, 0);
    expect(events[1]).toEqual({ source: 'mouse', data: '\x1b[M`"#'.repeat(2) });
    await write('\x1b[?1005l\x1b[?1006h');
    input.reportWheel(point, 2, -1);
    t.input('x', true);
    input.reportWheel({ ...point, ctrlKey: true, clientX: 3 }, -1, 0);
    expect(events.slice(2)).toEqual([
      { source: 'mouse', data: '\x1b[<65;163;137M'.repeat(2) + '\x1b[<66;163;137M' },
      { source: 'keyboard', data: 'x' },
      { source: 'mouse', data: '\x1b[<80;4;137M' },
    ]);
    input.reportWheel(point, 0, 0);
    input.reportWheel({ ...point, clientX: 201 }, 4, 0);
    await write('\x1b[?1000l');
    input.reportWheel(point, 4, 0);
    expect(events).toHaveLength(5);
    await write('\x1b[?1000;1005h');
    input.reportWheel(point, 2, 1);
    await write('\x1b[?1006h\x1b[?1006l');
    input.reportWheel(point, 2, 1);
    const data = '\x1b[Ma\xc3\xa9'.repeat(2) + '\x1b[Mc\xc3\xa9';
    expect(events[5]).toEqual({ source: 'mouse', data });
    expect(events[6]).toEqual({ source: 'mouse', data, binary: true });
  } finally { input.dispose(); t.dispose(); }
});

test('one native encode per moving axis and a fresh encode on the next event', async () => {
  const { instantiateEmulator } = await import('../src/terminal-screen-emulator/wasm-loader.ts');
  const { Ghostty } = await import('../src/engine/ghostty.ts');
  const { exports } = await instantiateEmulator();
  let calls = 0;
  const ghostty = Ghostty.fromInstance({ exports: {
    ...exports,
    ghostty_mouse_encoder_encode(...args) {
      calls++;
      return exports.ghostty_mouse_encoder_encode(...args);
    },
  } });
  const t = ghostty.createTerminal();
  const mouse = ghostty.createMouseEncoder();
  try {
    t.write('\x1b[?1000;1006h');
    mouse.syncFromTerminal(t.handle);
    mouse.setSize({ cellWidth: 8, cellHeight: 16, screenWidth: 640, screenHeight: 384 });
    const point = { x: 16, y: 32, mods: 0 };
    mouse.encodeWheel(point, 0, 0);
    expect(calls).toBe(0);
    mouse.encodeWheel(point, 48, 0);
    expect(calls).toBe(1);
    mouse.encodeWheel(point, 48, 0);
    expect(calls).toBe(2);
    mouse.encodeWheel(point, -3, 4);
    expect(calls).toBe(4);
  } finally { mouse.dispose(); t.dispose(); }
});
