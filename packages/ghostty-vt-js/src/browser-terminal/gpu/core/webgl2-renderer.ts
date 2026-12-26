/**
 * Engine-blind WebGL2 terminal renderer.
 *
 * The instanced unit-quad and double-buffered CPU staging design follows the
 * production-hardened shape of xterm.js addon-webgl's GlyphRenderer (MIT).
 * Texture-array sampling and the matching rectangle/glyph pass structure are
 * informed by restty's GLSL renderer (MIT). Code here is original and tailored
 * to this package's SoA frame and geometry-authority contract.
 */

import { CanvasGlyphRasterizer } from './canvas-glyph-rasterizer.ts';
import { ContextLossWatchdog } from './context-loss-watchdog.ts';
import { GpuCellFlags, GpuFrame, packRgba, unpackRgba } from './frame.ts';
import { GlyphAtlas, type GlyphAtlasUpdate } from './glyph-atlas.ts';
import { GLYPH_WORDS, InstanceList, RECT_WORDS, RowInstances } from './instances.ts';
import { emitProceduralShape } from './procedural-shapes.ts';
import { scrollbarShape } from '../../../domain/scrollbar.ts';
import { rangeColumns } from '../../../domain/screen-range.ts';
import { ligatureRanges, type LigatureRange, type LigatureSequences } from '../../../domain/ligatures.ts';

const GLYPH_STRIDE = GLYPH_WORDS * 4;
const RECT_STRIDE = RECT_WORDS * 4;
const MINIMUM_CONTRAST_RATIO = 1.5;
const LINK_COLOR = packRgba(74, 144, 226);
export const WEBGL2_CONTEXT_LOSS_TIMEOUT_MS = 10_000;

// Only zeroes are shared. Clear a default RGBA8 page in one upload and larger
// pages in strips, without retaining a large custom page for the module's life.
const MAX_CLEAR_BYTES = 1024 * 1024;
let atlasClearPixels = new Uint8Array(0);

export interface GpuRenderGeometry {
  cssWidth: number;
  cssHeight: number;
  deviceWidth: number;
  deviceHeight: number;
  devicePixelRatio: number;
  gridOriginX: number;
  gridOriginY: number;
  gridCssWidth: number;
  gridCssHeight: number;
  cellWidth: number;
  cellHeight: number;
  baseline: number;
}

export interface GpuRenderView {
  viewportY: number;
  scrollbackLength: number;
  scrollbarOpacity: number;
  hoveredHyperlinkId: number;
  hoveredLinkRange: { startX: number; startY: number; endX: number; endY: number } | null;
  cursorStyle: 'block' | 'underline' | 'bar';
  cursorVisible: boolean;
  /** The sequences drawn together for the font's ligatures (ADR-036); none when absent. */
  ligatures?: LigatureSequences;
}

/**
 * What changed since the last frame, beyond the frame's own dirty rows: `view` when only what lies over the cells may
 * have (the cursor, the selection, a hovered link, the scrollbar), `all` when any row may show other cells.
 */
export type GpuRedraw = 'damage' | 'view' | 'all';

/** How a cell is painted: its colors after inverse, selection, the cursor and the contrast floor. */
interface CellPaint {
  foreground: number;
  background: number;
  /** Selected, or under the block cursor: painted whatever its color. */
  covered: boolean;
}

const NO_RANGES: readonly LigatureRange[] = [];

export interface WebGl2RendererOptions {
  fontFamily: string;
  fontSize: number;
  geometry: GpuRenderGeometry;
  atlasPageSize?: number;
  atlasPages?: number;
  contextLossTimeoutMs?: number;
  onContextLossTimeout?: (message: string) => void;
  /** The browser took the context. An owner that moves to another backend disposes this one, which stops the wait. */
  onContextLost?: () => void;
  /** The page may show through the background ({@link webgl2ContextAttributes}). Default false. */
  translucent?: boolean;
  /** Schedule a frame to repaint or retry resource creation after context restoration. */
  onContextRestored?: () => void;
}

/** The first `getContext` of a canvas decides these for good. `translucent` lets the page show through the background. */
export const webgl2ContextAttributes = (translucent = false): WebGLContextAttributes => ({
  alpha: translucent,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
});

export interface DeviceCellRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Snap both edges from the same grid equation. Adjacent cells therefore share
 * an exact device-pixel boundary even when the CSS cell advance is fractional.
 */
export function deviceCellRect(
  originX: number,
  originY: number,
  cellWidth: number,
  cellHeight: number,
  col: number,
  row: number,
  span: number = 1,
): DeviceCellRect {
  const x = Math.round(originX + col * cellWidth);
  const y = Math.round(originY + row * cellHeight);
  const right = Math.round(originX + (col + span) * cellWidth);
  const bottom = Math.round(originY + (row + 1) * cellHeight);
  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

class DoubleStaging {
  private buffers = [new Uint32Array(1024), new Uint32Array(1024)];
  private index = 0;

  /** At least `words` long. The caller uploads what it wrote. */
  next(words: number): Uint32Array<ArrayBuffer> {
    this.index ^= 1;
    if (this.buffers[this.index].length < words) {
      let capacity = this.buffers[this.index].length;
      while (capacity < words) capacity *= 2;
      this.buffers[this.index] = new Uint32Array(capacity);
    }
    return this.buffers[this.index];
  }
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL2 failed to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) ?? 'unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) throw new Error('WebGL2 failed to create program');
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) ?? 'unknown program link error';
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return program;
}

