// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/renderer.ts
// Substantially rewritten since; this file is ours and does not track that project.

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
import type { ITerminalRenderer } from './renderer-interface.ts';
import { rangeColumns, sameRange, type ScreenRange } from '../domain/screen-range.ts';
import { scrollbarShape, type ScrollbarShape, type SurfaceSize } from '../domain/scrollbar.ts';
import { ligatureRanges, NO_LIGATURES, type LigatureCell, type LigatureRange, type LigatureSequences } from '../domain/ligatures.ts';
import type { SelectionSource } from './renderer-interface.ts';
import type { GhosttyCell, ILink } from './types.ts';
import { CellFlags } from './types.ts';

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

export const DEFAULT_THEME: Required<ITheme> = {
  foreground: '#d4d4d4',
  // Black, matching the wasm terminal's own built-in default. This constant is
  // pushed INTO the wasm terminal (one authority for 'default background', so
  // grid and gutter can never disagree) — keeping it identical to what the
  // engine would choose alone means adopting the resolved default is not a
  // visual change for anyone.
  background: '#000000',
  cursor: '#ffffff',
  cursorAccent: '#000000',
  // Selection colors: solid colors that replace cell bg/fg when selected
  // Using Ghostty's approach: selection bg = default fg, selection fg = default bg
  selectionBackground: '#d4d4d4',
  selectionForeground: '#000000',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#ffffff',
};

// ============================================================================
// Helpers
// ============================================================================

/**
 * Parse a CSS color string (`#rgb`, `#rrggbb`, or `rgb(r, g, b)`) into 0–255
 * RGB channels. Used to compare cell colors against the theme background so we
 * can skip per-cell fills for cells matching the default. Returns `{0,0,0}` if
 * the input is unrecognized — defensive: theme strings are well-controlled.
 */
function parseCssColorToRgb(color: string): { r: number; g: number; b: number } {
  if (color.startsWith('#')) {
    let hex = color.slice(1);
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    const v = Number.parseInt(hex, 16);
    if (Number.isNaN(v)) return { r: 0, g: 0, b: 0 };
    return { r: (v >> 16) & 0xff, g: (v >> 8) & 0xff, b: v & 0xff };
  }
  const m = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (m) {
    return {
      r: Number.parseInt(m[1], 10),
      g: Number.parseInt(m[2], 10),
      b: Number.parseInt(m[3], 10),
    };
  }
  return { r: 0, g: 0, b: 0 };
}

// ============================================================================
// CanvasRenderer Class
// ============================================================================

export class CanvasRenderer implements ITerminalRenderer {
  public readonly backend = 'canvas' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private fontSize: number;
  private fontFamily: string;
  private cursorStyle: 'block' | 'underline' | 'bar';
  private cursorBlink: boolean;
  private theme: Required<ITheme>;
  // Pre-parsed RGB form of `theme.background`, used to identify cells whose bg
  // matches the theme default — those cells skip their per-cell fillRect because
  // the line-level fill already covers them. Recomputed in `setTheme()`.
  private themeBackgroundRgb: { r: number; g: number; b: number };
  private devicePixelRatio: number;
  /** The geometry owner — sole source of cell metrics and the canvas box. */
  private readonly geometry: TerminalGeometry;
  private palette: string[];

  // Cursor blinking state
  private cursorVisible: boolean = true;
  private cursorBlinkInterval?: number;
  private lastCursorPosition: { x: number; y: number } = { x: 0, y: 0 };

  // Viewport tracking (for scrolling)
  private lastViewportY: number = 0;

  // Set by whatever clears the surface (resize, clear): the next frame paints every row, as the GPU renderer's
  // restoreNeedsFrame does. Without it, a resize between frames left the screen blank until its rows changed.
  private surfaceCleared = true;

  // Whether the last frame drew the overlay scrollbar (renderScrollbar).
  private scrollbarDrawn = false;

  // Current buffer being rendered (for grapheme lookups)
  private currentBuffer: IRenderable | null = null;

  // The sequences drawn together for the font's ligatures (ADR-036), whether they changed since the last frame, and
  // this frame's cursor, whose cell no range holds.
  private ligatures: LigatureSequences;
  private ligaturesChanged = false;
  private joinCursor: { x: number; y: number } | null = null;

