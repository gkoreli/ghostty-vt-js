/**
 * Ghostty-facing adapter for the engine-blind WebGL2 core.
 *
 * This is the only GPU module allowed to know about TerminalGeometry,
 * RenderState, the selection source, or the Ghostty terminal wrapper.
 */

import type { TerminalGeometry } from '../geometry.ts';
import { Terminal as GhosttyTerminal } from '../../engine/ghostty.ts';
import type { ITheme, RendererFailure } from '../interfaces.ts';
import type { ITerminalRenderer, RenderedRows } from '../renderer-interface.ts';
import {
  DEFAULT_THEME,
  type FontMetrics,
  type IRenderable,
  type IScrollbackProvider,
} from '../renderer.ts';
import { parseCssColor } from '../../domain/color.ts';
import { themeOpacity } from '../../domain/theme.ts';
import { rangeFrom, sameRange } from '../../domain/screen-range.ts';
import { NO_LIGATURES, type LigatureSequences } from '../../domain/ligatures.ts';
import type { SelectionSource } from '../renderer-interface.ts';
import type { SearchRows } from '../search.ts';
import type { RenderState } from '../../engine/vt/render-state.ts';
import { GpuFrame, packRgba } from './core/frame.ts';
import { AtlasStorageError } from './core/atlas-texture.ts';
import { OffscreenFrames } from './offscreen-frames.ts';
import {
  WebGl2RendererCore,
  type GpuRenderGeometry,
} from './core/webgl2-renderer.ts';

export interface GpuRendererOptions {
  geometry: TerminalGeometry;
  fontSize?: number;
  fontFamily?: string;
  cursorStyle?: 'block' | 'underline' | 'bar';
  cursorBlink?: boolean;
  theme?: ITheme;
  devicePixelRatio?: number;
  onBackendFailure?: (failure: RendererFailure) => void;
  onContextLost?: () => void;
  /** Ask the owning terminal for a frame when a backend timer or context event changes the image. */
  requestRender?: () => void;
  /** The sequences drawn together for the font's ligatures (ADR-036). Default: none. */
  ligatures?: LigatureSequences;
}

/** A theme's color as the GPU takes it. */
function packed(color: string): number {
  const { r, g, b, a } = parseCssColor(color) ?? { r: 0, g: 0, b: 0, a: 1 };
  return packRgba(r, g, b, Math.round(a * 255));
}

/** Without its transparency, as the engine reports the cells that have it. */
const opaque = (color: number): number => (color | 0xff000000) >>> 0;

export class GpuRenderer implements ITerminalRenderer {
  readonly backend = 'webgl2' as const;
  readonly offscreenCanvas?: OffscreenCanvas;
  readonly outputFrames?: OffscreenFrames;

  private readonly canvas: HTMLCanvasElement;
  private gl?: WebGL2RenderingContext;
  private readonly geometry: TerminalGeometry;
  private readonly core: WebGl2RendererCore;
  private readonly frame = new GpuFrame();
  /** The canvas was made to let the page through. */
  private readonly translucent: boolean;

  private fontSize: number;
  private fontFamily: string;
  private cursorStyle: 'block' | 'underline' | 'bar';
  private readonly requestRender?: () => void;
  private readonly storageFailed: (error: AtlasStorageError) => void;
  private storageFailures = 0;
  private cursorBlink: boolean;
  private cursorVisible = true;
  private cursorBlinkInterval?: number;
  private selectionSource?: SelectionSource;
  private hoveredHyperlinkId = 0;
  private hoveredLinkRange: { startX: number; startY: number; endX: number; endY: number } | null =
    null;
  private visualDirty = true;
  /** The last image showed history. The frame has held the live screen since, so no row of the image can stay. */
  private showedHistory = false;
  private fontDirty = false;
  private lastViewportY = 0;
  private lastScrollbackLength = 0;
  private lastScrollbarOpacity = -1;
  private geometryKey = '';
  private ligatures: LigatureSequences;

  constructor(canvas: HTMLCanvasElement, options: GpuRendererOptions, gl: WebGL2RenderingContext, surface?: OffscreenCanvas) {
    this.canvas = canvas;
    this.gl = gl;
    this.offscreenCanvas = surface;
    if (surface) this.outputFrames = new OffscreenFrames(canvas.ownerDocument);
    this.geometry = options.geometry;
    this.fontSize = options.fontSize ?? 15;
    this.fontFamily = options.fontFamily ?? 'monospace';
    this.cursorStyle = options.cursorStyle ?? 'block';
    this.requestRender = options.requestRender;
    this.storageFailed = error => {
      // Real context loss has its own recovery and timeout. For a live context, allow one
      // new frame to retry the allocation. A persistent shortage must not spin an idle pane.
      if (gl.isContextLost()) return;
      if (!options.onBackendFailure || !this.requestRender) throw error;
      this.storageFailures++;
      if (this.storageFailures === 1) this.requestRender();
      if (this.storageFailures === 2) {
        options.onBackendFailure({ backend: this.backend, reason: 'glyph-storage', message: error.message });
      }
    };
    this.cursorBlink = options.cursorBlink ?? false;
    this.ligatures = options.ligatures ?? NO_LIGATURES;
    this.translucent = themeOpacity(options.theme) < 1;
    this.setTheme(options.theme ?? {});

    const renderGeometry = this.readGeometry();
    this.geometryKey = this.fontGeometryKey(renderGeometry);
    this.core = new WebGl2RendererCore(surface ?? canvas, gl, {
      geometry: renderGeometry,
      fontFamily: this.fontFamily,
      fontSize: this.fontSize,
      onContextLost: options.onContextLost,
      onContextRestored: this.requestRender,
      onContextLossTimeout: (message) => {
        options.onBackendFailure?.({
          backend: this.backend,
          reason: 'context-loss-timeout',
          message,
        });
      },
    });
    if (this.cursorBlink) this.startCursorBlink();
  }