/** sRGB's transfer function for each of a channel's 256 values. */
const LINEAR = Float64Array.from({ length: 256 }, (_, channel) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

function relativeLuminance(color: number): number {
  return 0.2126 * LINEAR[color & 0xff] + 0.7152 * LINEAR[(color >>> 8) & 0xff] + 0.0722 * LINEAR[(color >>> 16) & 0xff];
}

function contrastRatio(a: number, b: number): number {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Resolve low-contrast text at instance-build time, never in the glyph cache. */
export function ensureMinimumContrast(
  foreground: number,
  background: number,
  minimumRatio: number = MINIMUM_CONTRAST_RATIO,
): number {
  if (contrastRatio(foreground, background) >= minimumRatio) return foreground;
  const black = packRgba(0, 0, 0);
  const white = packRgba(255, 255, 255);
  return contrastRatio(black, background) > contrastRatio(white, background) ? black : white;
}

function withAlpha(color: number, alpha: number): number {
  return ((color & 0x00ffffff) | ((alpha & 0xff) << 24)) >>> 0;
}

export class WebGl2RendererCore {
  readonly backend = 'webgl2' as const;

  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private geometry: GpuRenderGeometry;
  private fontFamily: string;
  private fontSize: number;
  private readonly maxAtlasPages: number;
  private atlas: GlyphAtlas;
  private atlasTexture?: WebGLTexture;
  private readonly writtenAtlasLayers: Uint8Array;

  private rectProgram?: WebGLProgram;
  private glyphProgram?: WebGLProgram;
  private rectVao?: WebGLVertexArrayObject;
  private glyphVao?: WebGLVertexArrayObject;
  private rectBuffer?: WebGLBuffer;
  private glyphBuffer?: WebGLBuffer;
  private rectSurface: WebGLUniformLocation | null = null;
  private glyphSurface: WebGLUniformLocation | null = null;
  private glyphTexture: WebGLUniformLocation | null = null;
  private readonly rectStaging = new DoubleStaging();
  private readonly glyphStaging = new DoubleStaging();

  /** Each row's instances, reused from frame to frame while the row shows the same. */
  private readonly rows: RowInstances[] = [];
  private readonly cursorShape = new InstanceList();
  private readonly surface = new InstanceList();
  private backgroundPass: readonly InstanceList[] = [];
  private glyphPass: readonly InstanceList[] = [];
  private foregroundPass: readonly InstanceList[] = [];
  private readonly surfacePass: readonly InstanceList[] = [this.surface];
  /** The rows to rebuild, reused by {@link buildRows}. */
  private readonly stale: number[] = [];
  /** Where columns and rows start in device pixels, and where the last one ends. */
  private columnEdges: readonly number[] = [];
  private rowEdges: readonly number[] = [];
  private builtColumns = -1;
  private builtAppearance: readonly number[] = [];
  private builtLigatures: LigatureSequences | undefined;

  private contextLost = false;
  private restorationFailed = false;
  private restorationTimedOut = false;
  private disposed = false;
  private restoreNeedsFrame = true;
  private readonly contextLossWatchdog: ContextLossWatchdog<ReturnType<typeof setTimeout>>;

  /** False while the browser owns a lost context; callers must retain damage. */
  get contextAvailable(): boolean {
    return !this.contextLost && !this.restorationFailed && !this.disposed;
  }

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    // Objects from a lost context are invalid even for deletion after restoration.
    this.forgetResources();
    this.restorationFailed = false;
    this.restorationTimedOut = false;
    this.contextLossWatchdog.arm();
    this.contextLostCallback?.();
  };

  private readonly onContextRestored = (): void => {
    this.contextLost = false;
    if (this.restoreResources()) this.contextRestoredCallback?.();
  };

  private restoreResources(): boolean {
    try {
      this.createResources();
      this.atlas.clear();
      this.restoreNeedsFrame = true;
      this.restorationFailed = false;
      this.contextLossWatchdog.restore();
      return true;
    } catch {
      // The browser restored the context, but resource creation can still fail
      // transiently. Retain damage, keep the watchdog armed, and retry from
      // render().
      this.restorationFailed = true;
      if (!this.restorationTimedOut) this.contextRestoredCallback?.();
      return false;
    }
  }

  private readonly contextLostCallback?: () => void;
  private readonly contextRestoredCallback?: () => void;

  constructor(canvas: HTMLCanvasElement, options: WebGl2RendererOptions) {
    this.canvas = canvas;
    this.contextLostCallback = options.onContextLost;
    this.contextRestoredCallback = options.onContextRestored;
    const gl = canvas.getContext('webgl2', webgl2ContextAttributes(options.translucent));
    if (!gl) throw new Error('WebGL2 is unavailable');
    this.gl = gl;
    this.geometry = options.geometry;
    this.fontFamily = options.fontFamily;
    this.fontSize = options.fontSize;
    this.maxAtlasPages = Math.max(
      1,
      Math.min(options.atlasPages ?? 4, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number),
    );
    this.writtenAtlasLayers = new Uint8Array(this.maxAtlasPages);
    this.atlas = this.createAtlas(options.atlasPageSize);
    const contextLossTimeoutMs =
      options.contextLossTimeoutMs ?? WEBGL2_CONTEXT_LOSS_TIMEOUT_MS;
    const contextLossMessage =
      `WebGL2 context did not recover within ${contextLossTimeoutMs}ms; ` +
      'remount the terminal to use Canvas fallback.';
    this.contextLossWatchdog = new ContextLossWatchdog({
      timeoutMs: contextLossTimeoutMs,
      schedule: (callback, timeoutMs) => setTimeout(callback, timeoutMs),
      clear: (handle) => clearTimeout(handle),
      onWarning: () => console.warn(`[ghostty-vt] ${contextLossMessage}`),
      onFailure: () => {
        this.restorationTimedOut = true;
        options.onContextLossTimeout?.(contextLossMessage);
      },
    });

    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    this.createResources();
    this.resize(options.geometry);
  }

  resize(geometry: GpuRenderGeometry): void {
    this.assertLive();
    this.geometry = geometry;
    this.canvas.style.width = `${geometry.cssWidth}px`;
    this.canvas.style.height = `${geometry.cssHeight}px`;
    if (this.canvas.width !== geometry.deviceWidth) this.canvas.width = geometry.deviceWidth;
    if (this.canvas.height !== geometry.deviceHeight) this.canvas.height = geometry.deviceHeight;
    this.gl.viewport(0, 0, geometry.deviceWidth, geometry.deviceHeight);
    this.restoreNeedsFrame = true;
  }

  setFont(fontFamily: string, fontSize: number, geometry: GpuRenderGeometry): void {
    this.fontFamily = fontFamily;
    this.fontSize = fontSize;
    this.geometry = geometry;
    const pageSize = this.atlas.pageSize;
    this.atlas.dispose();
    this.atlas = this.createAtlas(pageSize);
    this.restoreNeedsFrame = true;
  }

  /** Whether the last GPU image is still usable when the view itself hasn't changed. */
  canReuseFrame(frame: GpuFrame): boolean {
    return this.contextAvailable && !this.restoreNeedsFrame && !frame.fullRedraw && !frame.dirtyRows.some(Boolean);
  }

  /** Draw the frame. False when the last image still stands, or there is no context to draw with. */
  render(frame: GpuFrame, view: GpuRenderView, redraw: GpuRedraw = 'damage'): boolean {
    this.assertLive();
    if (this.contextLost) return false;
    if (this.restorationFailed && !this.restoreResources()) return false;
    if (redraw === 'damage' && this.canReuseFrame(frame)) {
      return false;
    }

    this.buildRows(frame, view, redraw === 'all' || this.restoreNeedsFrame || frame.fullRedraw);
    this.buildCursor(frame, view);
    this.surface.clear();
    this.buildScrollbar(this.surface, frame, view);
    this.uploadAtlasUpdates(this.atlas.drainUpdates());

    const g = this.geometry;
    const dpr = g.devicePixelRatio;
    const originX = Math.round(g.gridOriginX * dpr);
    const originY = Math.round(g.gridOriginY * dpr);
    const gl = this.gl;
    gl.disable(gl.SCISSOR_TEST);
    this.clearTo(frame.defaultBackground, frame.backgroundOpacity);

    const gridRight = Math.round((g.gridOriginX + g.gridCssWidth) * dpr);
    const gridBottom = Math.round((g.gridOriginY + g.gridCssHeight) * dpr);
    const scissorX = originX;
    const scissorY = g.deviceHeight - gridBottom;
    const scissorWidth = gridRight - originX;
    const scissorHeight = gridBottom - originY;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(scissorX, scissorY, scissorWidth, scissorHeight);
    this.drawRects(this.backgroundPass);
    this.drawGlyphs(this.glyphPass);
    this.drawRects(this.foregroundPass);
    gl.disable(gl.SCISSOR_TEST);
    this.drawRects(this.surfacePass);

    // A glyph that found no room gets another try with the next frame's pages.
    this.restoreNeedsFrame = this.atlas.exhausted;
    return true;
  }

  /**
   * Bring the rows' instances up to date. A row is rebuilt when its cells changed, or what lies over them did: a key
   * press costs a row, not a screen.
   */
  private buildRows(frame: GpuFrame, view: GpuRenderView, all: boolean): void {
    if (this.rows.length !== frame.rows || this.builtColumns !== frame.cols) {
      this.resizeRows(frame.rows, frame.cols);
      all = true;
    }
    if (this.appearanceChanged(frame, view)) all = true;

    const cursor = this.shownCursor(frame, view);
    const blockCursor = view.cursorStyle === 'block' ? cursor : null;
    // A ligature never holds the cursor's cell (ADR-036), whether or not a blink hides the cursor this frame.
    const joinCursor = view.viewportY === 0 && frame.cursor.visible ? frame.cursor : null;

    if (!all) {
      const { stale } = this;
      stale.length = 0;
      this.atlas.beginFrame();
      try {
        for (let row = 0; row < frame.rows; row++) {
          const instances = this.rows[row];
          const selected = rangeColumns(frame.selection, row, frame.cols);
          if (frame.dirtyRows[row] || !instances.shows(
            blockCursor?.y === row ? blockCursor.x : -1, joinCursor?.y === row ? joinCursor.x : -1, selected?.[0] ?? -1, selected?.[1] ?? -1,
          )) stale.push(row);
          else for (const page of instances.pages) this.atlas.pin(page);
        }
        for (const row of stale) this.buildRow(frame, view, row, blockCursor, joinCursor);
      } finally {
        this.atlas.endFrame();
      }
      // The pages are full of what other rows once showed. Starting over with only what the screen shows makes room.
      if (!this.atlas.exhausted) return;
    }

    this.atlas.beginFrame();
    try {
      for (let row = 0; row < frame.rows; row++) this.buildRow(frame, view, row, blockCursor, joinCursor);
    } finally {
      this.atlas.endFrame();
    }
  }

  private buildRow(
    frame: GpuFrame,
    view: GpuRenderView,
    row: number,
    blockCursor: GpuFrame['cursor'] | null,
    joinCursor: GpuFrame['cursor'] | null,
  ): void {
    const instances = this.rows[row];
    const selected = rangeColumns(frame.selection, row, frame.cols);
    const selectedFrom = selected?.[0] ?? -1;
    const selectedTo = selected?.[1] ?? -1;
    const cursorColumn = blockCursor?.y === row ? blockCursor.x : -1;
    const joinColumn = joinCursor?.y === row ? joinCursor.x : -1;
    instances.restart(cursorColumn, joinColumn, selectedFrom, selectedTo);
    const { backgrounds, glyphs, foregrounds, pages } = instances;
    const { paint, columnEdges, geometry: g } = this;
    const dpr = g.devicePixelRatio;
    const baseline = g.baseline * dpr;
    const lineThickness = Math.max(1, Math.round(dpr));
    const y = this.rowEdges[row];
    const height = Math.max(1, this.rowEdges[row + 1] - y);
    const underlineY = Math.min(y + height - lineThickness, Math.round(y + baseline + 2 * dpr));

    const ranges = this.rowLigatures(frame, view, row, cursorColumn, joinColumn, selectedFrom, selectedTo);
    let nextRange = 0;
    for (let col = 0; col < frame.cols; col++) {
      const index = row * frame.cols + col;
      const span = frame.widths[index];
      if (span === 0) continue;

      const style = frame.styles[index];
      const { foreground, background, covered } = this.paintOf(
        frame, index, col === cursorColumn, col >= selectedFrom && col <= selectedTo, paint,
      );

      // The glyph: the cell's own, or a joined range's at its first cell and none at the others.
      let drawsGlyph = true;
      let joined: string | null = null;
      let glyphSpan: number = span;
      const range = ranges[nextRange];
      if (range !== undefined && col >= range[0]) {
        if (col === range[0]) {
          joined = '';
          for (let at = range[0]; at < range[1]; at++) joined += frame.cellText(row * frame.cols + at);
          glyphSpan = range[1] - range[0];
        } else {
          drawsGlyph = false;
        }
        if (col === range[1] - 1) nextRange++;
      }

      const x = columnEdges[col];
      const width = Math.max(1, columnEdges[col + span] - x);
      if (background !== frame.defaultBackground || covered) backgrounds.rect(x, y, width, height, background);

      if ((style & GpuCellFlags.INVISIBLE) !== 0) continue;
      const codepoint = frame.codepoints[index];
      if (drawsGlyph && codepoint !== 0) {
        const procedural = glyphSpan === span ? emitProceduralShape(codepoint) : null;
        if (procedural !== null) {
          for (const shape of procedural) {
            foregrounds.rect(
              Math.round(x + shape.x * width),
              Math.round(y + shape.y * height),
              Math.max(1, Math.round(shape.width * width)),
              Math.max(1, Math.round(shape.height * height)),
              foreground,
            );
          }
        } else {
          const bold = (style & GpuCellFlags.BOLD) !== 0;
          const italic = (style & GpuCellFlags.ITALIC) !== 0;
          const glyph = joined === null && frame.graphemeLengths[index] === 0
            ? this.atlas.getCodepoint(codepoint, bold, italic, glyphSpan)
            : this.atlas.get({ text: joined ?? frame.cellText(index), bold, italic, cellSpan: glyphSpan });
          if (glyph) {
            if (!pages.includes(glyph.page)) pages.push(glyph.page);
            glyphs.glyph(
              x + glyph.offsetX, y + glyph.offsetY, glyph.width, glyph.height,
              glyph.u0, glyph.v0, glyph.u1, glyph.v1,
              foreground, glyph.page | (glyph.colored ? 0x10000 : 0),
            );
          }
        }
      }

      if ((style & GpuCellFlags.UNDERLINE) !== 0) foregrounds.rect(x, underlineY, width, lineThickness, foreground);
      if ((style & GpuCellFlags.STRIKETHROUGH) !== 0) {
        foregrounds.rect(x, Math.round(y + height / 2), width, lineThickness, foreground);
      }
      if (
        (view.hoveredHyperlinkId !== 0 && frame.hyperlinks[index] === view.hoveredHyperlinkId) ||
        this.inLinkRange(col, row, view.hoveredLinkRange)
      ) {
        foregrounds.rect(x, underlineY, width, lineThickness, LINK_COLOR);
      }
    }
  }

  /** The cursor to draw: none while a blink hides it, or while the view is scrolled back. */
  private shownCursor(frame: GpuFrame, view: GpuRenderView): GpuFrame['cursor'] | null {
    return view.viewportY === 0 && view.cursorVisible && frame.cursor.visible ? frame.cursor : null;
  }

  /** The bar and the underline lie over the cells, and belong to no row. The block is its cell's paint. */
  private buildCursor(frame: GpuFrame, view: GpuRenderView): void {
    this.cursorShape.clear();
    const cursor = this.shownCursor(frame, view);
    if (!cursor || view.cursorStyle === 'block') return;
    const g = this.geometry;
    const dpr = g.devicePixelRatio;
    const cell = deviceCellRect(
      g.gridOriginX * dpr, g.gridOriginY * dpr, g.cellWidth * dpr, g.cellHeight * dpr, cursor.x, cursor.y,
    );
    if (view.cursorStyle === 'underline') {
      const height = Math.max(2 * dpr, Math.floor(cell.height * 0.15));
      this.cursorShape.rect(cell.x, cell.y + cell.height - height, cell.width, height, frame.cursorColor);
    } else {
      const width = Math.max(2 * dpr, Math.floor(cell.width * 0.15));
      this.cursorShape.rect(cell.x, cell.y, width, cell.height, frame.cursorColor);
    }
  }

  private resizeRows(rows: number, columns: number): void {
    while (this.rows.length < rows) this.rows.push(new RowInstances());
    this.rows.length = rows;
    this.builtColumns = columns;
    this.backgroundPass = this.rows.map((row) => row.backgrounds);
    this.glyphPass = this.rows.map((row) => row.glyphs);
    this.foregroundPass = [...this.rows.map((row) => row.foregrounds), this.cursorShape];
  }

  /**
   * Whether something every row is drawn with changed, and note it. The cells' edges follow the geometry, whose changes
   * all come with `restoreNeedsFrame`.
   */
  private appearanceChanged(frame: GpuFrame, view: GpuRenderView): boolean {
    if (this.restoreNeedsFrame || this.columnEdges.length !== frame.cols + 2 || this.rowEdges.length !== frame.rows + 1) {
      const g = this.geometry;
      const dpr = g.devicePixelRatio;
      // The equation of `deviceCellRect`: neighbours share an edge. One column more, for a wide cell in the last one.
      this.columnEdges = Array.from({ length: frame.cols + 2 }, (_, col) => Math.round(g.gridOriginX * dpr + col * (g.cellWidth * dpr)));
      this.rowEdges = Array.from({ length: frame.rows + 1 }, (_, row) => Math.round(g.gridOriginY * dpr + row * (g.cellHeight * dpr)));
    }
    const link = view.hoveredLinkRange;
    const next = [
      frame.defaultForeground, frame.defaultBackground, frame.selectionForeground, frame.selectionBackground,
      frame.searchForeground, frame.searchBackground, frame.searchSelectedForeground, frame.searchSelectedBackground,
      frame.cursorColor, frame.cursorAccent, view.hoveredHyperlinkId,
      link?.startX ?? -1, link?.startY ?? -1, link?.endX ?? -1, link?.endY ?? -1,
    ];
    const changed = view.ligatures !== this.builtLigatures || next.some((value, i) => value !== this.builtAppearance[i]);
    this.builtLigatures = view.ligatures;
    this.builtAppearance = next;
    return changed;
  }

  clear(color: number, opacity = 1): void {
    if (this.contextLost || this.disposed) return;
    this.gl.disable(this.gl.SCISSOR_TEST);
    this.clearTo(color, opacity);
  }

  /** Premultiplied, as the page takes the surface (`premultipliedAlpha`). */
  private clearTo(color: number, opacity: number): void {
    const [r, g, b] = unpackRgba(color);
    this.gl.clearColor((r / 255) * opacity, (g / 255) * opacity, (b / 255) * opacity, opacity);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.contextLossWatchdog.dispose();
    this.deleteResources();
    this.atlas.dispose();
  }

  private createAtlas(pageSize?: number): GlyphAtlas {
    const g = this.geometry;
    return new GlyphAtlas({
      rasterizer: new CanvasGlyphRasterizer({
        fontFamily: this.fontFamily,
        fontSize: this.fontSize,
        cellWidth: g.cellWidth,
        cellHeight: g.cellHeight,
        baseline: g.baseline,
        devicePixelRatio: g.devicePixelRatio,
      }),
      pageSize,
      maxTextureSize: this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number,
      maxPages: this.maxAtlasPages,
    });
  }

  private createResources(): void {
    const gl = this.gl;
    this.deleteResources();
    this.rectProgram = createProgram(gl, RECT_VERTEX, RECT_FRAGMENT);
    this.glyphProgram = createProgram(gl, GLYPH_VERTEX, GLYPH_FRAGMENT);
    this.rectSurface = gl.getUniformLocation(this.rectProgram, 'u_surface');
    this.glyphSurface = gl.getUniformLocation(this.glyphProgram, 'u_surface');
    this.glyphTexture = gl.getUniformLocation(this.glyphProgram, 'u_atlas');
    this.rectBuffer = gl.createBuffer() ?? undefined;
    this.glyphBuffer = gl.createBuffer() ?? undefined;
    this.rectVao = gl.createVertexArray() ?? undefined;
    this.glyphVao = gl.createVertexArray() ?? undefined;
    this.atlasTexture = gl.createTexture() ?? undefined;
    if (
      !this.rectBuffer ||
      !this.glyphBuffer ||
      !this.rectVao ||
      !this.glyphVao ||
      !this.atlasTexture
    ) {
      throw new Error('WebGL2 failed to allocate renderer resources');
    }

    gl.bindVertexArray(this.rectVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rectBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, RECT_STRIDE, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, RECT_STRIDE, 16);
    gl.vertexAttribDivisor(1, 1);

    gl.bindVertexArray(this.glyphVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, GLYPH_STRIDE, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, GLYPH_STRIDE, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, GLYPH_STRIDE, 32);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, GLYPH_STRIDE, 36);
    gl.vertexAttribDivisor(3, 1);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasTexture);
    gl.texStorage3D(
      gl.TEXTURE_2D_ARRAY,
      1,
      gl.RGBA8,
      this.atlas.pageSize,
      this.atlas.pageSize,
      this.maxAtlasPages,
    );
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private deleteResources(): void {
    const gl = this.gl;
    if (this.rectProgram) gl.deleteProgram(this.rectProgram);
    if (this.glyphProgram) gl.deleteProgram(this.glyphProgram);
    if (this.rectVao) gl.deleteVertexArray(this.rectVao);
    if (this.glyphVao) gl.deleteVertexArray(this.glyphVao);
    if (this.rectBuffer) gl.deleteBuffer(this.rectBuffer);
    if (this.glyphBuffer) gl.deleteBuffer(this.glyphBuffer);
    if (this.atlasTexture) gl.deleteTexture(this.atlasTexture);
    this.forgetResources();
  }

  private forgetResources(): void {
    this.rectProgram = undefined;
    this.glyphProgram = undefined;
    this.rectVao = undefined;
    this.glyphVao = undefined;
    this.rectBuffer = undefined;
    this.glyphBuffer = undefined;
    this.atlasTexture = undefined;
    this.writtenAtlasLayers.fill(0);
  }

  private uploadAtlasUpdates(updates: readonly GlyphAtlasUpdate[]): void {
    if (updates.length === 0) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasTexture!);
    for (const update of updates) {
      if (update.kind === 'reset-page') {
        // WebGL2 texStorage3D zeroes every layer, including after restoration.
        // A font change restarts atlas generations but keeps the same texture.
        if (!this.writtenAtlasLayers[update.page]) continue;
        const rowBytes = update.size * 4;
        const bytes = Math.min(MAX_CLEAR_BYTES, rowBytes * update.size);
        if (atlasClearPixels.length < bytes) atlasClearPixels = new Uint8Array(bytes);
        const rows = Math.floor(bytes / rowBytes);
        for (let y = 0; y < update.size; y += rows) {
          gl.texSubImage3D(
            gl.TEXTURE_2D_ARRAY, 0, 0, y, update.page,
            update.size, Math.min(rows, update.size - y), 1,
            gl.RGBA, gl.UNSIGNED_BYTE, atlasClearPixels,
          );
        }
        this.writtenAtlasLayers[update.page] = 0;
      } else {
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY,
          0,
          update.x,
          update.y,
          update.page,
          update.width,
          update.height,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          update.pixels,
        );
        this.writtenAtlasLayers[update.page] = 1;
      }
    }
  }

  private drawRects(pass: readonly InstanceList[]): void {
    const { gl } = this;
    const count = this.upload(this.rectBuffer!, this.rectStaging, pass) / RECT_WORDS;
    if (count === 0) return;
    gl.useProgram(this.rectProgram!);
    gl.uniform2f(this.rectSurface, this.geometry.deviceWidth, this.geometry.deviceHeight);
    gl.bindVertexArray(this.rectVao!);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  private drawGlyphs(pass: readonly InstanceList[]): void {
    const { gl } = this;
    const count = this.upload(this.glyphBuffer!, this.glyphStaging, pass) / GLYPH_WORDS;
    if (count === 0) return;
    gl.useProgram(this.glyphProgram!);
    gl.uniform2f(this.glyphSurface, this.geometry.deviceWidth, this.geometry.deviceHeight);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlasTexture!);
    gl.uniform1i(this.glyphTexture, 0);
    gl.bindVertexArray(this.glyphVao!);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  /** Put the lists one after the other into `buffer`, and return how many words they are. */
  private upload(buffer: WebGLBuffer, staging: DoubleStaging, pass: readonly InstanceList[]): number {
    let length = 0;
    for (const list of pass) length += list.length;
    if (length === 0) return 0;
    const words = staging.next(length);
    let at = 0;
    for (const list of pass) {
      if (list.length === 0) continue;
      words.set(list.words.subarray(0, list.length), at);
      at += list.length;
    }
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, words.subarray(0, length), gl.STREAM_DRAW);
    return length;
  }

  /** Reused by {@link paintOf}: one cell's paint at a time, for drawing and for joining. */
  private readonly paint: CellPaint = { foreground: 0, background: 0, covered: false };
  private readonly joinPaint: CellPaint = { foreground: 0, background: 0, covered: false };
  /** A row's cells as the joiner sees them, reused from row to row. */
  private readonly ligatureCells: Array<{ text: string; style: number }> = [];
  /** The last pair of colors and what the contrast floor made of it: neighbours mostly share one. */
  private readonly contrast = { foreground: -1, background: -1, readable: 0 };

  /** A cell's paint, written into `out`: the one rule for its colors, for drawing and for joining alike. */
  private paintOf(frame: GpuFrame, index: number, blockCursor: boolean, selected: boolean, out: CellPaint): CellPaint {
    const style = frame.styles[index];
    let foreground = frame.foregrounds[index];
    let background = frame.backgrounds[index];
    if ((style & GpuCellFlags.INVERSE) !== 0) {
      const own = foreground;
      foreground = background;
      background = own;
    }
    const hit = frame.search?.[Math.floor(index / frame.cols)]?.[index % frame.cols];
    if (hit) {
      foreground = hit === 2 ? frame.searchSelectedForeground : frame.searchForeground;
      background = hit === 2 ? frame.searchSelectedBackground : frame.searchBackground;
    }
    if (selected) {
      foreground = frame.selectionForeground;
      background = frame.selectionBackground;
    }
    if (blockCursor) {
      foreground = frame.cursorAccent;
      background = frame.cursorColor;
    }
    const { contrast } = this;
    if (contrast.foreground !== foreground || contrast.background !== background) {
      contrast.foreground = foreground;
      contrast.background = background;
      contrast.readable = ensureMinimumContrast(foreground, background);
    }
    foreground = contrast.readable;
    if ((style & GpuCellFlags.FAINT) !== 0) foreground = withAlpha(foreground, 128);
    out.foreground = foreground;
    out.background = background;
    out.covered = selected || blockCursor || !!hit || (frame.backgroundOpacity < 1 &&
      (style & (GpuCellFlags.INVERSE | GpuCellFlags.EXPLICIT_BACKGROUND)) !== 0);
    return out;
  }

  /**
   * The ranges of a row drawn together (ADR-036). A cell joins by its character and by how its glyph is drawn: its
   * painted foreground and its bold and italic, so a selection edge or a color change breaks a range. A row with no
   * character that starts a sequence costs one pass over its codepoints.
   */
  private rowLigatures(
    frame: GpuFrame,
    view: GpuRenderView,
    row: number,
    cursorColumn: number,
    joinColumn: number,
    selectedFrom: number,
    selectedTo: number,
  ): readonly LigatureRange[] {
    const sequences = view.ligatures;
    if (!sequences || sequences.byFirst.size === 0) return NO_RANGES;
    const start = row * frame.cols;
    let candidate = false;
    for (let col = 0; col < frame.cols && !candidate; col++) {
      const codepoint = frame.codepoints[start + col];
      candidate = codepoint !== 0 && frame.graphemeLengths[start + col] === 0 && sequences.byFirst.has(String.fromCodePoint(codepoint));
    }
    if (!candidate) return NO_RANGES;
    const cells = this.ligatureCells;
    cells.length = frame.cols;
    const paint = this.joinPaint;
    for (let col = 0; col < frame.cols; col++) {
      const index = start + col;
      const style = frame.styles[index];
      const codepoint = frame.codepoints[index];
      const cell = (cells[col] ??= { text: '', style: -1 });
      const text = codepoint === 0 ? '' : String.fromCodePoint(codepoint);
      if (frame.widths[index] !== 1 || frame.graphemeLengths[index] !== 0 || !sequences.characters.has(text) || (style & GpuCellFlags.INVISIBLE) !== 0) {
        cell.text = '';
        cell.style = -1;
        continue;
      }
      // The painted foreground (a packed RGBA below 2^32) and bold and italic, as one number.
      const { foreground } = this.paintOf(frame, index, col === cursorColumn, col >= selectedFrom && col <= selectedTo, paint);
      cell.text = text;
      cell.style = foreground * 4 + ((style & GpuCellFlags.BOLD) !== 0 ? 1 : 0) + ((style & GpuCellFlags.ITALIC) !== 0 ? 2 : 0);
    }
    return ligatureRanges(cells, sequences, joinColumn < 0 ? null : joinColumn);
  }

  /**
   * The overlay scrollbar (`src/domain/scrollbar.ts`), drawn only while it shows: translucent over the cells, which
   * every frame paints whole, so nothing of it stays once it has faded and it never covers a cell then.
   */
  private buildScrollbar(rectangles: InstanceList, frame: GpuFrame, view: GpuRenderView): void {
    if (view.scrollbarOpacity <= 0) return;
    const dpr = this.geometry.devicePixelRatio;
    const shape = scrollbarShape(
      { width: this.geometry.deviceWidth / dpr, height: this.geometry.deviceHeight / dpr },
      { rows: frame.rows, scrollback: view.scrollbackLength, scrolledRows: view.viewportY },
    );
    if (!shape) return;
    for (const [box, alpha] of [[shape.track, shape.trackAlpha], [shape.thumb, shape.thumbAlpha]] as const) {
      rectangles.rect(
        box.x * dpr, box.y * dpr, box.width * dpr, box.height * dpr,
        packRgba(128, 128, 128, Math.round(255 * alpha * view.scrollbarOpacity)),
      );
    }
  }

  private inLinkRange(
    x: number,
    y: number,
    range: GpuRenderView['hoveredLinkRange'],
  ): boolean {
    if (!range) return false;
    return (
      (y === range.startY && x >= range.startX && (y < range.endY || x <= range.endX)) ||
      (y > range.startY && y < range.endY) ||
      (y === range.endY && x <= range.endX && (y > range.startY || x >= range.startX))
    );
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGl2RendererCore used after dispose()');
  }
}

