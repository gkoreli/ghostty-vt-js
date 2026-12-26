import { test } from 'bun:test';
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter, Terminal as Native, init, setGhosttyWasmUrl, type ITerminalOptions } from '../src/browser-terminal/index.ts';
import { FitAddon, Terminal } from '../src/xterm/index.ts';
import { Adapter } from '../src/xterm/adapter.ts';
import { headlessTerminal, installSelection } from './headless-terminal.ts';

const host = {} as HTMLElement;
const { Terminal: Reference } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless');
const fixture = async (options?: ITerminalOptions) => {
  const native = await headlessTerminal(options);
  // The helper already opened a real WASM terminal, with a renderer that can refresh without a DOM.
  native.open = (element) => assert.equal(element, host);
  return native;
};

test('the root uses the native browser module and /xterm has its own entry and constructor', () => {
  const { exports } = JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8'));
  assert.deepEqual(exports['.'], exports['./browser-terminal']);
  assert.notEqual(exports['.'].import, exports['./xterm'].import);
  assert.notEqual(Native, Terminal);
  const t = new Terminal();
  assert.deepEqual([t.cols, t.rows], [80, 24]);
  assert.throws(() => t.buffer, /ready/);
  assert.throws(() => new Terminal({ ...{ screenReaderMode: true }, rows: 10 }), /screenReaderMode/);
  assert.throws(() => new Terminal({ rows: Infinity }), RangeError);
  assert.throws(() => new Terminal({ scrollback: -1 }), RangeError);
  t.dispose();
});

test('removing an onData observer preserves both cursor reports for the transport', async () => {
  const reference = new Reference();
  const term = new Adapter({}, fixture);
  async function trace(t: InstanceType<typeof Reference> | Adapter) {
    const sent: string[] = [];
    const once = t.onData(() => once.dispose());
    t.onData(data => sent.push(data));
    await new Promise<void>(done => t.write('a\x1b[6nb\x1b[6n', done));
    return sent;
  }
  try {
    await term.open(host);
    const expected = await trace(reference);
    assert.deepEqual(expected, ['\x1b[1;2R', '\x1b[1;3R']);
    assert.deepEqual(await trace(term), expected);
  } finally { reference.dispose(); term.dispose(); }
});

test('shared browser initialization can recover from a failed load', async () => {
  setGhosttyWasmUrl('data:application/wasm,');
  const first = init();
  assert.equal(first, init());
  await assert.rejects(first, /empty/);
  const bytes = readFileSync(join(import.meta.dir, '../wasm/ghostty-vt.wasm'));
  setGhosttyWasmUrl('data:application/wasm;base64,' + bytes.toString('base64'));
  try {
    await init();
    const t = new Native();
    t.dispose();
  } finally {
    setGhosttyWasmUrl(null);
  }
});

test('pre-open strings, owned UTF-8 bytes, effects and parsed callbacks match a small xterm trace', async () => {
  const reference = new Reference({ allowProposedApi: true });
  const native = await fixture();
  const term = new Adapter({}, async options => {
    assert.equal(options.scrollback, 1000);
    return native;
  });
  async function trace(t: InstanceType<typeof Reference> | Adapter) {
    const events: string[] = [];
    const once = t.onData(() => events.push('removed'));
    once.dispose();
    t.onData(data => events.push(data));
    const parsed = Promise.withResolvers<void>();
    t.write('ab', () => events.push('ab'));
    const bytes = new Uint8Array([0x63]);
    t.writeln(bytes, () => events.push('abc'));
    if (t === term) bytes.fill(0);
    t.write('xy\x1b[6n', () => { events.push('read'); parsed.resolve(); });
    if (t === term) {
      assert.equal(term.open(host), term.ready);
      assert.throws(() => term.open(host), /Cannot open/);
      await term.ready;
      assert.deepEqual(events, []);
    }
    await parsed.promise;
    if (t === term) native.renderer!.render(native.wasmTerm!, true, 0, native);
    const b = t.buffer.active;
    return { events, lines: [0,1].map(y => b.getLine(y)?.translateToString(true)) };
  }
  try {
    const expected = await trace(reference);
    assert.deepEqual(expected, { events: ['ab', 'abc', '\x1b[2;3R', 'read'], lines: ['abc', 'xy'] });
    assert.deepEqual(await trace(term), expected);
  } finally {
    term.dispose();
    reference.dispose();
  }
});