  render(
    buffer: IRenderable,
    forceAll: boolean = false,
    viewportY: number = 0,
    scrollbackProvider?: IScrollbackProvider,
    scrollbarOpacity: number = 1,
    search?: SearchRows,
  ): RenderedRows | void {
    const terminal = this.requireTerminal(buffer);
    const renderState = this.ensureRenderState(terminal);
    const scrollbackLength = scrollbackProvider?.getScrollbackLength() ?? 0;
    const scrolledRows = Math.floor(viewportY);
    if (search !== this.frame.search) this.visualDirty = true;

    // The engine's selection, its rows counted from the frame's first row: screen row scrollback - scrolled rows.
    const selection = rangeFrom(this.selectionSource?.current() ?? null, scrollbackLength - scrolledRows);
    if (!sameRange(this.frame.selection, selection)) {
      this.frame.selection = selection;
      this.visualDirty = true;
    }
    if (viewportY !== this.lastViewportY) {
      this.visualDirty = true;
      this.lastViewportY = viewportY;
    }
    if (scrollbarOpacity !== this.lastScrollbarOpacity) {
      this.visualDirty = true;
      this.lastScrollbarOpacity = scrollbarOpacity;
    }

    // Switching Ghostty to a history row and back dirties both snapshots. Check the live
    // state first when the user is holding still, before our own scroll can create damage.
    if (scrolledRows > 0 && !forceAll && !this.visualDirty && scrollbackLength === this.lastScrollbackLength) {
      renderState.updateInto(terminal.handle, this.frame);
      if (this.core.canReuseFrame(this.frame, viewportY)) return;
    }
    this.lastScrollbackLength = scrollbackLength;

    if (scrolledRows > 0) {
      // The held snapshot is of the live screen. A history view needs the requested rows instead.
      if (renderState.hasHeldFrame) renderState.releaseCachedRows();
      terminal.scrollViewportRow(Math.max(0, scrollbackLength - scrolledRows));
    }
    try {
      renderState.updateInto(terminal.handle, this.frame);
    } finally {
      if (scrolledRows > 0) terminal.scrollViewportBottom();
    }

    if (search !== this.frame.search) {
      for (let y = 0; y < this.frame.rows; y++) {
        if (search?.[y] !== this.frame.search?.[y]) this.frame.dirtyRows[y] = 1;
      }
      this.frame.search = search;
    }
    let drawn = false;
    let failure: AtlasStorageError | undefined;
    try {
      drawn = this.core.render(
        this.frame,
        {
          viewportY,
          scrollbackLength,
          scrollbarOpacity,
          hoveredHyperlinkId: this.hoveredHyperlinkId,
          hoveredLinkRange: this.hoveredLinkRange,
          cursorStyle: this.cursorStyle,
          cursorVisible: this.cursorVisible,
          ligatures: this.ligatures,
        },
        forceAll || scrolledRows > 0 || this.showedHistory ? 'all' : this.visualDirty ? 'view' : 'damage',
      );
    } catch (error) {
      if (!(error instanceof AtlasStorageError)) throw error;
      failure = error;
    } finally {
      // Painting consumed a copied SoA frame, so the shared render state can
      // immediately resnapshot the restored bottom viewport. Terminal's
      // post-render cursor and legacy row readers must never observe the
      // temporary scrolled snapshot.
      if (scrolledRows > 0) renderState.updateInto(terminal.handle, this.frame);
    }
    if (failure) {
      // Notify the owner only after restoring the live viewport. It may swap backends immediately.
      this.visualDirty = true;
      this.storageFailed(failure);
      return;
    }
    this.storageFailures = 0;
    this.visualDirty = false;
    this.showedHistory = scrolledRows > 0;
    // Context loss suspends drawing. Retain engine damage until restoration
    // instead of acknowledging a frame that never reached the surface.
    if (this.core.contextAvailable) renderState.clearDirty();
    if (drawn) return { start: 0, end: this.frame.rows - 1 };
  }

  resize(_cols: number, _rows: number): void {
    const renderGeometry = this.readGeometry();
    const nextKey = this.fontGeometryKey(renderGeometry);
    if (this.fontDirty || nextKey !== this.geometryKey) {
      this.core.setFont(this.fontFamily, this.fontSize, renderGeometry);
      this.fontDirty = false;
      this.geometryKey = nextKey;
    }
    this.core.resize(renderGeometry);
    this.visualDirty = true;
  }

