/**
 * Shared rendering contract.
 *
 * `Terminal` schedules frames and owns the surface. The default entry tries
 * WebGL2 first and falls back to Canvas 2D. The `/canvas` entry supplies
 * only the 2D renderer. Both consume the same terminal state and geometry.
 *
 * Contract notes for implementers:
 * - The canvas SURFACE covers the whole host pane; the cell grid sits inset
 *   within it at `geometry.canvasBox().gridOrigin*`. All grid-space drawing
 *   must be clipped to the grid rect (glyph overhang otherwise ghosts in the
 *   gutter — see `CanvasRenderer.withGridClip`).
 * - The geometry owner (`TerminalGeometry`) is the single authority for cell
 *   metrics and the canvas box. Renderers read from it; they never measure or
 *   derive sizes themselves.
 * - Frames run on demand. A backend with its own invalidations (cursor blink,
 *   restored context) calls requestRender. Dirty tracking remains per backend.
 */
import type { TerminalRendererBackend } from './interfaces.ts';
import type { GhosttyCell } from '../engine/types.ts';
import type { ITheme } from '../domain/theme.ts';
import type { FontMetrics, IRenderable, IScrollbackProvider } from './renderer.ts';
import type { SearchRows } from './search.ts';
import type { ScreenRange } from '../domain/screen-range.ts';
import type { LigatureSequences } from '../domain/ligatures.ts';

/** Where a renderer reads the selection, once per frame: the engine's, in screen coordinates (ADR-031). */
export interface SelectionSource {
  current(): ScreenRange | null;
}

/** Inclusive viewport rows touched by a paint. A skipped paint has no range. */
export interface RenderedRows { start: number; end: number }

/** Only a completed output drain can use a different clock from ordinary UI updates. */
export type FrameRequest = 'queued' | 'parsed' | 'changed';
export interface OutputFrames {
  /** True when the renderer can serve this request without a window callback. */
  request(reason: FrameRequest, submit: FrameRequestCallback): boolean;
  /** Remember a submission on either clock to coalesce subsequent output. */
  submitted(): void;
}

export interface ITerminalRenderer {
  /** Actual backend after preference resolution and fallback. */
  readonly backend: TerminalRendererBackend;
  /** The WebGL2 backing surface when the element is a placeholder. The renderer owns its size and context. */
  readonly offscreenCanvas?: OffscreenCanvas;
  /** @internal Optional presentation clock. The terminal still owns parsing, holds and drawing. */
  readonly outputFrames?: OutputFrames;

  /** Submit a frame and report its damage, if any. */
  render(
    buffer: IRenderable,
    forceAll?: boolean,
    viewportY?: number,
    scrollbackProvider?: IScrollbackProvider,
    scrollbarOpacity?: number,
    search?: SearchRows,
  ): RenderedRows | void;

  /** Adopt the geometry owner's current canvas box (surface + grid origin). */
  resize(cols: number, rows: number): void;

  /** Fill the whole surface with the theme background. */
  clear(): void;

  /** Release all resources (GPU contexts, atlases, intervals, listeners). */
  dispose(): void;

  /**
   * The canvas element displayed in the page. Collaborators (selection, input)
   * position against it; they never draw on it.
   */
  getCanvas(): HTMLCanvasElement;

  // ── Font & metrics (read from the geometry owner, exposed for consumers) ──
  getMetrics(): FontMetrics;
  readonly charWidth: number;
  readonly charHeight: number;
  setFontSize(size: number): void;
  setFontFamily(family: string): void;

  /**
   * Draw with other colors from the next full frame on. False when this backend cannot: a canvas that was made opaque
   * stays so. The terminal then makes a new one.
   */
  setTheme(theme: ITheme): boolean;

  // ── Cursor presentation ──
  setCursorStyle(style: 'block' | 'underline' | 'bar'): void;
  setCursorBlink(blink: boolean): void;

  /** The sequences drawn together for the font's ligatures (ADR-036); the next frame draws every row with them. */
  setLigatures(sequences: LigatureSequences): void;

  // ── Collaborators that influence painting ──
  setSelectionSource(source: SelectionSource): void;
  setHoveredHyperlinkId(hyperlinkId: number): void;
  setHoveredLinkRange(range: { startX: number; startY: number; endX: number; endY: number } | null): void;
}

/** Re-exported so backends share the cell vocabulary without importing the 2D impl. */
export type { GhosttyCell };
