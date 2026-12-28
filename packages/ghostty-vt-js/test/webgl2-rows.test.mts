import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GpuFrame, packRgba } from '../src/browser-terminal/gpu/core/frame.ts';
import { GLYPH_WORDS, InstanceList } from '../src/browser-terminal/gpu/core/instances.ts';
import { WebGl2RendererCore, type GpuRedraw, type GpuRenderView } from '../src/browser-terminal/gpu/core/webgl2-renderer.ts';
import { ligatureSequences, PROGRAMMING_LIGATURES } from '../src/domain/ligatures.ts';

// The renderer keeps each row's quads and rebuilds only the rows that changed. Whatever happens, the GPU must get the
// picture a renderer that rebuilds everything draws. This GPU remembers what was written where in its texture, so a quad
// that points at a glyph which has since been replaced shows the wrong character here, as it would on a screen.

const COLS = 24;
const ROWS = 8;
const geometry = {
  cssWidth: 210, cssHeight: 130, deviceWidth: 420, deviceHeight: 260, devicePixelRatio: 2,
  gridOriginX: 1.25, gridOriginY: 0.5, gridCssWidth: COLS * 8.43, gridCssHeight: ROWS * 16,
  cellWidth: 8.43, cellHeight: 16, baseline: 12,
};

/** A glyph is one pixel that says what was rasterized: its number in this list. */
const drawn: string[] = [];
const glyphIds = new Map<string, number>();
function numberOf(glyph: string): number {
  const known = glyphIds.get(glyph);
  if (known !== undefined) return known;
  const id = drawn.push(glyph) - 1;
  glyphIds.set(glyph, id);
  return id;
}
const offscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
beforeAll(() => {
  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    configurable: true,
    value: class {
      getContext() {
        let glyph = 0;
        let font = '';
        return {
          set font(value: string) { font = value; },
          clearRect() {},
          fillText(text: string) { glyph = numberOf(`${font.includes('bold') ? 'b' : ''}${font.includes('italic') ? 'i' : ''}${text}`); },
          getImageData(_x: number, _y: number, width: number, height: number) {
            const data = new Uint8ClampedArray(width * height * 4);
            data.set([glyph & 0xff, (glyph >>> 8) & 0xff, 1, 255]);
            return { data };
          },
        };
      }
    },
  });
});
afterAll(() => {
  if (offscreen) Object.defineProperty(globalThis, 'OffscreenCanvas', offscreen);
  else Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
});

function surface(atlasPageSize: number, atlasPages: number) {
  const texture = new Map<string, string>();
  let picture: string[] = [];
  let uploaded = new Uint32Array(0);
  const gl = new Proxy({
    FRAMEBUFFER_COMPLETE: 1, NO_ERROR: 0,
    checkFramebufferStatus: () => 1, getError: () => 0,
    getParameter: () => 8192, isContextLost: () => false,
    texSubImage3D(_t: number, _l: number, x: number, y: number, page: number, width: number, _h: number, _d: number, _f: number, _k: number, pixels: Uint8Array) {
      if (width === atlasPageSize) {
        for (const key of texture.keys()) if (key.startsWith(`${page}:`)) texture.delete(key);
      } else texture.set(`${page}:${x}:${y}`, drawn[pixels[0] + pixels[1] * 256]);
    },
    clear() { picture = []; },
    bufferData(_target: number, data: Uint32Array) { uploaded = data.slice(); },
    drawArraysInstanced(_mode: number, _first: number, _count: number, instances: number) {
      const floats = new Float32Array(uploaded.buffer);
      const words = uploaded.length / instances;
      for (let at = 0; at < uploaded.length; at += words) {
        if (words === 5) picture.push(`${Array.from(floats.subarray(at, at + 4)).join(',')} ${uploaded[at + 4]}`);
        else {
          if (words !== 6) throw new Error('Expected 24 bytes per glyph');
          const page = uploaded[at + 5] & 0xffff;
          const origin = uploaded[at + 2], extent = uploaded[at + 3];
          const key = `${page}:${origin & 0xffff}:${origin >>> 16}`;
          const box = [floats[at], floats[at + 1], extent & 0xffff, extent >>> 16].join(',');
          picture.push(`${box} ${uploaded[at + 4]} ${texture.get(key) ?? 'NOTHING THERE'}`);
        }
      }
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => ({})) });
  const canvas = Object.assign(new EventTarget(), { style: {}, getContext: () => gl }) as unknown as HTMLCanvasElement;
  const core = new WebGl2RendererCore(canvas, gl as unknown as WebGL2RenderingContext, {
    geometry, fontFamily: 'monospace', fontSize: 12, atlasPageSize, atlasPages,
  });
  return { core, picture: () => picture };
}

