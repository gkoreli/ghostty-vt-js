// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/renderer.ts
// Substantially rewritten since; this file is ours and does not track that project.

import { viewportTop } from '../domain/scrollback.ts';
import { parseCssColor } from '../domain/color.ts';
import { DEFAULT_THEME, themeOpacity } from '../domain/theme.ts';
export { DEFAULT_THEME } from '../domain/theme.ts';
import { deviceSpan, type CellMetrics, type TerminalGeometry } from './geometry.ts';
/**
 * Canvas Renderer for Terminal Display
 *
 * High-performance canvas-based renderer that draws the terminal using
 * Ghostty's WASM terminal emulator. Features:
 * - Font metrics measurement with DPI scaling
 * - Full color support (256-color palette + RGB)
 * - All text styles (bold, italic, underline, strikethrough, etc.)
 * - Multiple cursor styles (block, underline, bar)
 * - Dirty line optimization for 60 FPS
 */

import type { ITheme, RendererFailure } from './interfaces.ts';
import type { ITerminalRenderer, RenderedRows } from './renderer-interface.ts';
import { rangeColumns, sameRange, type ScreenRange } from '../domain/screen-range.ts';
import { scrollbarShape, type ScrollbarShape, type SurfaceSize } from '../domain/scrollbar.ts';
import { ligatureAt, NO_LIGATURES, type LigatureRow, type LigatureSequences } from '../domain/ligatures.ts';
import type { SearchRows } from './search.ts';
import type { SelectionSource } from './renderer-interface.ts';
import { CellFlags, type GhosttyCell } from '../engine/types.ts';

type ClusterAt = (row: number, col: number) => string | undefined;

/** At most four font declarations per face and size. */
function fontVariants(size: number, family: string): string[] {
  const base = `${size}px ${family}`;
  return [base, 'bold ' + base, 'italic ' + base, 'italic bold ' + base];
}

// Interface for objects that can be rendered
export interface IRenderable {
  /**
   * Begin a render frame: re-snapshots the render state so subsequent
   * reads in this method (cursor, colors, lines, row-dirty flags) are
   * coherent with each other. Mirrors
   * `ghostty_render_state_update(state, terminal)` from `render.h`.
   *
   * Optional for backwards compatibility with consumers that don't speak
   * the frame contract; renderers should call it when present.
   */
  beginFrame?(): void;
  /**
   * End a render frame: clears global + per-row dirty flags. Mirrors
   * `ghostty_render_state_set(state, DIRTY, &NONE)` + the per-row clear walk.
   */
  endFrame?(): void;

  getLine(y: number): GhosttyCell[] | null;
  /** Paint a row immediately. The caller reuses the cells on the next row. */
  getPaintLine?(y: number, into: GhosttyCell[]): GhosttyCell[] | null;
  getScrollbackGraphemeString?(offset: number, col: number): string;
  getCursor(): { x: number; y: number; visible: boolean };
  getDimensions(): { cols: number; rows: number };
  isRowDirty(y: number): boolean;
  /** Returns true if a full redraw is needed (e.g., screen change) */
  needsFullRedraw?(): boolean;
  /**
   * @deprecated Prefer `endFrame()`. Kept so non-frame consumers can still
   * clear dirty flags explicitly.
   */
  clearDirty(): void;
  /**
   * Get the full grapheme string for a cell at (row, col).
   * For cells with grapheme_len > 0, this returns all codepoints combined.
   * For simple cells, returns the single character.
   */
  getGraphemeString?(row: number, col: number): string;
}

export interface IScrollbackProvider {
  getScrollbackLine(offset: number): GhosttyCell[] | null;
  getScrollbackLength(): number;
}

// ============================================================================
// Type Definitions
// ============================================================================

export interface RendererOptions {
  /**
   * The terminal's geometry owner (the geometry-authority design). The renderer does NOT measure the
   * font or size the canvas on its own — it reads cell metrics and the canvas
   * box from here, so there is exactly one conversion from font → cells →
   * pixels in the system.
   */
  geometry: TerminalGeometry;
  /** Request an OffscreenCanvas when acquiring WebGL2. Canvas 2D stays on the element. */
  offscreenCanvas?: boolean;
  fontSize?: number; // Default: 15
  fontFamily?: string; // Default: 'monospace'
  cursorStyle?: 'block' | 'underline' | 'bar'; // Default: 'block'
  cursorBlink?: boolean; // Default: false
  theme?: ITheme;
  devicePixelRatio?: number; // Default: window.devicePixelRatio
  /** Receives an actionable backend failure after initial selection. */
  onBackendFailure?: (failure: RendererFailure) => void;
  /** The browser took the GPU backend's context (Chromium drops the oldest past its limit). Canvas never calls it. */
  onContextLost?: () => void;
  /** Ask the owning terminal for a frame when a backend timer or context event changes the image. */
  requestRender?: () => void;
  /** The sequences drawn together for the font's ligatures (ADR-036). Default: none, one glyph per cell. */
  ligatures?: LigatureSequences;
}

