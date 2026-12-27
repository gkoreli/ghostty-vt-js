import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { GpuFrame } from '../src/browser-terminal/gpu/core/frame.ts';
import { WebGl2RendererCore } from '../src/browser-terminal/gpu/core/webgl2-renderer.ts';

const geometry = {
  cssWidth: 8, cssHeight: 16, deviceWidth: 8, deviceHeight: 16, devicePixelRatio: 1,
  gridOriginX: 0, gridOriginY: 0, gridCssWidth: 8, gridCssHeight: 16,
  cellWidth: 8, cellHeight: 16, baseline: 12,
};
const view = {
  viewportY: 0, scrollbackLength: 0, scrollbarOpacity: 0,
  hoveredHyperlinkId: 0, hoveredLinkRange: null, cursorStyle: 'block', cursorVisible: false,
} as const;

// A one-pixel glyph leaves one transparent texel of padding on each side.
const offscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
beforeEach(() => {
  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    configurable: true,
    value: class {
      getContext() {
        return {
          clearRect() {}, fillText() {},
          getImageData(_x: number, _y: number, width: number, height: number) {
            const data = new Uint8ClampedArray(width * height * 4);
            data.set([30, 40, 50, 255]);
            return { data };
          },
        };
      }
    },
  });
});
afterEach(() => {
  if (offscreen) Object.defineProperty(globalThis, 'OffscreenCanvas', offscreen);
  else Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
  jest.useRealTimers();
});

function surface(atlasPageSize?: number) {
  const uploads: { page: number; x: number; y: number; width: number; height: number; pixels: Uint8Array }[] = [];
  const state = { fail: false, wakes: 0, timeouts: 0 };
  const gl = new Proxy({
    getParameter: () => 8192,
    createTexture: () => state.fail ? null : {},
    texSubImage3D(_target: number, _level: number, x: number, y: number, page: number,
      width: number, height: number, _depth: number, _format: number, _type: number, pixels: Uint8Array) {
      uploads.push({ page, x, y, width, height, pixels });
    },
  }, {
    // All unrelated GL calls succeed, including shader compilation and linking.
    get: (target, key) => Reflect.get(target, key) ?? (() => ({})),
  });
  const canvas = Object.assign(new EventTarget(), { style: {}, getContext: () => gl }) as unknown as HTMLCanvasElement;
  const core = new WebGl2RendererCore(canvas, gl as unknown as WebGL2RenderingContext, {
    geometry, fontFamily: 'monospace', fontSize: 12, atlasPageSize, atlasPages: 2,
    contextLossTimeoutMs: 100,
    onContextRestored: () => state.wakes++,
    onContextLossTimeout: () => state.timeouts++,
  });
  const frame = new GpuFrame();
  frame.ensureSize(1, 1);
  function draw(char = 'A') {
    uploads.length = 0;
    frame.codepoints[0] = char.charCodeAt(0);
    return core.render(frame, view);
  }
  return {
    core, draw, uploads, state, frame,
    lose: () => canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })),
    restore: () => canvas.dispatchEvent(new Event('webglcontextrestored')),
  };
}

test('fresh texture layers only receive glyphs, recycled layers are cleared before writing', () => {
  const { core, draw, uploads } = surface(3);
  draw('A');
  expect(uploads.map(u => [u.page, u.width])).toEqual([[0, 1]]);
  draw('B');
  expect(uploads.map(u => [u.page, u.width])).toEqual([[1, 1]]);
  draw('B');
  expect(uploads).toHaveLength(0);
  draw('C');
  expect(uploads.map(u => [u.page, u.x, u.y, u.width, u.height])).toEqual([[0, 0, 0, 3, 3], [0, 1, 1, 1, 1]]);
  expect(uploads[0].pixels.some(Boolean)).toBe(false);
  core.dispose();
});

test('a font change reuses texture layers, only clear bytes are shared across renderers', () => {
  const a = surface();
  const b = surface();
  for (const s of [a, b]) {
    s.draw();
    expect(s.uploads.map(u => u.width)).toEqual([1]);
    s.core.setFont('other', 13, geometry);
    s.draw();
    expect(s.uploads.map(u => u.width)).toEqual([512, 1]);
    s.core.dispose();
  }
  expect(a.uploads[0].pixels).toBe(b.uploads[0].pixels);
  expect(a.uploads[0].pixels.byteLength).toBe(1024 * 1024);
  expect(a.uploads[1].pixels).not.toBe(b.uploads[1].pixels);
});

test('large custom pages clear every row with at most 1 MiB of shared zeroes', () => {
  const { core, draw, uploads } = surface(513);
  draw();
  core.setFont('other', 13, geometry);
  draw();
  expect(uploads.map(u => [u.y, u.width, u.height])).toEqual([[0, 513, 511], [511, 513, 2], [1, 1, 1]]);
  expect(uploads[0].pixels.byteLength).toBe(1024 * 1024);
  expect(uploads[1].pixels).toBe(uploads[0].pixels);
  core.dispose();
});

test('restoration wakes an idle renderer and uploads glyphs again into fresh storage', () => {
  const { core, draw, uploads, frame, lose, restore, state } = surface();
  draw();
  frame.beginWrite(false, false);
  expect(draw()).toBe(false);
  expect(lose()).toBe(false);
  expect(draw()).toBe(false);
  restore();
  expect(state.wakes).toBe(1);
  expect(draw()).toBe(true);
  expect(uploads.map(u => u.width)).toEqual([1]);
  expect(draw()).toBe(false);
  core.dispose();
  restore();
  expect(state.wakes).toBe(1);
});

test('transient resource failure schedules retries only until success or watchdog timeout', () => {
  jest.useFakeTimers();
  const { core, draw, lose, restore, state } = surface();
  lose();
  state.fail = true;
  restore();
  expect(state.wakes).toBe(1);
  expect(draw()).toBe(false);
  expect(state.wakes).toBe(2);
  state.fail = false;
  expect(draw()).toBe(true);
  jest.advanceTimersByTime(100);
  expect(state.timeouts).toBe(0);
  expect(state.wakes).toBe(2);

  lose();
  state.fail = true;
  restore();
  expect(state.wakes).toBe(3);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    jest.advanceTimersByTime(100);
    expect(state.timeouts).toBe(1);
    expect(draw()).toBe(false);
    expect(state.wakes).toBe(3);
  } finally {
    warn.mockRestore();
    core.dispose();
  }
});