test('convertEol and callback order agree with xterm for strings and UTF-8 bytes', async () => {
  for (const convertEol of [false, true]) {
    const actual = new Adapter({ convertEol }, fixture);
    const reference = new Reference({ convertEol });
    async function trace(t: InstanceType<typeof Reference> | Adapter) {
      const events: string[] = [];
      t.onData(value => events.push(value));
      t.write('ab\nc\x1b[6n', () => events.push('text'));
      if (t === actual) await actual.open(host);
      await new Promise<void>(done => t.write(new TextEncoder().encode('dé\nf\x1b[6n'), done));
      return events;
    }
    try {
      const expected = await trace(reference);
      assert.deepEqual(expected, [
        convertEol ? '\x1b[2;2R' : '\x1b[2;4R', 'text',
        convertEol ? '\x1b[3;2R' : '\x1b[3;7R',
      ]);
      assert.deepEqual(await trace(actual), expected);
    } finally { actual.dispose(); reference.dispose(); }
  }
});

test('the adapter forwards native frame events after open and stops forwarding on disposal', async () => {
  const native = await fixture();
  const parsed = new EventEmitter<void>();
  const render = new EventEmitter<{ start: number; end: number }>();
  Object.assign(native, { onWriteParsed: parsed.event, onRender: render.event });
  native.open = () => render.fire({ start: 0, end: 23 });
  const t = new Adapter({}, async () => native);
  const events: string[] = [];
  t.onWriteParsed(() => events.push('parsed'));
  t.onRender(({ start, end }) => events.push(start + '-' + end));
  await t.open(host);
  parsed.fire();
  render.fire({ start: 3, end: 6 });
  t.dispose();
  parsed.fire();
  render.fire({ start: 0, end: 1 });
  assert.deepEqual(events, ['parsed', '3-6']);
});

test('scrolling and outbound input match xterm, including overlapping pages and disabled stdin', async () => {
  for (const disableStdin of [false, true]) {
    const options = { rows: 4, disableStdin };
    const reference = new Reference({ ...options, allowProposedApi: true });
    const actual = new Adapter(options, async given => {
      const native = await fixture(given);
      native['scrollbar'].dispose(); // No overlay animation in a headless test.
      return native;
    });
    async function trace(t: InstanceType<typeof Reference> | Adapter) {
      const output: string[] = [];
      t.onData(value => output.push(value));
      t.input('early');
      if (t === actual) await actual.open(host);
      await new Promise<void>(done => t.write('x\r\n'.repeat(12) + '\x1b[6n', done));
      const positions: number[] = [];
      const record = () => positions.push(t.buffer.active.viewportY);
      record();
      t.scrollToTop(); record();
      t.scrollPages(1); record();
      t.scrollLines(-2); record();
      t.scrollToLine(7); record();
      t.scrollToBottom(); record();
      t.scrollPages(-1); record();
      t.input('report', false); record();
      t.input('key'); record();
      assert.throws(() => t.scrollLines(0.5), /integers/);
      return { positions, output };
    }
    try {
      const expected = await trace(reference);
      assert.deepEqual(expected, {
        positions: [9, 0, 3, 1, 7, 9, 6, 6, disableStdin ? 6 : 9],
        output: disableStdin ? [] : ['early', '\x1b[4;1R', 'report', 'key'],
      });
      assert.deepEqual(await trace(actual), expected);
    } finally { actual.dispose(); reference.dispose(); }
  }
});

