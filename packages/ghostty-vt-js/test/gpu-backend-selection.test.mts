/**
 * Backend arbitration tests that do not require a browser WebGL implementation.
 * Run: bun test test/gpu-backend-selection.test.mts
 */

import { test } from 'bun:test';
import { strict as assert } from 'node:assert';

import type { TerminalGeometry } from '../src/browser-terminal/geometry.ts';
import {
  createTerminalRenderer,
  type TerminalRendererFactories,
} from '../src/browser-terminal/gpu/create-renderer.ts';
import { webgl2ContextAttributes } from '../src/browser-terminal/gpu/core/webgl2-renderer.ts';
import type { RendererOptions } from '../src/browser-terminal/renderer.ts';
import type { ITerminalRenderer } from '../src/browser-terminal/renderer-interface.ts';
import { Terminal } from '../src/browser-terminal/index.ts';

const geometry = {
  metrics: { width: 8, height: 16, baseline: 12 },
  canvasBox: () => ({ deviceWidth: 900, deviceHeight: 480 }),
} as unknown as TerminalGeometry;

function options(): RendererOptions {
  return {
    geometry,
    devicePixelRatio: 1,
    cursorBlink: false,
  };
}

function fakeCanvas(webglAvailable: boolean): {
  canvas: HTMLCanvasElement;
  calls: Array<{ kind: string; attributes?: unknown }>;
} {
  const calls: Array<{ kind: string; attributes?: unknown }> = [];
  const canvas = {
    getContext(kind: string, attributes?: unknown): unknown {
      calls.push({ kind, attributes });
      if (kind === 'webgl2') return webglAvailable ? {} : null;
      if (kind === '2d') return {};
      return null;
    },
  } as unknown as HTMLCanvasElement;
  return { canvas, calls };
}

function fakeFactories(calls: string[]): TerminalRendererFactories {
  const renderer = (backend: 'canvas' | 'webgl2'): ITerminalRenderer =>
    ({ backend, dispose() {} }) as ITerminalRenderer;
  return {
    canvas() {
      calls.push('canvas');
      return renderer('canvas');
    },
    gpu() {
      calls.push('gpu');
      return renderer('webgl2');
    },
  };
}

test('explicit GPU falls back before WebGL claims the canvas', () => {
  const { canvas, calls } = fakeCanvas(false);
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const renderer = createTerminalRenderer(canvas, options(), 'gpu');
    assert.equal(renderer.backend, 'canvas');
    assert.deepEqual(calls, [
      { kind: 'webgl2', attributes: webgl2ContextAttributes() },
      { kind: '2d', attributes: { alpha: true } },
    ]);
    renderer.dispose();
  } finally {
    console.warn = originalWarn;
  }
});

test('auto falls back to Canvas when WebGL2 acquisition fails', () => {
  const { canvas, calls } = fakeCanvas(false);
  const factoryCalls: string[] = [];
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const renderer = createTerminalRenderer(canvas, options(), 'auto', fakeFactories(factoryCalls));
    assert.equal(renderer.backend, 'canvas');
    assert.deepEqual(calls, [
      { kind: 'webgl2', attributes: webgl2ContextAttributes() },
    ]);
    assert.deepEqual(factoryCalls, ['canvas']);
    renderer.dispose();
  } finally {
    console.warn = originalWarn;
  }
});

test('a Terminal without a renderer preference resolves it to auto', () => {
  const terminal = new Terminal({ ghostty: {} as never });
  assert.equal(terminal.options.renderer, 'auto');
  assert.equal(terminal.options.offscreenCanvas, false);
  terminal.dispose();
});

test('auto selects WebGL2 when context acquisition succeeds', () => {
  const { canvas, calls } = fakeCanvas(true);
  const factoryCalls: string[] = [];
  const renderer = createTerminalRenderer(canvas, options(), 'auto', fakeFactories(factoryCalls));
  assert.equal(renderer.backend, 'webgl2');
  assert.deepEqual(calls, [
    { kind: 'webgl2', attributes: webgl2ContextAttributes() },
  ]);
  assert.deepEqual(factoryCalls, ['gpu']);
  renderer.dispose();
});