  // The selection, read once per frame (ADR-031), and what this frame needs to place it.
  private selectionSource?: SelectionSource;
  private frameSelection: ScreenRange | null = null;
  private lastSelection: ScreenRange | null = null;
  /** The screen row of the first displayed row: scrollback length minus the rows scrolled back. */
  private frameTopRow = 0;
  private frameColumns = 0;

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
    this.geometry = options.geometry;
    this.cursorStyle = options.cursorStyle ?? 'block';
    this.cursorBlink = options.cursorBlink ?? false;
    this.ligatures = options.ligatures ?? NO_LIGATURES;
    this.theme = { ...DEFAULT_THEME, ...options.theme };
    this.themeBackgroundRgb = parseCssColorToRgb(this.theme.background);
    this.devicePixelRatio = options.devicePixelRatio ?? window.devicePixelRatio ?? 1;

    // Build color palette (16 ANSI colors)
    this.palette = [
      this.theme.black,
      this.theme.red,
      this.theme.green,
      this.theme.yellow,
      this.theme.blue,
      this.theme.magenta,
      this.theme.cyan,
      this.theme.white,
      this.theme.brightBlack,
      this.theme.brightRed,
      this.theme.brightGreen,
      this.theme.brightYellow,
      this.theme.brightBlue,
      this.theme.brightMagenta,
      this.theme.brightCyan,
      this.theme.brightWhite,
    ];

    // Measure font metrics