test('queued selection uses the engine, with an exclusive right edge and full buffer select-all', async () => {
  const native = await fixture({ cols: 8, rows: 3 });
  installSelection(native);
  const t = new Adapter({ cols: 8, rows: 3 }, async () => native);
  try {
    let changes = 0;
    t.onSelectionChange(() => changes++);
    t.select(0, 0, 1);
    t.clearSelection();
    await t.open(host);
    assert.equal(changes, 2);
    assert.equal(t.getSelectionPosition(), undefined);
    await new Promise<void>(done => t.write('abcdefghij\r\nend', done));
    t.select(6, 0, 4);
    assert.equal(t.getSelection(), 'ghij');
    assert.deepEqual(t.getSelectionPosition(), { start: { x: 6, y: 0 }, end: { x: 2, y: 1 } });
    t.selectLines(0, 1);
    assert.equal(t.getSelection(), 'abcdefghij');
    assert.deepEqual(t.getSelectionPosition()?.end, { x: 8, y: 1 });
    t.selectAll();
    assert.equal(t.getSelection(), 'abcdefghij\nend');
    assert.deepEqual(t.getSelectionPosition()?.end, { x: 8, y: 2 });
    t.input('report', false);
    assert.ok(t.hasSelection());
    t.input('key');
    assert.equal(t.hasSelection(), false);
  } finally { t.dispose(); }
});

test('queued paste counts against startup capacity and follows Ghostty bracketed paste mode', async () => {
  const t = new Adapter({}, fixture);
  try {
    const events: string[] = [];
    t.onData(data => events.push(data));
    t.paste('early');
    assert.throws(() => t.paste('x'.repeat(2 * 1024 * 1024)), /queue full/);
    await t.open(host);
    await new Promise<void>(done => t.write('\x1b[?2004h', done));
    t.paste('café');
    assert.equal(events.join(''), 'early\x1b[200~café\x1b[201~');
  } finally { t.dispose(); }
});

test('addons activate synchronously and dispose once in reverse order, including before open', () => {
  function trace(t: InstanceType<typeof Reference> | Terminal) {
    const events: string[] = [];
    const load = (id: number) => {
      const addon = {
        activate(terminal: unknown) { assert.equal(t, terminal); events.push('+' + id); },
        dispose() { events.push('-' + id); },
      };
      t.loadAddon(addon);
      return addon;
    };
    const early = load(1);
    load(2);
    early.dispose();
    early.dispose();
    load(3);
    t.dispose();
    t.dispose();
    return events;
  }
  const expected = trace(new Reference());
  assert.deepEqual(expected, ['+1', '+2', '-1', '+3', '-3', '-2']);
  assert.deepEqual(trace(new Terminal()), expected);
});

test('addon errors leave no partial activation or undisposed peer', () => {
  const t = new Terminal();
  const released: string[] = [];
  assert.throws(() => t.loadAddon({
    activate() { throw new Error('activation failed'); },
    dispose() { released.push('partial'); },
  }), /activation failed/);
  t.loadAddon({ activate() {}, dispose() { released.push('peer'); } });
  t.loadAddon({ activate() {}, dispose() { throw new Error('cleanup failed'); } });
  assert.throws(() => t.dispose(), AggregateError);
  t.dispose();
  assert.deepEqual(released, ['partial', 'peer']);
});

test('disposing from a queued input listener interrupts startup and drops later operations', async () => {
  const native = await fixture();
  const t = new Adapter({}, async () => native);
  const events: string[] = [];
  t.onData(data => { events.push(data); t.dispose(); });
  t.input('first');
  t.input('second');
  t.write('drop me', () => assert.fail('not parsed'));
  await assert.rejects(t.open(host), { name: 'AbortError' });
  assert.deepEqual(events, ['first']);
  assert.equal(native['isDisposed'], true);
});