export interface FontMetrics {
  width: number; // Character cell width in CSS pixels
  height: number; // Character cell height in CSS pixels
  baseline: number; // Distance from top to text baseline
}

// ============================================================================
// Default Theme
// ============================================================================

/**
 * Default font stack: locally installed Nerd Fonts first, generic monospace
 * last.
 *
 * Terminal content routinely contains Private Use Area glyphs — eza/lsd file
 * icons, powerline prompt separators (p10k, starship), devicons — that
 * generic `monospace` cannot shape; they render as tofu. Canvas `fillText`
 * falls back through the stack PER GLYPH, so listing Nerd Fonts costs nothing
 * when absent and lights up icons when any one of them is installed — which
 * on a developer box running those tools is nearly always. Cell metrics are
 * measured with the same stack (geometry.ts), so measurement and paint can't
 * disagree. Consumers with a bundled webfont can still override via
 * `fontFamily`.
 */
export const DEFAULT_FONT_FAMILY =
  "'MesloLGS NF', 'MesloLGS Nerd Font', 'JetBrainsMono Nerd Font', "
  + "'FiraCode Nerd Font', 'Hack Nerd Font', 'CaskaydiaCove Nerd Font', "
  + "'Symbols Nerd Font', ui-monospace, Menlo, Consolas, monospace";

// ============================================================================
// Helpers
// ============================================================================

/** What a color in a form we can't read compares as. The browser still draws it. */
const NO_COLOR = { r: 0, g: 0, b: 0 };

// ============================================================================
// CanvasRenderer Class
// ============================================================================

export class CanvasRenderer implements ITerminalRenderer {
  public readonly backend = 'canvas' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private fontSize: number;
  private fontFamily: string;
  private fonts: string[];
  private cursorStyle: 'block' | 'underline' | 'bar';
  private readonly requestRender?: () => void;
  private cursorBlink: boolean;
  private theme: Required<ITheme>;
  // Pre-parsed RGB form of `theme.background`, used to identify cells whose bg
  // matches the theme default — those cells skip their per-cell fillRect because
  // the line-level fill already covers them. Recomputed in `setTheme()`.
  private themeBackgroundRgb: { r: number; g: number; b: number };
  /** The background lets the page through, so what it is painted over has to go first. */
  private translucent: boolean;
  private devicePixelRatio: number;
  /** The geometry owner — sole source of cell metrics and the canvas box. */
  private readonly geometry: TerminalGeometry;
  private readonly paintCells: GhosttyCell[] = [];
  private paintedFont?: string;
  private paintedFill?: string;

  // Cursor blinking state
  private cursorVisible: boolean = true;
  private cursorBlinkInterval?: number;
  private readonly lastCursorPosition = { x: -1, y: -1, visible: false };

  // Viewport tracking (for scrolling)
  private lastViewportY: number = 0;

  // Set by whatever clears the surface (resize, clear): the next frame paints every row, as the GPU renderer's
  // restoreNeedsFrame does. Without it, a resize between frames left the screen blank until its rows changed.
  private surfaceCleared = true;

  // Whether the last frame drew the overlay scrollbar (renderScrollbar).
  private scrollbarDrawn = false;

  // The sequences drawn together for the font's ligatures (ADR-036), whether they changed since the last frame, and
  // this frame's cursor, whose cell no range holds.
  private ligatures: LigatureSequences;
  private ligaturesChanged = false;
  private joinCursor: { x: number; y: number } | null = null;

  // The selection, read once per frame (ADR-031), and what this frame needs to place it.
  private selectionSource?: SelectionSource;
  private search?: SearchRows;
  private lastSelection: ScreenRange | null = null;
  private selectedColumns: readonly [number, number] | null = null;

  // Link rendering state
  private hoveredHyperlinkId: number = 0;
  private previousHoveredHyperlinkId: number = 0;