    // Setup cursor blinking if enabled
    if (this.cursorBlink) {
      this.startCursorBlink();
    }
  }

  // ==========================================================================
  // Font Metrics Measurement
  // ==========================================================================

  /** Cell metrics, read from the geometry owner (never measured here). */
  private get metrics(): CellMetrics {
    return this.geometry.metrics;
  }


  // ==========================================================================
  // Color Conversion
  // ==========================================================================

  private rgbToCSS(r: number, g: number, b: number): string {
    return `rgb(${r}, ${g}, ${b})`;
  }

  // ==========================================================================
  // Canvas Sizing
  // ==========================================================================

  /**
   * Resize canvas to fit terminal dimensions
   */
  public resize(cols: number, rows: number): void {
    // The canvas box is computed once, by the geometry owner (the geometry-authority design): CSS px
    // for layout, integer device px for the backing store. `cols`/`rows` are
    // accepted for the dirty-tracking comparison below but the box is NOT
    // re-derived here — that duplicate derivation is what let the canvas and
    // the grid disagree.
    const box = this.geometry.canvasBox();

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
    this.ctx.fillStyle = this.theme.background;
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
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
    scrollbarOpacity: number = 1
  ): void {
    // Store buffer reference for grapheme lookups in renderCell
    this.currentBuffer = buffer;

    // Frame contract: explicit `beginFrame()` re-snapshots the render state so
    // every read below this point (cursor, dims, dirty flags, lines) sees the
    // same point in time. Mirrors `ghostty_render_state_update(state, term)`
    // (`render.h`). Falls back to a no-op for legacy IRenderable shapes.
    buffer.beginFrame?.();
    const cursor = buffer.getCursor();
    const dims = buffer.getDimensions();
    this.joinCursor = viewportY === 0 && cursor.visible ? cursor : null;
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

    this.withGridClip(dims, () => {

    // Check if cursor position changed or if blinking (need to redraw cursor line)
    const cursorMoved =
      cursor.x !== this.lastCursorPosition.x || cursor.y !== this.lastCursorPosition.y;
    if (cursorMoved || this.cursorBlink) {
      // Mark cursor lines as needing redraw
      if (!forceAll && !buffer.isRowDirty(cursor.y)) {
        // Need to redraw cursor line
        const line = buffer.getLine(cursor.y);
        if (line) {
          this.renderLine(line, cursor.y, dims.cols);
        }
      }
      if (cursorMoved && this.lastCursorPosition.y !== cursor.y) {
        // Also redraw old cursor line if cursor moved to different line
        if (!forceAll && !buffer.isRowDirty(this.lastCursorPosition.y)) {
          const line = buffer.getLine(this.lastCursorPosition.y);
          if (line) {
            this.renderLine(line, this.lastCursorPosition.y, dims.cols);
          }
        }
      }
    }

    // The engine's selection, once per frame. Displayed row y is screen row frameTopRow + y, on both branches of
    // the row fetch below. When the selection changed, the rows it covers now and covered last frame are redrawn.
    const selection = this.selectionSource?.current() ?? null;
    this.frameSelection = selection;
    this.frameTopRow = scrollbackLength - Math.floor(viewportY);
    this.frameColumns = dims.cols;
    const selectionRows = new Set<number>();
    if (!sameRange(selection, this.lastSelection)) {
      for (const range of [selection, this.lastSelection]) {
        if (!range) continue;
        const first = Math.max(range.start.y - this.frameTopRow, 0);
        const last = Math.min(range.end.y - this.frameTopRow, dims.rows - 1);
        for (let row = first; row <= last; row++) selectionRows.add(row);
      }
      this.lastSelection = selection;
    }

    // Track rows with hyperlinks that need redraw when hover changes
    const hyperlinkRows = new Set<number>();
    const hyperlinkChanged = this.hoveredHyperlinkId !== this.previousHoveredHyperlinkId;
    // Field comparison, not JSON.stringify — this runs at 60fps and
    // stringifying two objects per frame is pure allocation churn.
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
        let line: GhosttyCell[] | null = null;

        // Same logic as rendering: fetch from scrollback or screen
        if (viewportY > 0) {
          if (y < viewportY && scrollbackProvider) {
            // This row is from scrollback
            // Floor viewportY for array access (handles fractional values during smooth scroll)
            const scrollbackOffset = scrollbackLength - Math.floor(viewportY) + y;
            line = scrollbackProvider.getScrollbackLine(scrollbackOffset);
          } else {
            // This row is from visible screen
            const screenRow = y - Math.floor(viewportY);
            line = buffer.getLine(screenRow);
          }
        } else {
          // At bottom - fetch from visible screen
          line = buffer.getLine(y);
        }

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

    // Track if anything was actually rendered
    let anyLinesRendered = false;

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
          : forceAll || buffer.isRowDirty(y) || selectionRows.has(y) || hyperlinkRows.has(y);

      if (needsRender) {
        rowsToRender.add(y);
        // Include adjacent rows to handle glyph overflow
        if (y > 0) rowsToRender.add(y - 1);
        if (y < dims.rows - 1) rowsToRender.add(y + 1);
      }
    }

    // Render each line
    for (let y = 0; y < dims.rows; y++) {
      if (!rowsToRender.has(y)) {
        continue;
      }

      anyLinesRendered = true;

      // Fetch line from scrollback or visible screen
      let line: GhosttyCell[] | null = null;
      if (viewportY > 0) {
        // Scrolled up - need to fetch from scrollback + visible screen
        // When scrolled up N lines, we want to show:
        // - Scrollback lines (from the end) + visible screen lines

        // Check if this row should come from scrollback or visible screen
        if (y < viewportY && scrollbackProvider) {
          // This row is from scrollback (upper part of viewport)
          // Get from end of scrollback buffer
          // Floor viewportY for array access (handles fractional values during smooth scroll)
          const scrollbackOffset = scrollbackLength - Math.floor(viewportY) + y;
          line = scrollbackProvider.getScrollbackLine(scrollbackOffset);
        } else {
          // This row is from visible screen (lower part of viewport)
          const screenRow = viewportY > 0 ? y - Math.floor(viewportY) : y;
          line = buffer.getLine(screenRow);
        }
      } else {
        // At bottom - fetch from visible screen
        line = buffer.getLine(y);
      }

      if (line) {
        this.renderLine(line, y, dims.cols);
      }
    }

    // Selection highlighting is now integrated into renderCellBackground/renderCellText
    // No separate overlay pass needed - this fixes z-order issues with complex glyphs

    // Link underlines are drawn during cell rendering (see renderCell)

    // Render cursor (only if we're at the bottom, not scrolled)
    if (viewportY === 0 && cursor.visible && this.cursorVisible) {
      this.renderCursor(cursor.x, cursor.y);
    }
    });

    if (scrollbarRepaint) this.paintMargin(dims);
    if (scrollbar) this.renderScrollbar(scrollbar, scrollbarOpacity);
    this.scrollbarDrawn = scrollbar !== null;
    this.surfaceCleared = false;

    // Update last cursor position
    this.lastCursorPosition = { x: cursor.x, y: cursor.y };

    // Frame contract: `endFrame()` clears global + per-row dirty flags. Even
    // after a full redraw — without this the next snapshot would still report
    // FULL/dirty rows and we'd never trip the incremental fast path.
    if (buffer.endFrame) {
      buffer.endFrame();
    } else {
      buffer.clearDirty();
    }
  }

  /**
   * Render a single line using two-pass approach:
   * 1. First pass: Draw all cell backgrounds
   * 2. Second pass: Draw all cell text and decorations
   *
   * This two-pass approach is necessary for proper rendering of complex scripts
   * like Devanagari where diacritics (like vowel sign ि) can extend LEFT of the
   * base character into the previous cell's visual area. If we draw backgrounds
   * and text in a single pass (cell by cell), the background of cell N would
   * cover any left-extending portions of graphemes from cell N-1.
   */
  /**
   * Run `draw` with the context clipped to the grid rect (grid space).
   *
   * Glyphs legitimately overhang their cells (antialiasing, italic overhang,
   * tall scripts). Inside the grid the adjacent-row redraw convention repaints
   * that spill, but at the grid's outer edge there is no adjacent row — the
   * spill lands in the gutter where nothing ever repaints it: permanent ghost
   * specks along the inset boundary. The old grid-sized canvas clipped these
   * by construction; the pane-sized surface must do it explicitly.
   *
   * Surface-space drawing (background fill, the scrollbar, which lives in the
   * gutter) must run OUTSIDE this bracket or it would be clipped away.
   */
  /** Columns `x` to `x + count` on device pixels (`deviceSpan`): every fill's horizontal extent. */
  private columns(x: number, count = 1): { start: number; size: number } {
    return deviceSpan(x, count, this.metrics.width, this.devicePixelRatio);
  }

  /** Rows `y` to `y + count` on device pixels (`deviceSpan`): every fill's vertical extent. */
  private rows(y: number, count = 1): { start: number; size: number } {
    return deviceSpan(y, count, this.metrics.height, this.devicePixelRatio);
  }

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

  private renderLine(line: GhosttyCell[], y: number, cols: number): void {
    const row = this.rows(y);
    const lineWidth = this.columns(0, cols).size;

    // Fill the line with the theme background: source-over, NO clearRect.
    // The row's edges are on device pixels (`rows()`, `deviceSpan` in
    // geometry.ts), so the fill covers whole pixels and repaints them opaque.
    // On fractional edges both fills antialiased: the boundary pixel kept part
    // of what was there (faint lines after a clear), and clearRect punched
    // alpha that the next fill could not restore (seams over a colored page).
    // Nothing here may punch alpha out of the opaque surface filled at resize.
    this.ctx.fillStyle = this.theme.background;
    this.ctx.fillRect(0, row.start, lineWidth, row.size);

    // PASS 1: Draw all cell backgrounds first
    // This ensures all backgrounds are painted before any text, allowing text
    // to "bleed" across cell boundaries without being covered by adjacent backgrounds
    for (let x = 0; x < line.length; x++) {
      const cell = line[x];
      if (cell.width === 0) continue; // Skip spacer cells for wide characters
      this.renderCellBackground(cell, x, y);
    }

    // PASS 2: Draw all cell text and decorations
    // Now text can safely extend beyond cell boundaries (for complex scripts). A joined range (ADR-036) draws its
    // text once, at its first cell, so the browser shapes the font's ligature; its other cells draw no glyph.
    const ranges = this.lineLigatures(line, y);
    let nextRange = 0;
    for (let x = 0; x < line.length; x++) {
      const cell = line[x];
      if (cell.width === 0) continue; // Skip spacer cells for wide characters
      const range = ranges[nextRange];
      if (range !== undefined && x >= range[0]) {
        this.renderCellText(cell, x, y, undefined, x === range[0] ? this.joinedText(line, range) : '');
        if (x === range[1] - 1) nextRange++;
      } else {
        this.renderCellText(cell, x, y);
      }
    }
  }

  /** The ranges of a line drawn together: by character and by how the text is drawn (font and fill). */
  private lineLigatures(line: GhosttyCell[], y: number): readonly LigatureRange[] {
    const sequences = this.ligatures;
    if (sequences.byFirst.size === 0) return [];
    const plain = (cell: GhosttyCell) => cell.width === 1 && cell.grapheme_len === 0 && cell.codepoint !== 0;
    if (!line.some((cell) => plain(cell) && sequences.byFirst.has(String.fromCodePoint(cell.codepoint)))) return [];
    const cells: LigatureCell[] = line.map((cell, x) => {
      const style = plain(cell) && sequences.characters.has(String.fromCodePoint(cell.codepoint)) ? this.textStyle(cell, x, y) : null;
      return style ? { text: String.fromCodePoint(cell.codepoint), style: `${style.font}|${style.fill}|${style.faint}` } : { text: '', style: -1 };
    });
    const cursor = this.joinCursor;
    return ligatureRanges(cells, sequences, cursor && cursor.y === y ? cursor.x : null);
  }

  private joinedText(line: GhosttyCell[], range: LigatureRange): string {
    let text = '';
    for (let x = range[0]; x < range[1]; x++) text += String.fromCodePoint(line[x]!.codepoint);
    return text;
  }

  /** The sequences drawn together for the font's ligatures; the next frame draws every row with them. */
  public setLigatures(sequences: LigatureSequences): void {
    if (sequences === this.ligatures) return;
    this.ligatures = sequences;
    this.ligaturesChanged = true;
  }

  /**
   * Render a cell's background only (Pass 1 of two-pass rendering)
   * Selection highlighting is integrated here to avoid z-order issues with
   * complex glyphs (like Devanagari) that extend outside their cell bounds.
   */
  private renderCellBackground(cell: GhosttyCell, x: number, y: number): void {
    const column = this.columns(x, cell.width);
    const row = this.rows(y);

    // Check if this cell is selected
    const isSelected = this.isInSelection(x, y);

    if (isSelected) {
      // Draw selection background (solid color, not overlay)
      this.ctx.fillStyle = this.theme.selectionBackground;
      this.ctx.fillRect(column.start, row.start, column.size, row.size);
      return; // Selection background replaces cell background
    }

    // Extract background color and handle inverse
    let bg_r = cell.bg_r,
      bg_g = cell.bg_g,
      bg_b = cell.bg_b;

    if (cell.flags & CellFlags.INVERSE) {
      // When inverted, background becomes foreground
      bg_r = cell.fg_r;
      bg_g = cell.fg_g;
      bg_b = cell.fg_b;
    }

    // Skip the per-cell fill when the cell already matches the theme bg —
    // the line-level theme background drawn earlier covers it. We compare
    // against the parsed theme bg (`themeBgRgb`) rather than hardcoded
    // `0,0,0`, so this works for both light and dark themes.
    const themeBgRgb = this.themeBackgroundRgb;
    const isDefaultBg = bg_r === themeBgRgb.r && bg_g === themeBgRgb.g && bg_b === themeBgRgb.b;
    if (!isDefaultBg) {
      this.ctx.fillStyle = this.rgbToCSS(bg_r, bg_g, bg_b);
      this.ctx.fillRect(column.start, row.start, column.size, row.size);
    }
  }

  /**
   * Render a cell's text and decorations (Pass 2 of two-pass rendering)
   * Selection foreground color is applied here to match the selection background.
   */
  /**
   * How a cell's text is drawn: its font, its fill (an override, the selection's foreground, or its own, inverse
   * applied) and whether it is faint; null for an invisible cell.
   */
  private textStyle(cell: GhosttyCell, x: number, y: number, colorOverride?: string): { font: string; fill: string; faint: boolean } | null {
    if (cell.flags & CellFlags.INVISIBLE) return null;
    let fontStyle = '';
    if (cell.flags & CellFlags.ITALIC) fontStyle += 'italic ';
    if (cell.flags & CellFlags.BOLD) fontStyle += 'bold ';
    let fill: string;
    if (colorOverride) {
      fill = colorOverride;
    } else if (this.isInSelection(x, y)) {
      fill = this.theme.selectionForeground;
    } else {
      // When inverted, the foreground is the cell's background.
      const inverse = (cell.flags & CellFlags.INVERSE) !== 0;
      fill = inverse ? this.rgbToCSS(cell.bg_r, cell.bg_g, cell.bg_b) : this.rgbToCSS(cell.fg_r, cell.fg_g, cell.fg_b);
    }
    return { font: `${fontStyle}${this.fontSize}px ${this.fontFamily}`, fill, faint: (cell.flags & CellFlags.FAINT) !== 0 };
  }

  /**
   * Draw a cell's text and decorations. `text` replaces the cell's own: a joined range's text at its first cell,
   * or `''` for the range's other cells, which draw only their decorations.
   */
  private renderCellText(cell: GhosttyCell, x: number, y: number, colorOverride?: string, text?: string): void {
    const cellX = x * this.metrics.width;
    const cellY = y * this.metrics.height;
    const cellWidth = this.metrics.width * cell.width;

    const style = this.textStyle(cell, x, y, colorOverride);
    if (!style) return;
    this.ctx.font = style.font;
    this.ctx.fillStyle = style.fill;
    if (style.faint) this.ctx.globalAlpha = 0.5;

    // Draw text
    const textX = cellX;
    const textY = cellY + this.metrics.baseline;

    // Get the character to render - use grapheme lookup for complex scripts
    let char: string;
    if (text !== undefined) {
      char = text;
    } else if (cell.grapheme_len > 0 && this.currentBuffer?.getGraphemeString) {
      // Cell has additional codepoints - get full grapheme cluster
      char = this.currentBuffer.getGraphemeString(y, x);
    } else {
      // Simple cell - single codepoint
      char = String.fromCodePoint(cell.codepoint || 32); // Default to space if null
    }
    if (char !== '') this.ctx.fillText(char, textX, textY);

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
  private renderCursor(x: number, y: number): void {
    const column = this.columns(x);
    const row = this.rows(y);

    this.ctx.fillStyle = this.theme.cursor;

    switch (this.cursorStyle) {
      case 'block':
        // Full cell block
        this.ctx.fillRect(column.start, row.start, column.size, row.size);
        // Re-draw character under cursor with cursorAccent color
        {
          const line = this.currentBuffer?.getLine(y);
          if (line?.[x]) {
            this.ctx.save();
            this.ctx.beginPath();
            this.ctx.rect(column.start, row.start, column.size, row.size);
            this.ctx.clip();
            this.renderCellText(line[x], x, y, this.theme.cursorAccent);
            this.ctx.restore();
          }
        }
        break;

      case 'underline':
        // Underline at bottom of cell
        const underlineHeight = Math.max(2, Math.floor(this.metrics.height * 0.15));
        this.ctx.fillRect(column.start, row.start + row.size - underlineHeight, column.size, underlineHeight);
        break;

      case 'bar':
        // Vertical bar at left of cell
        const barWidth = Math.max(2, Math.floor(this.metrics.width * 0.15));
        this.ctx.fillRect(column.start, row.start, barWidth, row.size);
        break;
    }
  }

  // ==========================================================================
  // Cursor Blinking
  // ==========================================================================

  private startCursorBlink(): void {
    // xterm.js uses ~530ms blink interval
    this.cursorBlinkInterval = window.setInterval(() => {
      this.cursorVisible = !this.cursorVisible;
      // Note: Render loop should redraw cursor line automatically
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
   * Update theme colors
   */
  public setTheme(theme: ITheme): void {
    this.theme = { ...DEFAULT_THEME, ...theme };
    this.themeBackgroundRgb = parseCssColorToRgb(this.theme.background);

    // Rebuild palette
    this.palette = [
      this.theme.black,
      this.theme.red,
      this.theme.green,
      this.theme.yellow,
      this.theme.blue,
      this.theme.magenta,
      this.theme.cyan,
      this.theme.white,
      this.theme.brightBlack,
      this.theme.brightRed,
      this.theme.brightGreen,
      this.theme.brightYellow,
      this.theme.brightBlue,
      this.theme.brightMagenta,
      this.theme.brightCyan,
      this.theme.brightWhite,
    ];
  }

  /**
   * Update font size
   */
  public setFontSize(size: number): void {
    this.fontSize = size;
  }

  /**
   * Update font family
   */
  public setFontFamily(family: string): void {
    this.fontFamily = family;
  }

  /**
   * Update cursor style
   */
  public setCursorStyle(style: 'block' | 'underline' | 'bar'): void {
    this.cursorStyle = style;
  }

  /**
   * Enable/disable cursor blinking
   */
  public setCursorBlink(enabled: boolean): void {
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
    ctx.fillStyle = this.theme.background;
    ctx.beginPath();
    ctx.rect(-Math.round(box.gridOriginX * dpr) / dpr, -Math.round(box.gridOriginY * dpr) / dpr, this.canvas.width / dpr, this.canvas.height / dpr);
    ctx.rect(0, 0, this.columns(0, dims.cols).size, this.rows(0, dims.rows).size);
    ctx.fill('evenodd');
    ctx.restore();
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
    return { ...this.metrics };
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
  private isInSelection(x: number, y: number): boolean {
    const columns = rangeColumns(this.frameSelection, this.frameTopRow + y, this.frameColumns);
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
    return this.metrics.width;
  }

  /**
   * Get character cell height (for coordinate conversion)
   */
  public get charHeight(): number {
    return this.metrics.height;
  }

  /**
   * Clear entire canvas
   */
  public clear(): void {
    // Whole-surface operation → surface space, not grid space.
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    // clearRect first because fillRect composites rather than replaces,
    // so transparent/translucent backgrounds wouldn't clear previous content.
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.fillStyle = this.theme.background;
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.restore();
    this.surfaceCleared = true;
  }

  /**
   * Cleanup resources
   */
  public dispose(): void {
    this.stopCursorBlink();
  }
}
