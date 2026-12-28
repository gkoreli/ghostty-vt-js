import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { GpuFrame } from '../src/browser-terminal/gpu/core/frame.ts';
import { WebGl2RendererCore } from '../src/browser-terminal/gpu/core/webgl2-renderer.ts';
import { AtlasStorageError } from '../src/browser-terminal/gpu/core/atlas-texture.ts';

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
        let glyph = 0;
        return {
          clearRect() {}, fillText(text: string) { glyph = text.charCodeAt(0); },
          getImageData(_x: number, _y: number, width: number, height: number) {
            const data = new Uint8ClampedArray(width * height * 4);
            data.set([glyph, 40, 50, 255]);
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
  const state = { fail: false, wakes: 0, timeouts: 0, incomplete: false, copyError: false,
    allocationError: false, error: 0, pending: [] as number[], checked: 0, textures: 0, deleted: [] as number[],
    failReader: false, lost: false, loseOnCopy: false,
    copies: 0, freed: 0, reader: null as object | null, layers: [] as number[] };
  const gl = new Proxy({
    getParameter: () => 8192,
    FRAMEBUFFER_COMPLETE: 1, NO_ERROR: 0, READ_FRAMEBUFFER: 2, OUT_OF_MEMORY: 0x0505,
    isContextLost: () => state.lost,
    createBuffer: () => state.fail ? null : {},
    createTexture() {
      if (!state.fail) return { id: ++state.textures };
      state.error = 0x0505;
      return null;
    },
    createFramebuffer() {
      if (!state.failReader) return {};
      state.error = 0x0505;
      return null;
    },
    deleteTexture(texture: { id: number } | null) { if (texture) state.deleted.push(texture.id); },
    texStorage3D(_target: number, _levels: number, _format: number, _w: number, _h: number, layers: number) {
      state.layers.push(layers);
      if (state.allocationError) state.error = 0x0505; // OUT_OF_MEMORY is a GL error, not an exception.
    },
    bindFramebuffer(target: number, reader: object | null) {
      expect(target).toBe(2);
      state.reader = reader;
    },
    checkFramebufferStatus: () => state.incomplete ? 0 : 1,
    copyTexSubImage3D() {
      state.copies++;
      if (state.loseOnCopy) state.lost = true;
      if (state.copyError) state.error = 0x0502;
    },
    getError() {
      state.checked++;
      const error = state.error;
      state.error = state.pending.shift() ?? 0;
      return error;
    },
    deleteFramebuffer() { state.freed++; },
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
  const { core, draw, uploads, state } = surface(3);
  expect(state.layers).toEqual([]);
  draw('A');
  expect(state.layers).toEqual([1]);
  expect(uploads.map(u => [u.page, u.width])).toEqual([[0, 1]]);
  draw('B');
  expect(state.layers).toEqual([1, 2]);
  expect([state.copies, state.freed, state.reader]).toEqual([1, 1, null]);
  expect(uploads.map(u => [u.page, u.width])).toEqual([[1, 1]]);
  draw('B');
  expect(uploads).toHaveLength(0);
  draw('C');
  expect(uploads.map(u => [u.page, u.x, u.y, u.width, u.height])).toEqual([[0, 0, 0, 3, 3], [0, 1, 1, 1, 1]]);
  expect(uploads[0].pixels.some(Boolean)).toBe(false);
  expect(state.checked).toBe(3); // Two allocations and the one-time copy. Never in a normal paint.
  core.dispose();
});

test('a glyph too large to fit even an empty page never counts as a successful paint', () => {
  const { core, draw, frame, state } = surface(2);
  expect(() => draw('Z')).toThrow(AtlasStorageError);
  frame.beginWrite(false, false);
  expect(() => draw('Z')).toThrow(AtlasStorageError);
  expect(state.layers).toEqual([]);
  frame.codepoints[0] = 0;
  expect(core.render(frame, view)).toBe(true);
  core.dispose();
});

test.each([false, true])('a GL storage failure cannot commit missing texels (growth: %s)', (growth) => {
  const { core, draw, uploads, state, frame } = surface(3);
  if (growth) {
    frame.ensureSize(1, 2);
    frame.codepoints[1] = 65;
    draw('A');
  }
  frame.beginWrite(false);
  frame.dirtyRows[0] = 1;
  state.allocationError = true;
  expect(() => draw('B')).toThrow('glyph texture');
  expect(state.copies).toBe(0);
  expect(uploads).toEqual([]);
  expect(state.deleted).toEqual([growth ? 2 : 1]);
  state.allocationError = false;
  frame.beginWrite(false, false);
  expect(draw('B')).toBe(true);
  expect(uploads.filter(u => u.width === 1).map(u => u.pixels[0]).sort()).toEqual(growth ? [65, 66] : [66]);
  expect(state.layers).toEqual(growth ? [1, 2, 2] : [1, 1]);
  expect(draw('B')).toBe(false);
  core.dispose();
  expect(state.deleted.sort()).toEqual(growth ? [1, 2, 3] : [1, 2]);
});

test('a GL programming error is never classified as a storage shortage', () => {
  const { core, draw, state } = surface();
  state.error = 0x0502;
  let issue: unknown;
  try { draw(); } catch (error) { issue = error; }
  expect(issue).toBeInstanceOf(Error);
  expect(issue).not.toBeInstanceOf(AtlasStorageError);
  core.dispose();
});

test('multiple GL errors belong to the allocation that caused them, regardless of flag order', () => {
  for (const [first, second] of [[0x0505, 0x0502], [0x0502, 0x0505]] as const) {
    const { core, draw, state } = surface();
    state.error = first;
    state.pending.push(second);
    let issue: unknown;
    try { draw(); } catch (error) { issue = error; }
    expect(issue).toBeInstanceOf(Error);
    expect(issue).not.toBeInstanceOf(AtlasStorageError);
    expect(state.error).toBe(0);
    expect(draw()).toBe(true);
    core.dispose();
  }
});

test.each(['incomplete', 'copyError', 'failReader'] as const)('rebuild clean rows if the GPU copy fails (%s)', (fault) => {
  const { core, draw, uploads, state, frame } = surface(3);
  frame.ensureSize(1, 2);
  frame.codepoints[1] = 65;
  draw('A');
  state[fault] = true;
  frame.beginWrite(false);
  frame.dirtyRows[0] = 1;
  draw('B');
  expect(state.layers).toEqual([1, 2]);
  expect(state.reader).toBeNull();
  expect(state.freed).toBe(fault === 'failReader' ? 0 : 1);
  expect(state.error).toBe(0);
  expect(uploads.filter(u => u.width === 1).map(u => u.pixels[0]).sort()).toEqual([65, 66]);
  frame.beginWrite(false, false);
  expect(draw('B')).toBe(false);
  expect(uploads).toEqual([]);
  core.dispose();
});

test('a failed texture allocation cannot leave clean rows pointing at missing glyphs', () => {
  const { core, draw, uploads, state, frame } = surface(3);
  frame.ensureSize(1, 2);
  frame.codepoints[1] = 65;
  draw('A');
  state.fail = true;
  frame.beginWrite(false);
  frame.dirtyRows[0] = 1;
  expect(() => draw('B')).toThrow('failed to create the glyph texture');
  expect(state.error).toBe(0);
  state.fail = false;
  frame.beginWrite(false, false);
  expect(draw('B')).toBe(true);
  expect(uploads.filter(u => u.width === 1).map(u => u.pixels[0]).sort()).toEqual([65, 66]);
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

test('an invalid font leaves the active atlas available for the next draw', () => {
  const { core, draw, uploads } = surface();
  draw();
  expect(() => core.setFont('other', 0, geometry)).toThrow();
  expect(draw('B')).toBe(true);
  expect(uploads).toHaveLength(1);
  core.dispose();
});

test('loss during page growth retains damage before the browser dispatches the event', () => {
  const { core, draw, frame, state, lose, restore, uploads } = surface(3);
  frame.ensureSize(1, 2);
  frame.codepoints[1] = 65;
  expect(draw('A')).toBe(true);
  frame.beginWrite(false);
  frame.dirtyRows[0] = 1;
  state.loseOnCopy = true;
  expect(draw('B')).toBe(false);
  expect(state.copies).toBe(1);
  expect(core.contextAvailable).toBe(false);
  expect(lose()).toBe(false);
  state.lost = state.loseOnCopy = false;
  restore();
  frame.beginWrite(false, false);
  expect(draw('B')).toBe(true);
  expect(uploads.filter(u => u.width === 1).map(u => u.pixels[0]).sort()).toEqual([65, 66]);
  expect(core.contextAvailable).toBe(true);
  core.dispose();
});

test('restoration wakes an idle renderer and uploads glyphs again into fresh storage', () => {
  const { core, draw, uploads, frame, lose, restore, state } = surface();
  draw();
  frame.beginWrite(false, false);
  expect(draw()).toBe(false);
  expect(lose()).toBe(false);
  core.setFont('other', 16, geometry);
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