  // Regex link hover tracking (for links without hyperlink_id)
  private hoveredLinkRange: { startX: number; startY: number; endX: number; endY: number } | null =
    null;
  private previousHoveredLinkRange: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } | null = null;

  constructor(canvas: HTMLCanvasElement, options: RendererOptions) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      throw new Error('Failed to get 2D rendering context');
    }
    this.ctx = ctx;

    // Apply options
    this.fontSize = options.fontSize ?? 15;
    this.fontFamily = options.fontFamily ?? DEFAULT_FONT_FAMILY;
    this.fonts = fontVariants(this.fontSize, this.fontFamily);
    this.geometry = options.geometry;
    this.cursorStyle = options.cursorStyle ?? 'block';
    this.requestRender = options.requestRender;
    this.cursorBlink = options.cursorBlink ?? false;
    this.ligatures = options.ligatures ?? NO_LIGATURES;
    this.theme = { ...DEFAULT_THEME, ...options.theme };
    this.themeBackgroundRgb = parseCssColor(this.theme.background) ?? NO_COLOR;
    this.translucent = themeOpacity(this.theme) < 1;
    this.devicePixelRatio = options.devicePixelRatio ?? window.devicePixelRatio ?? 1;

    // Setup cursor blinking if enabled
    if (this.cursorBlink) {
      this.startCursorBlink();
    }
  }

  // ==========================================================================
  // Font Metrics Measurement
  // ==========================================================================

  /** One geometry snapshot for every glyph, decoration and fill in a paint. */
  private metrics!: CellMetrics;


  // ==========================================================================
  // Color Conversion
  // ==========================================================================

  private lastRgb = -1;
  private lastCss = '';

  private rgbToCSS(r: number, g: number, b: number): string {
    const rgb = (r << 16) | (g << 8) | b;
    if (rgb !== this.lastRgb) {
      this.lastRgb = rgb;
      this.lastCss = `rgb(${r}, ${g}, ${b})`;
    }
    return this.lastCss;
  }

  // ==========================================================================
  // Canvas Sizing
  // ==========================================================================

  /**
   * Resize canvas to fit terminal dimensions
   */
  public resize(_cols: number, _rows: number): void {
    // The geometry owner computes both CSS layout and backing pixels. Deriving the
    // box here from the grid used to let the canvas and grid disagree.
    const box = this.geometry.canvasBox();
    this.devicePixelRatio = box.devicePixelRatio;

    // The canvas covers the WHOLE pane; the grid is painted inset within it
    // (box.gridOrigin*). Consumers just size the host 100%/100% — there is no
    // CSS margin to manage and no second background to keep in sync.
    this.canvas.style.width = `${box.cssWidth}px`;
    this.canvas.style.height = `${box.cssHeight}px`;

    // Backing store in integer device pixels (fractional values are truncated
    // by the browser, which shifts every cell after the truncation).
    this.canvas.width = box.deviceWidth;
    this.canvas.height = box.deviceHeight;

    // Base transform = dpr scale + grid origin, applied ONCE here. Every cell
    // draw call below stays in grid space (x * cellWidth) and lands in the
    // right place; nothing else in this class knows the inset exists.
    // (Setting canvas.width/height reset the context, so this is authoritative.)
    this.ctx.setTransform(
      this.devicePixelRatio, 0, 0, this.devicePixelRatio,
      Math.round(box.gridOriginX * this.devicePixelRatio),
      Math.round(box.gridOriginY * this.devicePixelRatio),
    );

    // Set text rendering properties for crisp text
    this.ctx.textBaseline = 'alphabetic';
    this.ctx.textAlign = 'left';

    // Fill the whole surface (including the inset gutter) with the theme
    // background — in surface space, so temporarily drop the grid transform.
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.fillBackground(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.restore();
    this.surfaceCleared = true;
  }

  // ==========================================================================
  // Main Rendering
  // ==========================================================================

  /**
   * Render the terminal buffer to canvas
   */
  public render(
    buffer: IRenderable,
    forceAll: boolean = false,
    viewportY: number = 0,
    scrollbackProvider?: IScrollbackProvider,
    scrollbarOpacity: number = 1,
    search?: SearchRows,
  ): RenderedRows | void {
    // Frame contract: explicit `beginFrame()` re-snapshots the render state so
    // every read below this point (cursor, dims, dirty flags, lines) sees the
    // same point in time. Mirrors `ghostty_render_state_update(state, term)`
    // (`render.h`). Falls back to a no-op for legacy IRenderable shapes.
    buffer.beginFrame?.();
    this.metrics = this.geometry.metrics;
    const cursor = buffer.getCursor();
    const dims = buffer.getDimensions();
    this.joinCursor = viewportY === 0 && cursor.visible ? cursor : null;
    const showCursor = this.joinCursor !== null && this.cursorVisible;
    // A blink hides the paint but keeps the text split. Hiding the cursor in the
    // terminal rejoins that text even if the cells and the blink phase did not change.
    const activeCursor = showCursor || this.ligatures.size ? this.joinCursor : null;
    const cursorX = activeCursor?.x ?? -1;
    const cursorY = activeCursor?.y ?? -1;
    if (this.ligaturesChanged) {
      forceAll = true;
      this.ligaturesChanged = false;
    }
    const scrollbackLength = scrollbackProvider ? scrollbackProvider.getScrollbackLength() : 0;

    // Check if buffer needs full redraw (e.g., screen change between normal/alternate)
    if (buffer.needsFullRedraw?.()) {
      forceAll = true;
    }

    // Resize if the backing store disagrees with the geometry owner's box.
    // Compared against canvasBox() — NOT re-derived from the grid — because the
    // surface covers the whole pane, not just the grid (a grid-based formula
    // here would force a resize on every frame and fight the inset design).
    const box = this.geometry.canvasBox();
    const needsResize =
      this.canvas.width !== box.deviceWidth || this.canvas.height !== box.deviceHeight;

    if (needsResize) {
      this.resize(dims.cols, dims.rows);
      forceAll = true; // Force full render after resize
    }

    // Force re-render when viewport changes (scrolling)
    if (viewportY !== this.lastViewportY) {
      forceAll = true;
      this.lastViewportY = viewportY;
    }

    // A cleared surface is painted whole: the resize above, or resize() or clear() called between frames.
    if (this.surfaceCleared) forceAll = true;

    // The overlay scrollbar lies on freshly painted cells. A frame that draws it, and the first that no longer does,
    // paints every row and the margin under it, so no row keeps an old thumb and no strip covers a cell.
    const scrollbar = scrollbackProvider && scrollbarOpacity > 0
      ? scrollbarShape(this.surfaceSize(), { rows: dims.rows, scrollback: scrollbackLength, scrolledRows: viewportY })
      : null;
    const scrollbarRepaint = scrollbar !== null || this.scrollbarDrawn;
    if (scrollbarRepaint) forceAll = true;

    let start = dims.rows;
    let end = -1;
    this.withGridClip(dims, () => {

    // Erase the previous cursor and paint its new row in the regular pass. This avoids
    // decoding a row twice and keeps selection, overflow and reported damage consistent.
    const cursorMoved =
      cursorX !== this.lastCursorPosition.x || cursorY !== this.lastCursorPosition.y;
    const repaintCursor = cursorMoved || showCursor !== this.lastCursorPosition.visible;

    // The engine's selection, once per frame. Displayed row y is screen row frameTopRow + y, on both branches of
    // the row fetch below. When the selection changed, the rows it covers now and covered last frame are redrawn.
    const selection = this.selectionSource?.current() ?? null;
    const frameTopRow = viewportTop(scrollbackLength, viewportY);
    const back = scrollbackLength - frameTopRow;
    const lineAt = (y: number) => y < back
      ? scrollbackProvider!.getScrollbackLine(frameTopRow + y)
      : buffer.getPaintLine ? buffer.getPaintLine(y - back, this.paintCells) : buffer.getLine(y - back);
    // Older renderables supply their own graphemes. Native painted cells already carry the whole cluster.
    const clusterAt = (y: number, x: number) => y < back
      ? buffer.getScrollbackGraphemeString?.(frameTopRow + y, x) ?? buffer.getGraphemeString?.(y, x)
      : buffer.getGraphemeString?.(y - back, x);
    this.paintedFont = undefined;
    const selectionRows = new Set<number>();
    if (search !== this.search) {
      for (let y = 0; y < dims.rows; y++) if (search?.[y] !== this.search?.[y]) selectionRows.add(y);
      this.search = search;
    }
    if (!sameRange(selection, this.lastSelection)) {
      for (const range of [selection, this.lastSelection]) {
        if (!range) continue;
        const first = Math.max(range.start.y - frameTopRow, 0);
        const last = Math.min(range.end.y - frameTopRow, dims.rows - 1);
        for (let row = first; row <= last; row++) selectionRows.add(row);
      }
      this.lastSelection = selection;
    }

    // Track rows with hyperlinks that need redraw when hover changes
    const hyperlinkRows = new Set<number>();
    const hyperlinkChanged = this.hoveredHyperlinkId !== this.previousHoveredHyperlinkId;
    // Compare fields directly to avoid allocating strings on the paint path.
    const a = this.hoveredLinkRange;
    const b = this.previousHoveredLinkRange;
    const linkRangeChanged =
      (a === null) !== (b === null) ||
      (a !== null && b !== null &&
        (a.startX !== b.startX || a.startY !== b.startY || a.endX !== b.endX || a.endY !== b.endY));

    if (hyperlinkChanged) {
      // Find rows containing the old or new hovered hyperlink
      // Must check the correct buffer based on viewportY (scrollback vs screen)
      for (let y = 0; y < dims.rows; y++) {
        const line = lineAt(y);
        if (line) {
          for (const cell of line) {
            if (
              cell.hyperlink_id === this.hoveredHyperlinkId ||
              cell.hyperlink_id === this.previousHoveredHyperlinkId
            ) {
              hyperlinkRows.add(y);
              break; // Found hyperlink in this row
            }
          }
        }
      }
      // Update previous state
      this.previousHoveredHyperlinkId = this.hoveredHyperlinkId;
    }

    // Track rows affected by link range changes (for regex URLs)
    if (linkRangeChanged) {
      // Add rows from old range
      if (this.previousHoveredLinkRange) {
        for (
          let y = this.previousHoveredLinkRange.startY;
          y <= this.previousHoveredLinkRange.endY;
          y++
        ) {
          hyperlinkRows.add(y);
        }
      }
      // Add rows from new range
      if (this.hoveredLinkRange) {
        for (let y = this.hoveredLinkRange.startY; y <= this.hoveredLinkRange.endY; y++) {
          hyperlinkRows.add(y);
        }
      }
      this.previousHoveredLinkRange = this.hoveredLinkRange;
    }

    // Determine which rows need rendering.
    // We also include adjacent rows (above and below) for each dirty row to handle
    // glyph overflow - tall glyphs like Devanagari vowel signs can extend into
    // adjacent rows' visual space.
    const rowsToRender = new Set<number>();
    for (let y = 0; y < dims.rows; y++) {
      // When scrolled, always force render all lines since we're showing scrollback
      const needsRender =
        viewportY > 0
          ? true
          : forceAll || buffer.isRowDirty(y) || selectionRows.has(y) || hyperlinkRows.has(y) ||
            (repaintCursor && (y === cursorY || y === this.lastCursorPosition.y));

      if (needsRender) {
        rowsToRender.add(y);
        // Include adjacent rows to handle glyph overflow
        if (y > 0) rowsToRender.add(y - 1);
        if (y < dims.rows - 1) rowsToRender.add(y + 1);
      }
    }

    // The next row can overwrite these cells. Preserve just the glyph to clip under a block cursor.
    let cursorCell: GhosttyCell | undefined;
    for (let y = 0; y < dims.rows; y++) {
      if (!rowsToRender.has(y)) {
        continue;
      }

      const line = lineAt(y);
      if (line) {
        this.selectedColumns = rangeColumns(selection, frameTopRow + y, dims.cols);
        this.renderLine(line, y, dims.cols, clusterAt);
        if (showCursor && this.cursorStyle === 'block' && y === cursor.y && line[cursor.x]) {
          cursorCell = { ...line[cursor.x] };
        }
        start = Math.min(start, y);
        end = y;
      }
    }

    if (showCursor && rowsToRender.has(cursor.y)) {
      this.renderCursor(cursor.x, cursor.y, cursorCell, clusterAt);
      start = Math.min(start, cursor.y);
      end = Math.max(end, cursor.y);
    }
    });

    if (scrollbarRepaint) this.paintMargin(dims);
    if (scrollbar) this.renderScrollbar(scrollbar, scrollbarOpacity);
    this.scrollbarDrawn = scrollbar !== null;
    this.surfaceCleared = false;

    // Update last cursor position
    this.lastCursorPosition.x = cursorX;
    this.lastCursorPosition.y = cursorY;
    this.lastCursorPosition.visible = showCursor;

    // Frame contract: `endFrame()` clears global + per-row dirty flags. Even
    // after a full redraw — without this the next snapshot would still report
    // FULL/dirty rows and we'd never trip the incremental fast path.
    if (buffer.endFrame) {
      buffer.endFrame();
    } else {
      buffer.clearDirty();
    }
    if (end >= start) return { start, end };
  }

  /** Columns `x` to `x + count` on device pixels (`deviceSpan`): every fill's horizontal extent. */
  private columns(x: number, count = 1): { start: number; size: number } {
    return deviceSpan(x, count, this.metrics.width, this.devicePixelRatio);
  }

  /** Rows `y` to `y + count` on device pixels (`deviceSpan`): every fill's vertical extent. */
  private rows(y: number, count = 1): { start: number; size: number } {
    return deviceSpan(y, count, this.metrics.height, this.devicePixelRatio);
  }

  /** Clip glyph overhang at the grid edge so it never stains the margin or scrollbar. */
  private withGridClip(dims: { cols: number; rows: number }, draw: () => void): void {
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.rect(0, 0, this.columns(0, dims.cols).size, this.rows(0, dims.rows).size);
    this.ctx.clip();
    try {
      draw();
    } finally {
      this.ctx.restore();
    }
  }

  private renderLine(line: GhosttyCell[], y: number, cols: number, clusterAt: ClusterAt): void {
    const row = this.rows(y);
    const lineWidth = this.columns(0, cols).size;

    // Fill the line with the theme background: source-over, NO clearRect.
    // The row's edges are on device pixels (`rows()`, `deviceSpan` in
    // geometry.ts), so the fill covers whole pixels and repaints them opaque.
    // On fractional edges both fills antialiased: the boundary pixel kept part
    // of what was there (faint lines after a clear), and clearRect punched
    // alpha that the next fill could not restore (seams over a colored page).
    // Nothing here may punch alpha out of the opaque surface filled at resize. A translucent background is another
    // matter (`fillBackground`).
    this.fillBackground(0, row.start, lineWidth, row.size);

    // PASS 1: Draw all cell backgrounds first
    // This ensures all backgrounds are painted before any text, allowing text
    // to "bleed" across cell boundaries without being covered by adjacent backgrounds
    // Consecutive cells share device-aligned edges. Merge only contiguous
    // runs of the same resolved fill, including a wide cell's spacer.
    let start = 0, end = 0;
    let fill: string | undefined;
    for (let x = 0; x <= line.length; x++) {
      const cell = line[x];
      if (cell?.width === 0) continue;
      const next = cell && this.cellBackground(cell, x, y);
      if (fill !== undefined && (next !== fill || x !== end)) {
        const span = this.columns(start, end - start);
        this.ctx.fillStyle = fill;
        this.ctx.fillRect(span.start, row.start, span.size, row.size);
        fill = undefined;
      }
      if (next !== undefined) {
        if (fill === undefined) start = x;
        fill = next;
        end = x + cell.width;
      }
    }

    // PASS 2: Draw all cell text and decorations
    // Now text can safely extend beyond cell boundaries (for complex scripts). A joined range (ADR-036) draws its
    // text once, at its first cell, so the browser shapes the font's ligature; its other cells draw no glyph.
    const cells = this.ligatures.size ? this.ligatureRow(line, y) : null;
    const cursor = this.joinCursor?.y === y ? this.joinCursor.x : -1;
    let joinedUntil = 0;
    this.paintedFill = undefined;
    for (let x = 0; x < line.length; x++) {
      const cell = line[x];
      if (cell.width === 0) continue; // Skip spacer cells for wide characters
      const joined = cells && x >= joinedUntil ? ligatureAt(cells, this.ligatures, x, cursor) : undefined;
      if (joined || x < joinedUntil) {
        if (joined) joinedUntil = x + joined.columns;
        this.renderCellText(cell, x, y, undefined, joined?.text ?? '');
      } else {
        const text = cell.grapheme_len > 0 ? cell.grapheme ?? clusterAt(y, x) : undefined;
        this.renderCellText(cell, x, y, undefined, text);
      }
    }
  }

  /** Narrow characters and their effective font and fill for the shared matcher. */
  private ligatureRow(line: GhosttyCell[], y: number): LigatureRow {
    return {
      length: line.length,
      codepoint: x => {
        const cell = line[x]!;
        return cell.width === 1 && !cell.grapheme_len ? cell.codepoint : 0;
      },
      style: x => {
        const style = this.textStyle(line[x]!, x, y);
        return style ? `${style.font}|${style.fill}|${style.faint}` : null;
      },
    };
  }

  /** The sequences drawn together for the font's ligatures; the next frame draws every row with them. */
  public setLigatures(sequences: LigatureSequences): void {
    if (sequences === this.ligatures) return;
    this.ligatures = sequences;
    this.ligaturesChanged = true;
  }

  /**
   * Resolve a cell's background (pass one). The default row fill is already in place.
   * Selection highlighting is integrated here to avoid z-order issues with
   * complex glyphs (like Devanagari) that extend outside their cell bounds.
   */
  private cellBackground(cell: GhosttyCell, x: number, y: number): string | undefined {
    const hit = this.search?.[y]?.[x];
    if (this.isInSelection(x)) return this.theme.selectionBackground;
    if (hit) return hit === 2 ? this.theme.searchSelectedBackground : this.theme.searchBackground;
    const inverse = cell.flags & CellFlags.INVERSE;
    const r = inverse ? cell.fg_r : cell.bg_r;
    const g = inverse ? cell.fg_g : cell.bg_g;
    const b = inverse ? cell.fg_b : cell.bg_b;
    const bg = this.themeBackgroundRgb;
    const opaque = this.translucent && (inverse || (cell.flags & CellFlags.EXPLICIT_BACKGROUND));
    if (!opaque && r === bg.r && g === bg.g && b === bg.b) return;
    return this.rgbToCSS(r, g, b);
  }

  /**
   * How a cell's text is drawn: its font, its fill (an override, the selection's foreground, or its own, inverse
   * applied) and whether it is faint; null for an invisible cell.
   */
  private textStyle(cell: GhosttyCell, x: number, y: number, colorOverride?: string): { font: string; fill: string; faint: boolean } | null {
    if (cell.flags & CellFlags.INVISIBLE) return null;
    const font = this.fonts[cell.flags & (CellFlags.BOLD | CellFlags.ITALIC)];
    let fill: string;
    if (colorOverride) {
      fill = colorOverride;
    } else if (this.isInSelection(x)) {
      fill = this.theme.selectionForeground;
    } else if (this.search?.[y]?.[x]) {
      fill = this.search[y]![x] === 2 ? this.theme.searchSelectedForeground : this.theme.searchForeground;
    } else {
      // When inverted, the foreground is the cell's background.
      const inverse = (cell.flags & CellFlags.INVERSE) !== 0;
      fill = inverse ? this.rgbToCSS(cell.bg_r, cell.bg_g, cell.bg_b) : this.rgbToCSS(cell.fg_r, cell.fg_g, cell.fg_b);
    }
    return { font, fill, faint: (cell.flags & CellFlags.FAINT) !== 0 };
  }

  /**
   * Draw a cell's text and decorations. `text` replaces the cell's own: a joined range's text at its first cell,
   * or `''` for the range's other cells, which draw only their decorations.
   */
  private renderCellText(cell: GhosttyCell, x: number, y: number, colorOverride?: string, text?: string): void {
    // An empty glyph can still carry an underline, strikethrough or link decoration.
    const ink = text !== undefined ? text !== '' : cell.codepoint !== 0 && cell.codepoint !== 32;
    if (!ink && !(cell.flags & (CellFlags.UNDERLINE | CellFlags.STRIKETHROUGH))
        && !cell.hyperlink_id && !this.hoveredLinkRange) return;

    const style = this.textStyle(cell, x, y, colorOverride);
    if (!style) return;
    const cellX = x * this.metrics.width;
    const cellY = y * this.metrics.height;
    const cellWidth = this.metrics.width * cell.width;

    if (this.paintedFill !== style.fill) this.ctx.fillStyle = this.paintedFill = style.fill;
    if (ink) {
      if (this.paintedFont !== style.font) this.ctx.font = this.paintedFont = style.font;
      if (style.faint) this.ctx.globalAlpha = 0.5;
      this.ctx.fillText(text ?? String.fromCodePoint(cell.codepoint), cellX, cellY + this.metrics.baseline);
    }

    // Reset alpha
    if (style.faint) {
      this.ctx.globalAlpha = 1.0;
    }

    // Draw underline
    if (cell.flags & CellFlags.UNDERLINE) {
      const underlineY = cellY + this.metrics.baseline + 2;
      this.ctx.strokeStyle = this.ctx.fillStyle;
      this.ctx.lineWidth = 1;
      this.ctx.beginPath();
      this.ctx.moveTo(cellX, underlineY);
      this.ctx.lineTo(cellX + cellWidth, underlineY);
      this.ctx.stroke();
    }

    // Draw strikethrough
    if (cell.flags & CellFlags.STRIKETHROUGH) {
      const strikeY = cellY + this.metrics.height / 2;
      this.ctx.strokeStyle = this.ctx.fillStyle;
      this.ctx.lineWidth = 1;
      this.ctx.beginPath();
      this.ctx.moveTo(cellX, strikeY);
      this.ctx.lineTo(cellX + cellWidth, strikeY);
      this.ctx.stroke();
    }

    // Draw hyperlink underline (for OSC8 hyperlinks)
    if (cell.hyperlink_id > 0) {
      const isHovered = cell.hyperlink_id === this.hoveredHyperlinkId;

      // Only show underline when hovered (cleaner look)
      if (isHovered) {
        const underlineY = cellY + this.metrics.baseline + 2;
        this.ctx.strokeStyle = '#4A90E2'; // Blue underline on hover
        this.ctx.lineWidth = 1;
        this.ctx.beginPath();
        this.ctx.moveTo(cellX, underlineY);
        this.ctx.lineTo(cellX + cellWidth, underlineY);
        this.ctx.stroke();
      }
    }

    // Draw regex link underline (for plain text URLs)
    if (this.hoveredLinkRange) {
      const range = this.hoveredLinkRange;
      // Check if this cell is within the hovered link range
      const isInRange =
        (y === range.startY && x >= range.startX && (y < range.endY || x <= range.endX)) ||
        (y > range.startY && y < range.endY) ||
        (y === range.endY && x <= range.endX && (y > range.startY || x >= range.startX));

      if (isInRange) {
        const underlineY = cellY + this.metrics.baseline + 2;
        this.ctx.strokeStyle = '#4A90E2'; // Blue underline on hover
        this.ctx.lineWidth = 1;
        this.ctx.beginPath();
        this.ctx.moveTo(cellX, underlineY);
        this.ctx.lineTo(cellX + cellWidth, underlineY);
        this.ctx.stroke();
      }
    }
  }

  /**
   * Render cursor
   */
  private renderCursor(x: number, y: number, cell: GhosttyCell | undefined, clusterAt: ClusterAt): void {
    const column = this.columns(x);
    const row = this.rows(y);

    this.ctx.fillStyle = this.theme.cursor;

    switch (this.cursorStyle) {
      case 'block':
        // Full cell block
        this.ctx.fillRect(column.start, row.start, column.size, row.size);
        // Re-draw character under cursor with cursorAccent color
        if (cell) {
          this.ctx.save();
          this.ctx.beginPath();
          this.ctx.rect(column.start, row.start, column.size, row.size);
          this.ctx.clip();
          this.paintedFill = undefined;
          const text = cell.grapheme_len > 0 ? cell.grapheme ?? clusterAt(y, x) : undefined;
          this.renderCellText(cell, x, y, this.theme.cursorAccent, text);
          this.ctx.restore();
        }
        break;

      case 'underline': {
        // Underline at bottom of cell
        const underlineHeight = Math.max(2, Math.floor(this.metrics.height * 0.15));
        this.ctx.fillRect(column.start, row.start + row.size - underlineHeight, column.size, underlineHeight);
        break;
      }

      case 'bar': {
        // Vertical bar at left of cell
        const barWidth = Math.max(2, Math.floor(this.metrics.width * 0.15));
        this.ctx.fillRect(column.start, row.start, barWidth, row.size);
        break;
      }
    }
  }

  // ==========================================================================
  // Cursor Blinking
  // ==========================================================================

  private startCursorBlink(): void {
    // xterm.js uses ~530ms blink interval
    this.cursorBlinkInterval = window.setInterval(() => {
      this.cursorVisible = !this.cursorVisible;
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

  // ==========================================================================
  // Public API
  // ==========================================================================

  /**
   * Update theme colors. A 2D canvas can always show the page through its background.
   */
  public setTheme(theme: ITheme): boolean {
    this.theme = { ...DEFAULT_THEME, ...theme };
    this.themeBackgroundRgb = parseCssColor(this.theme.background) ?? NO_COLOR;
    this.translucent = themeOpacity(this.theme) < 1;

    // The rim around the grid belongs to no row, so painting the rows would leave it as it was.
    this.clear();
    return true;
  }

  /**
   * Update font size
   */
  public setFontSize(size: number): void {
    this.fontSize = size;
    this.fonts = fontVariants(this.fontSize, this.fontFamily);
  }

  /**
   * Update font family
   */
  public setFontFamily(family: string): void {
    this.fontFamily = family;
    this.fonts = fontVariants(this.fontSize, this.fontFamily);
  }

  /**
   * Update cursor style
   */
  public setCursorStyle(style: 'block' | 'underline' | 'bar'): void {
    if (style !== this.cursorStyle) this.surfaceCleared = true;
    this.cursorStyle = style;
  }

  /**
   * Enable/disable cursor blinking
   */
  public setCursorBlink(enabled: boolean): void {
    if (enabled !== this.cursorBlink) this.surfaceCleared = true;
    if (enabled && !this.cursorBlink) {
      this.cursorBlink = true;
      this.startCursorBlink();
    } else if (!enabled && this.cursorBlink) {
      this.cursorBlink = false;
      this.stopCursorBlink();
    }
  }

  /**
   * Get current font metrics
   */

  /** The surface's size in CSS pixels, which the overlay scrollbar is laid out on. */
  private surfaceSize(): SurfaceSize {
    return { width: this.canvas.width / this.devicePixelRatio, height: this.canvas.height / this.devicePixelRatio };
  }

  /**
   * Fill the surface outside the grid with the background: the margin the overlay scrollbar also lies on, which no
   * row repaints. In grid space (the base transform), the surface's rectangle less the grid's, whose edges are on
   * device pixels (`columns`, `rows`), so the fill meets the cells without a seam.
   */
  private paintMargin(dims: { cols: number; rows: number }): void {
    const box = this.geometry.canvasBox();
    const dpr = this.devicePixelRatio;
    const ctx = this.ctx;
    ctx.save();
    const surface = [-Math.round(box.gridOriginX * dpr) / dpr, -Math.round(box.gridOriginY * dpr) / dpr, this.canvas.width / dpr, this.canvas.height / dpr] as const;
    ctx.beginPath();
    ctx.rect(...surface);
    ctx.rect(0, 0, this.columns(0, dims.cols).size, this.rows(0, dims.rows).size);
    ctx.clip('evenodd');
    this.fillBackground(...surface);
    ctx.restore();
  }

  /** Cover a box, whose edges are on device pixels, with the theme's background and nothing else. */
  private fillBackground(x: number, y: number, width: number, height: number): void {
    if (this.translucent) this.ctx.clearRect(x, y, width, height);
    this.ctx.fillStyle = this.theme.background;
    this.ctx.fillRect(x, y, width, height);
  }

  /**
   * Draw the overlay scrollbar (`src/domain/scrollbar.ts`) over the painted cells, in surface space: it belongs to the
   * pane's right edge, not to the grid. `opacity` is the overlay's fade.
   */
  private renderScrollbar(shape: ScrollbarShape, opacity: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.devicePixelRatio, 0, 0, this.devicePixelRatio, 0, 0);
    for (const [box, alpha] of [[shape.track, shape.trackAlpha], [shape.thumb, shape.thumbAlpha]] as const) {
      ctx.fillStyle = `rgba(128, 128, 128, ${alpha * opacity})`;
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
    ctx.restore();
  }
  public getMetrics(): FontMetrics {
    return { ...this.geometry.metrics };
  }

  /** The canvas element. */
  public getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  /** Where the selection is read each frame. */
  public setSelectionSource(source: SelectionSource): void {
    this.selectionSource = source;
  }

  /**
   * Check if a cell at (x, y) is within the current selection.
   * Uses cached selection coordinates for performance.
   */
  private isInSelection(x: number): boolean {
    const columns = this.selectedColumns;
    return columns !== null && x >= columns[0] && x <= columns[1];
  }

  /**
   * Set the currently hovered hyperlink ID for rendering underlines
   */
  public setHoveredHyperlinkId(hyperlinkId: number): void {
    this.hoveredHyperlinkId = hyperlinkId;
  }

  /**
   * Set the currently hovered link range for rendering underlines (for regex-detected URLs)
   * Pass null to clear the hover state
   */
  public setHoveredLinkRange(
    range: {
      startX: number;
      startY: number;
      endX: number;
      endY: number;
    } | null
  ): void {
    this.hoveredLinkRange = range;
  }

  /**
   * Get character cell width (for coordinate conversion)
   */
  public get charWidth(): number {
    return this.geometry.metrics.width;
  }

  /**
   * Get character cell height (for coordinate conversion)
   */
  public get charHeight(): number {
    return this.geometry.metrics.height;
  }

  /**
   * Clear entire canvas
   */
  public clear(): void {
    // Whole-surface operation → surface space, not grid space.
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.fillBackground(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.restore();
    this.surfaceCleared = true;
  }

  /**
   * Cleanup resources
   */
  public dispose(): void {
    this.paintCells.length = 0;
    this.selectionSource = this.search = undefined;
    this.stopCursorBlink();
  }
}
