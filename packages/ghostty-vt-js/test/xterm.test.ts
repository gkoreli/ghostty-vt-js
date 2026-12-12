import { test } from 'bun:test';
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Terminal as Native, init, setGhosttyWasmUrl } from '../src/browser-terminal/index.ts';
import { Terminal } from '../src/xterm/index.ts';
import { Adapter } from '../src/xterm/adapter.ts';
import { headlessTerminal } from './headless-terminal.ts';

const host = {} as HTMLElement;
const fixture = async () => {
  const native = await headlessTerminal();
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
  const { Terminal: Reference } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless');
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

test('a standalone fit applies the native proposal once and keeps write, resize and reply order', async () => {
  const native = await fixture();
  Object.defineProperty(native, 'proposal', { get: () => ({ cols: 55, rows: 11 }) });
  const t = new Adapter({}, async () => native);
  try {
    const events: string[] = [];
    t.onResize(({ cols, rows }) => events.push(cols + 'x' + rows));
    t.onData(data => events.push(data));
    t.onTitleChange(title => events.push(title));
    t.onBell(() => events.push('bell'));
    t.open(host);
    t.write('a', () => events.push('a'));
    t.resize(90, 21);
    t.fit();
    await t.ready;
    await new Promise<void>(done => t.write('\x1b]2;title\x07\x07\x1b[6n', done));
    assert.deepEqual(events, ['a', '90x21', '55x11', 'title', 'bell', '\x1b[1;2R']);
    assert.deepEqual([t.cols, t.rows], [55, 11]);
  } finally { t.dispose(); }
});

test('startup bounds are explicit and disposal during loading drops pending operations and late mounts', async () => {
  const late = Promise.withResolvers<Native>();
  const t = new Adapter({}, () => late.promise);
  const native = await fixture();
  let called = false;
  native.open = () => { called = true; };
  t.open(host);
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
  t.write('drop me', () => assert.fail('not parsed'));
  t.open(host);
  await assert.rejects(t.ready, /mount failed/);
  assert.equal(native['isDisposed'], true);
  assert.throws(() => t.write('more'), /failed/);
  t.dispose();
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