  clear(): void {
    this.core.clear(this.frame.defaultBackground, this.frame.backgroundOpacity);
    this.visualDirty = true;
  }

  dispose(): void {
    const gl = this.gl;
    if (!gl) return;
    this.gl = undefined;
    this.outputFrames?.dispose();
    this.stopCursorBlink();
    this.core.dispose();
    // Retire the context after removing its loss handlers. A transferred
    // element cannot return a context or accept bitmap size assignments.
    if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
    const target = this.offscreenCanvas ?? this.canvas;
    target.width = target.height = 0;
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getMetrics(): FontMetrics {
    return { ...this.geometry.metrics };
  }

  get charWidth(): number {
    return this.geometry.metrics.width;
  }

  get charHeight(): number {
    return this.geometry.metrics.height;
  }

  setFontSize(size: number): void {
    this.fontSize = size;
    this.fontDirty = true;
  }

  setFontFamily(family: string): void {
    this.fontFamily = family;
    this.fontDirty = true;
  }

  setTheme(overrides: ITheme): boolean {
    const opacity = themeOpacity(overrides);
    if (opacity < 1 && !this.translucent) return false;
    const theme = { ...DEFAULT_THEME, ...overrides };
    this.frame.selectionForeground = packed(theme.selectionForeground);
    this.frame.selectionBackground = packed(theme.selectionBackground);
    this.frame.searchForeground = packed(theme.searchForeground);
    this.frame.searchBackground = packed(theme.searchBackground);
    this.frame.searchSelectedForeground = packed(theme.searchSelectedForeground);
    this.frame.searchSelectedBackground = packed(theme.searchSelectedBackground);
    this.frame.cursorAccent = packed(theme.cursorAccent);
    this.frame.defaultForeground = opaque(packed(theme.foreground));
    this.frame.defaultBackground = opaque(packed(theme.background));
    this.frame.backgroundOpacity = opacity;
    this.frame.cursorColor = packed(theme.cursor);
    this.visualDirty = true;
    return true;
  }

  setLigatures(sequences: LigatureSequences): void {
    if (sequences === this.ligatures) return;
    this.ligatures = sequences;
    this.visualDirty = true;
  }

  setCursorStyle(style: 'block' | 'underline' | 'bar'): void {
    if (this.cursorStyle === style) return;
    this.cursorStyle = style;
    this.visualDirty = true;
  }

  setCursorBlink(blink: boolean): void {
    if (blink === this.cursorBlink) return;
    this.cursorBlink = blink;
    if (blink) this.startCursorBlink();
    else this.stopCursorBlink();
    this.visualDirty = true;
  }

  setSelectionSource(source: SelectionSource): void {
    this.selectionSource = source;
    this.visualDirty = true;
  }

  setHoveredHyperlinkId(hyperlinkId: number): void {
    if (hyperlinkId === this.hoveredHyperlinkId) return;
    this.hoveredHyperlinkId = hyperlinkId;
    this.visualDirty = true;
  }

  setHoveredLinkRange(
    range: { startX: number; startY: number; endX: number; endY: number } | null,
  ): void {
    const old = this.hoveredLinkRange;
    if (
      old?.startX === range?.startX &&
      old?.startY === range?.startY &&
      old?.endX === range?.endX &&
      old?.endY === range?.endY
    ) {
      return;
    }
    this.hoveredLinkRange = range;
    this.visualDirty = true;
  }

  private ensureRenderState(terminal: GhosttyTerminal): RenderState {
    return terminal.renderState;
  }

  private requireTerminal(buffer: IRenderable): GhosttyTerminal {
    if (!(buffer instanceof GhosttyTerminal)) {
      throw new TypeError('GpuRenderer requires a GhosttyTerminal render source');
    }
    return buffer;
  }

  private readGeometry(): GpuRenderGeometry {
    const box = this.geometry.canvasBox();
    this.canvas.style.width = `${box.cssWidth}px`;
    this.canvas.style.height = `${box.cssHeight}px`;
    const metrics = this.geometry.metrics;
    return {
      ...box,
      cellWidth: metrics.width,
      cellHeight: metrics.height,
      baseline: metrics.baseline,
    };
  }

  private fontGeometryKey(geometry: GpuRenderGeometry): string {
    return [
      geometry.cellWidth,
      geometry.cellHeight,
      geometry.baseline,
      geometry.devicePixelRatio,
    ].join(':');
  }

  private startCursorBlink(): void {
    this.stopCursorBlink();
    this.cursorBlink = true;
    this.cursorBlinkInterval = window.setInterval(() => {
      this.cursorVisible = !this.cursorVisible;
      this.visualDirty = true;
      this.requestRender?.();
    }, 530);
  }

  private stopCursorBlink(): void {
    if (this.cursorBlinkInterval !== undefined) {
      clearInterval(this.cursorBlinkInterval);
      this.cursorBlinkInterval = undefined;
    }
    this.cursorVisible = true;
  }
}