const QUAD_VERTEX = `
  vec2 corner(int id) {
    if (id == 0) return vec2(0.0, 0.0);
    if (id == 1) return vec2(1.0, 0.0);
    if (id == 2) return vec2(0.0, 1.0);
    return vec2(1.0, 1.0);
  }
`;

const COLOR_GLSL = `
  vec4 unpackColor(uint value) {
    return vec4(
      float(value & 255u),
      float((value >> 8u) & 255u),
      float((value >> 16u) & 255u),
      float((value >> 24u) & 255u)
    ) / 255.0;
  }
`;

const RECT_VERTEX = `#version 300 es
  precision highp float;
  precision highp int;
  layout(location = 0) in vec4 a_rect;
  layout(location = 1) in uint a_color;
  uniform vec2 u_surface;
  flat out uint v_color;
  ${QUAD_VERTEX}
  void main() {
    vec2 p = a_rect.xy + corner(gl_VertexID) * a_rect.zw;
    gl_Position = vec4(p.x / u_surface.x * 2.0 - 1.0, 1.0 - p.y / u_surface.y * 2.0, 0.0, 1.0);
    v_color = a_color;
  }
`;

const RECT_FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  flat in uint v_color;
  out vec4 outColor;
  ${COLOR_GLSL}
  void main() {
    vec4 color = unpackColor(v_color);
    outColor = vec4(color.rgb * color.a, color.a);
  }