test('explicit canvas never probes or constructs a GPU backend', () => {
  const { canvas, calls } = fakeCanvas(true);
  const factoryCalls: string[] = [];
  const renderer = createTerminalRenderer(canvas, options(), 'canvas', fakeFactories(factoryCalls));
  assert.equal(renderer.backend, 'canvas');
  assert.deepEqual(calls, []);
  assert.deepEqual(factoryCalls, ['canvas']);
  renderer.dispose();
});

test('offscreen WebGL2 receives its final size, transparency and the exact transferred surface', () => {
  const { canvas, calls } = fakeCanvas(false);
  const gl = {} as WebGL2RenderingContext;
  const surface = {
    getContext(kind: string, attributes: WebGLContextAttributes) {
      assert.deepEqual([kind, attributes.alpha], ['webgl2', true]);
      return gl;
    },
  } as unknown as OffscreenCanvas;
  let received = false;
  canvas.transferControlToOffscreen = () => {
    assert.deepEqual([canvas.width, canvas.height], [900, 480]);
    return surface;
  };
  const renderer = createTerminalRenderer(canvas, {
    ...options(), offscreenCanvas: true, theme: { background: '#30304088' },
  }, 'auto', {
    ...fakeFactories([]),
    gpu(element, _options, context, target) {
      assert.equal(element, canvas);
      assert.equal(context, gl);
      assert.equal(target, surface);
      received = true;
      return {backend: 'webgl2'} as ITerminalRenderer;
    },
  });
  assert(received);
  assert.equal(renderer.backend, 'webgl2');
  assert.deepEqual(calls, []);
});

for (const failure of ['transfer', 'context', 'null'] as const) {
  for (const direct of [true, false]) {
    test(`an offscreen ${failure} failure retries on a fresh element with ordinary ${direct ? 'WebGL2' : 'Canvas'}`, () => {
      const original = fakeCanvas(true);
      const fallback = fakeCanvas(direct);
      const surface = {
        width: 900, height: 480,
        getContext() {
          if (failure === 'context') throw Error('unsupported');
          return null;
        },
      } as unknown as OffscreenCanvas;
      original.canvas.transferControlToOffscreen = () => {
        if (failure === 'transfer') throw Error('cannot transfer');
        return surface;
      };
      original.canvas.cloneNode = () => fallback.canvas;
      const factory = (element: HTMLCanvasElement) => {
        assert.equal(element, fallback.canvas);
        assert.deepEqual([element.width, element.height], [900, 480]);
        return { backend: direct ? 'webgl2' : 'canvas' } as ITerminalRenderer;
      };
      const renderer = createTerminalRenderer(original.canvas, { ...options(), offscreenCanvas: true }, 'gpu', {
        gpu: factory, canvas: factory,
      });
      assert.equal(renderer.backend, direct ? 'webgl2' : 'canvas');
      assert.deepEqual(original.calls, []);
      assert.equal(fallback.calls.length, 1);
      if (failure !== 'transfer') assert.equal(surface.width + surface.height, 0);
    });
  }
}

test('WebGL2 gets the decided backing size and alpha mode on its only acquisition', () => {
  const gl = {} as WebGL2RenderingContext;
  const requests: unknown[] = [];
  const canvas = {
    width: 0, height: 0,
    getContext(kind: string, attributes: WebGLContextAttributes) {
      requests.push([kind, canvas.width, canvas.height, attributes.alpha]);
      return gl;
    },
  } as unknown as HTMLCanvasElement;
  const renderer = createTerminalRenderer(canvas, {
    ...options(), theme: { background: '#00112280' },
  }, 'auto', {
    ...fakeFactories([]),
    gpu: (surface, _, acquired) => {
      assert.equal(surface, canvas);
      assert.equal(acquired, gl);
      return { backend: 'webgl2', dispose() {} } as ITerminalRenderer;
    },
  });
  assert.deepEqual(requests, [['webgl2', 900, 480, true]]);
  renderer.dispose();
});