test('a standalone fit applies the native proposal once and keeps write, resize and reply order', async () => {
  const native = await fixture();
  Object.defineProperty(native, 'proposal', { get: () => ({ cols: 55, rows: 11 }) });
  const t = new Adapter({}, async () => native);
  const fit = new FitAddon();
  t.loadAddon(fit);
  try {
    assert.equal(fit.proposeDimensions(), undefined);
    const events: string[] = [];
    t.onResize(({ cols, rows }) => events.push(cols + 'x' + rows));
    t.onData(data => events.push(data));
    t.onTitleChange(title => events.push(title));
    t.onBell(() => events.push('bell'));
    t.open(host);
    t.write('a', () => events.push('a'));
    t.resize(90, 21);
    fit.fit();
    await t.ready;
    assert.deepEqual(fit.proposeDimensions(), { cols: 55, rows: 11 });
    await new Promise<void>(done => t.write('\x1b]2;title\x07\x07\x1b[6n', done));
    assert.deepEqual(events, ['a', '90x21', '55x11', 'title', 'bell', '\x1b[1;2R']);
    assert.deepEqual([t.cols, t.rows], [55, 11]);
  } finally { t.dispose(); }
  assert.equal(fit.proposeDimensions(), undefined);
});

test('startup bounds are explicit and disposal during loading drops pending operations and late mounts', async () => {
  const late = Promise.withResolvers<Native>();
  const t = new Adapter({}, () => late.promise);
  const native = await fixture();
  let called = false;
  native.open = () => { called = true; };
  t.open(host);
  t.paste('dropped');
  t.input('dropped');
  t.onData(() => { called = true; });
  t.write('will be dropped', () => { called = true; });
  assert.throws(() => t.write(new Uint8Array(4 * 1024 * 1024)), /queue full/);
  t.dispose();
  t.dispose();
  await assert.rejects(t.ready, { name: 'AbortError' });
  late.resolve(native);
  await Promise.resolve();
  assert.equal(native['isDisposed'], true);
  assert.equal(called, false);
});

test('mount failure rejects readiness, releases the engine and never acknowledges the queued output', async () => {
  const native = await fixture();
  native.open = () => { throw new Error('mount failed'); };
  const t = new Adapter({}, async () => native);
  let disposed = 0;
  t.loadAddon({ activate() {}, dispose() { disposed++; } });
  t.write('drop me', () => assert.fail('not parsed'));
  t.open(host);
  await assert.rejects(t.ready, /mount failed/);
  assert.equal(native['isDisposed'], true);
  assert.throws(() => t.write('more'), /failed/);
  t.dispose();
  assert.equal(disposed, 1);
});

test('the native browser bundle is independent of compatibility modules and xterm packages', async () => {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, '../src/browser-terminal/index.ts')],
    target: 'browser',
    plugins: [{
      name: 'native-boundary',
      setup(build) {
        build.onResolve({ filter: /(^|\/)@?xterm(\/|$)/ }, ({ path }) => {
          throw new Error('Native import reached ' + path);
        });
      },
    }],
  });
  assert.ok(result.success, result.logs.join('\n'));
});

test('mutable input and newline options preserve startup order and reject unsupported settings', async () => {
  const t = new Adapter({ disableStdin: true }, fixture);
  const output: string[] = [];
  t.onData(data => output.push(data));
  try {
    t.input('blocked');
    t.options.disableStdin = false;
    t.input('early');
    t.write('ab\nc');
    t.options.convertEol = true;
    await t.open(host);
    await new Promise<void>(done => t.write('d\ne\x1b[6n', done));
    assert.deepEqual(output, ['early', '\x1b[3;2R']);
    t.options.disableStdin = true;
    t.input('blocked again');
    t.paste('blocked too');
    await new Promise<void>(done => t.write('\x1b[6n', done));
    assert.equal(output.length, 2);
    t.options.disableStdin = false;
    t.options.convertEol = false;
    await new Promise<void>(done => t.write('\nf\x1b[6n', done));
    assert.equal(output.at(-1), '\x1b[4;3R');
    assert.throws(() => Object.assign(t.options, { screenReaderMode: true }), /screenReaderMode/);
    assert.throws(() => Object.assign(t.options, { disableStdin: 'false' }), /boolean/);
  } finally { t.dispose(); }
});