`;

const GLYPH_VERTEX = `#version 300 es
  precision highp float;
  precision highp int;
  layout(location = 0) in vec4 a_rect;
  layout(location = 1) in vec4 a_uv;
  layout(location = 2) in uint a_color;
  layout(location = 3) in uint a_meta;
  uniform vec2 u_surface;
  out vec2 v_uv;
  flat out uint v_color;
  flat out uint v_meta;
  ${QUAD_VERTEX}
  void main() {
    vec2 c = corner(gl_VertexID);
    vec2 p = a_rect.xy + c * a_rect.zw;
    gl_Position = vec4(p.x / u_surface.x * 2.0 - 1.0, 1.0 - p.y / u_surface.y * 2.0, 0.0, 1.0);
    v_uv = mix(a_uv.xy, a_uv.zw, c);
    v_color = a_color;
    v_meta = a_meta;
  }
`;

const GLYPH_FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  uniform highp sampler2DArray u_atlas;
  in vec2 v_uv;
  flat in uint v_color;
  flat in uint v_meta;
  out vec4 outColor;
  ${COLOR_GLSL}
  void main() {
    uint page = v_meta & 65535u;
    bool colored = (v_meta & 65536u) != 0u;
    vec4 sampleColor = texture(u_atlas, vec3(v_uv, float(page)));
    vec4 foreground = unpackColor(v_color);
    float alpha = sampleColor.a * foreground.a;
    vec3 rgb = colored ? sampleColor.rgb * alpha : foreground.rgb * alpha;
    outColor = vec4(rgb, alpha);
  }
`;