test('24-byte glyphs keep signed positions, texels, alpha and page identity independent', () => {
  expect(GLYPH_WORDS * 4).toBe(24);
  const list = new InstanceList(1);
  const color = packRgba(51, 67, 87, 255);
  list.glyph(-3.5, 80000, {
    x: 4095, y: 7, width: 1, height: 4089,
    page: 0x1234, colored: true, generation: 1, offsetX: -3, offsetY: -1,
  }, color);
  list.glyph(0, 0, {
    x: 0, y: 0, width: 4096, height: 4096,
    page: 2, colored: false, generation: 1, offsetX: 0, offsetY: 0,
  }, 0x12123456);
  expect(list.length).toBe(12);
  expect([...new Float32Array(list.words.buffer, 0, 2)]).toEqual([-6.5, 79999]);
  expect([...list.words.slice(2, 6)]).toEqual([0x00070fff, 0x0ff90001, color, 0x11234]);
  expect([...list.words.slice(8, 12)]).toEqual([0, 0x10001000, 0x12123456, 2]);
});

/** Numbers that are the same on every run. */
function dice(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

const LIGATURES = ligatureSequences(PROGRAMMING_LIGATURES);
const COLORS = [packRgba(0, 0, 0), packRgba(212, 212, 212), packRgba(200, 40, 40), packRgba(12, 12, 14), packRgba(40, 90, 200)];

/** Change something the way the engine or the adapter would, and say how the adapter would ask for the frame. */
function change(frame: GpuFrame, view: GpuRenderView, roll: (below: number) => number, alphabet: string): GpuRedraw {
  const fillRow = (row: number) => {
    for (let col = 0; col < COLS; col++) {
      const at = row * COLS + col;
      const wide = roll(12) === 0 && col < COLS - 1;
      frame.codepoints[at] = roll(5) === 0 ? 0 : alphabet.codePointAt(roll(alphabet.length))!;
      frame.widths[at] = wide ? 2 : 1;
      frame.styles[at] = roll(3) === 0 ? 1 << roll(8) : 0;
      frame.hyperlinks[at] = roll(10) === 0 ? 1 + roll(2) : 0;
      frame.foregrounds[at] = COLORS[roll(COLORS.length)];
      frame.backgrounds[at] = roll(3) === 0 ? COLORS[roll(COLORS.length)] : frame.defaultBackground;
      frame.graphemeLengths[at] = 0;
      if (roll(20) === 0) frame.setGrapheme(at, Uint32Array.of(0x65, 0x301 + roll(4)));
      if (wide) { col++; frame.widths[at + 1] = 0; frame.codepoints[at + 1] = 0; frame.graphemeLengths[at + 1] = 0; }
    }
    frame.dirtyRows[row] = 1;
  };
  const kind = roll(14);
  switch (kind) {
    case 0: case 1: case 2: case 3: case 4: fillRow(roll(ROWS)); return 'damage';
    case 5: fillRow(roll(ROWS)); fillRow(roll(ROWS)); return 'damage';
    // The cursor moves with the row it leaves and the one it enters, or alone.
    case 6: frame.cursor = { x: roll(COLS), y: roll(ROWS), visible: roll(5) !== 0 }; fillRow(frame.cursor.y); return 'damage';
    case 7: frame.cursor = { x: roll(COLS), y: roll(ROWS), visible: true }; return 'view';
    case 8: view.cursorVisible = !view.cursorVisible; return 'view';
    case 9: view.cursorStyle = (['block', 'underline', 'bar'] as const)[roll(3)]; return 'view';
    case 10: {
      const from = roll(ROWS);
      frame.selection = roll(3) === 0 ? null
        : { start: { x: roll(COLS), y: from }, end: { x: roll(COLS), y: from + roll(ROWS - from) }, rectangle: roll(2) === 0 };
      return 'view';
    }
    case 11: view.hoveredHyperlinkId = roll(3); return 'view';
    case 12: {
      const from = roll(ROWS);
      view.hoveredLinkRange = roll(2) === 0 ? null : { startX: roll(COLS), startY: from, endX: roll(COLS), endY: from + roll(ROWS - from) };
      return 'view';
    }
    default:
      if (roll(4) === 0) view.ligatures = view.ligatures === LIGATURES ? undefined : LIGATURES;
      if (roll(4) === 0) frame.defaultBackground = COLORS[roll(2) * 3];
      for (let row = 0; row < ROWS; row++) fillRow(row);
      frame.fullRedraw = true;
      return 'damage';
  }
}

function session() {
  const frame = new GpuFrame();
  frame.ensureSize(COLS, ROWS);
  const view: GpuRenderView = {
    viewportY: 0, scrollbackLength: 100, scrollbarOpacity: 0, hoveredHyperlinkId: 0, hoveredLinkRange: null,
    cursorStyle: 'block', cursorVisible: true, ligatures: LIGATURES,
  };
  return { frame, view };
}

test.each(['damage', 'all'] as const)('repack old full pages even when every page still has one live glyph (%s)', (redraw) => {
  // The four one-pixel glyphs on each page fill it, including their padding.
  const small = surface(6, 2);
  const roomy = surface(512, 2);
  const { frame, view } = session();
  const write = (text: string) => {
    frame.beginWrite(false);
    frame.codepoints.fill(0);
    frame.codepoints.set([...text].map(c => c.codePointAt(0)!));
    frame.dirtyRows[0] = 1;
  };
  write('abcdefgh');
  small.core.render(frame, view);
  write('aeZ');
  small.core.render(frame, view, redraw);
  roomy.core.render(frame, view, 'all');
  expect(small.picture()).toEqual(roomy.picture());
  frame.beginWrite(false, false);
  expect(small.core.render(frame, view)).toBe(false);
  small.core.dispose();
  roomy.core.dispose();
});

test('more distinct glyphs than the atlas can hold draw in order even across a row', () => {
  const small = surface(3, 2);
  const roomy = surface(512, 2);
  const { frame, view } = session();
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  frame.codepoints.set([...letters].map(c => c.codePointAt(0)!));
  frame.backgrounds.fill(COLORS[2]);
  frame.styles[3] = 1;
  frame.cursor = { x: 2, y: 0, visible: true };
  frame.setGrapheme(7, Uint32Array.of(0x65, 0x301));
  view.cursorStyle = 'bar';
  view.hoveredLinkRange = { startX: 0, startY: 0, endX: 7, endY: 0 };
  for (let i = 0; i < 3; i++) {
    expect(small.core.render(frame, view)).toBe(true);
    roomy.core.render(frame, view, 'all');
    expect(small.picture()).toEqual(roomy.picture());
    frame.beginWrite(false, false);
    expect(small.core.render(frame, view)).toBe(false);
    frame.codepoints[COLS] = 0x61 + i;
    frame.dirtyRows[1] = 1;
  }
  small.core.dispose();
  roomy.core.dispose();
});

const atlasCases = [
  ['a roomy atlas', 512, 4, '=>-<!:abcdefghijklmnopqrstuvwxyz ABC│─█⠿'],
  // The screen nearly fills the pages, so new glyphs keep taking pages that hold others.
  ['an atlas that keeps running out', 32, 4, Array.from({ length: 400 }, (_, i) => String.fromCharCode(0x4e00 + i)).join('')],
] as const;

// Each seed starts from an empty terminal. Keep all 250 dependent steps in one
// test so a slow runner can name and replay one sequence within the usual timeout.
for (const [name, pageSize, pages, alphabet] of atlasCases) {
  test.each([1, 2, 3, 4, 5, 6])(`rows kept from earlier frames match a full rebuild with ${name} (seed %i)`, (seed) => {
    const roll = dice(seed);
    const { frame, view } = session();
    const kept = surface(pageSize, pages);
    for (let step = 0; step < 250; step++) {
      const redraw = change(frame, view, roll, alphabet);
      expect(kept.core.render(frame, view, redraw)).toBe(true);
      const picture = kept.picture();
      // Compare every quad with a fresh, roomy atlas even when the kept renderer had to recycle pages.
      const fresh = surface(512, pages);
      fresh.core.render(frame, view, 'all');
      if (picture.join('\n') !== fresh.picture().join('\n')) throw new Error(`seed ${seed}, step ${step}: not a full rebuild's picture`);
      fresh.core.dispose();
      frame.beginWrite(false, false);
    }
    kept.core.dispose();
  });
}

test('a character typed rebuilds its row, and an unchanged frame draws nothing', () => {
  const { frame, view } = session();
  const { core } = surface(512, 4);
  frame.codepoints.fill(0x61);
  core.render(frame, view);
  const built: number[] = [];
  const buildRow = core['buildRow'].bind(core);
  core['buildRow'] = (...args) => { built.push(args[2]); buildRow(...args); };

  frame.beginWrite(false, false);
  expect(core.render(frame, view)).toBe(false);
  frame.codepoints[3 * COLS] = 0x62;
  frame.dirtyRows[3] = 1;
  frame.cursor = { x: 1, y: 3, visible: true };
  expect(core.render(frame, view)).toBe(true);
  expect(built.splice(0)).toEqual([3]);

  // The cursor leaves row 3 for row 5. A blink is its row alone.
  frame.beginWrite(false, false);
  frame.cursor = { x: 0, y: 5, visible: true };
  expect(core.render(frame, view)).toBe(true);
  expect(built.splice(0)).toEqual([3, 5]);
  view.cursorVisible = false;
  core.render(frame, view, 'view');
  expect(built.splice(0)).toEqual([5]);

  // The scrollbar lies over the rows and changes none.
  view.scrollbarOpacity = 0.5;
  core.render(frame, view, 'view');
  expect(built.splice(0)).toEqual([]);
  core.render(frame, view, 'all');
  expect(built).toHaveLength(ROWS);
  core.dispose();
});

test.each(['block', 'bar', 'underline'] as const)('%s cursor changes can arrive without row damage', (cursorStyle) => {
  const { frame, view } = session();
  view.cursorStyle = cursorStyle;
  const { core, picture } = surface(512, 4);
  frame.codepoints.set([61, 62, 65]);
  frame.cursor = { x: 0, y: 0, visible: true };
  core.render(frame, view);
  const first = picture();
  frame.beginWrite(false, false);
  for (const change of [{ x: 1 }, { y: 1 }, { visible: false }, { visible: true }, { x: 0, y: 0 }]) {
    Object.assign(frame.cursor, change);
    expect(core.render(frame, view)).toBe(true);
    const after = picture();
    expect(core.render(frame, view)).toBe(false);
    core.render(frame, view, 'all');
    expect(after).toEqual(picture());
  }
  expect(picture()).toEqual(first);
  frame.cursorColor = packRgba(0, 255, 0);
  expect(core.render(frame, view)).toBe(true);
  expect(picture()).not.toEqual(first);
  frame.cursor.visible = false;
  expect(core.render(frame, view)).toBe(true);
  frame.cursor.x++;
  expect(core.render(frame, view)).toBe(false);
  core.dispose();
});

test('blank cells can still have fills, decorations, links and overlays', () => {
  const { frame, view } = session();
  const { core, picture } = surface(512, 4);
  frame.backgrounds.fill(frame.defaultBackground);
  const counts = () => {
    core.render(frame, view, 'all');
    return picture().length;
  };
  expect(counts()).toBe(0);
  frame.backgrounds[0] = packRgba(0, 255, 0);
  expect(counts()).toBe(1);
  frame.cursor = { x: 1, y: 0, visible: true };
  expect(counts()).toBe(2);
  frame.selection = { start: { x: 2, y: 0 }, end: { x: 2, y: 0 }, rectangle: false };
  expect(counts()).toBe(3);
  frame.search = [Uint8Array.of(0, 0, 0, 1)];
  expect(counts()).toBe(4);
  frame.hyperlinks[4] = view.hoveredHyperlinkId = 2;
  expect(counts()).toBe(5);
  view.hoveredLinkRange = { startX: 5, startY: 0, endX: 5, endY: 0 };
  expect(counts()).toBe(6);
  core.dispose();
});