test('binary reports and identical keyboard text take separate channels exactly once', async () => {
  const native = await fixture();
  const t = new Adapter({}, async () => native);
  const data: string[] = [], bytes: string[] = [];
  t.onBinary(value => bytes.push(value));
  t.onData(value => data.push(value));
  await t.open(host);
  const report = '\x1b[M \xc3\xa9';
  try {
    native['sendInput'](report, 'mouse', true);
    native.input(report, true);
    native['sendInput']('\x1b[<0;6;5M', 'mouse');
    t.options.disableStdin = true;
    native['sendInput'](report, 'mouse', true);
    assert.deepEqual(bytes, [report]);
    assert.deepEqual(data, [report, '\x1b[<0;6;5M']);
  } finally { t.dispose(); }
});

test('isWrapped describes the previous row in /xterm, even when a wrap crosses into history', async () => {
  const options = { cols: 4, rows: 3, scrollback: 50 };
  const native = await fixture(options);
  const term = new Adapter(options, async () => native);
  const reference = new Reference({ ...options, allowProposedApi: true });
  const trace = async (t: InstanceType<typeof Reference> | Adapter) => {
    await new Promise<void>(done => t.write('abcdef\r\nghijklmnop\r\nZ', done));
    if (t === term) native.renderer!.render(native.wasmTerm!, true, 0, native);
    const b = t.buffer.active;
    return Array.from({ length: b.length }, (_, y) => {
      const row = b.getLine(y)!;
      return [row.translateToString(true), row.isWrapped, row.getCell(0)?.getChars()];
    });
  };
  try {
    await term.open(host);
    const expected = await trace(reference);
    assert.deepEqual(expected.map(row => row[1]), [false, true, false, true, true, false]);
    assert.deepEqual(await trace(term), expected);
    assert.equal(native.buffer.active.getLine(0)?.isWrapped, true);
    assert.equal(term.buffer.active.getLine(0)?.isWrapped, false);
    assert.equal(term.buffer.active.getLine(6), undefined);

    const normal = term.buffer.active;
    const held = normal.getLine(1)!;
    const paint = () => native.renderer!.render(native.wasmTerm!, true, 0, native);
    const rows = () => {
      const b = term.buffer.active;
      return Array.from({ length: b.length }, (_, y) => {
        const row = b.getLine(y)!;
        return [row.translateToString(true), row.isWrapped];
      });
    };
    term.resize(6, 3);
    assert.equal(normal.baseY, 1);
    assert.deepEqual(rows(), [['abcdef', false], ['ghijkl', false], ['mnop', true], ['Z', false]]);
    assert.deepEqual([held.translateToString(true), held.isWrapped], ['ef', true]);
    await new Promise<void>(done => term.write('\x1b[?1049h\x1b[Habcdefg', done));
    paint();
    assert.equal(term.buffer.active.type, 'alternate');
    assert.deepEqual(rows(), [['abcdef', false], ['g', true], ['', false]]);
    await new Promise<void>(done => term.write('\x1b[?1049l', done));
    paint();
    assert.equal(term.buffer.active, normal);
    assert.deepEqual(rows(), [['abcdef', false], ['ghijkl', false], ['mnop', true], ['Z', false]]);
  } finally {
    term.dispose();
    reference.dispose();
  }
});

test('a failed startup byte copy leaves the next write and mount intact', async () => {
  const term = new Adapter({}, fixture);
  const bytes = Uint8Array.of(65);
  structuredClone(bytes, { transfer: [bytes.buffer] });
  let parsed = 0;
  try {
    assert.throws(() => term.write(bytes, () => parsed++), TypeError);
    const done = Promise.withResolvers<void>();
    term.write("healthy", () => { parsed++; done.resolve(); });
    await term.open(host);
    await done.promise;
    assert.equal(parsed, 1);
  } finally { term.dispose(); }
});
