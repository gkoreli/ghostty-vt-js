// Portions originally derived from coder/ghostty-web (MIT — see ../browser-terminal/LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/ghostty.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: rewrote against the Ghostty C ABI in vendor/ghostty/include/ghostty/vt/*.h.

/** Low-level browser surface. All writes, lifetime and encoders live in the shared native instance. */
import { isCellCoordinate } from "../domain/screen-range.ts";
import { GHOSTTY_MODE_REVERSE_COLORS, type GhosttyExports } from "../wasm/abi.ts";
import type { TerminalConfig } from "../wasm/terminal.ts";
import { GridRef as NativeGridRef, KeyEncoder as NativeKeyEncoder, NativeEngine, NativeTerminal } from "./instance.ts";
import { type GhosttyCell, type Point, PointTag, type RGB, RenderStateDirty, toGhosttyCell } from "./types.ts";
import { RenderState, type RowWrap } from "./vt/render-state.ts";
import {
  HISTORY_SCRATCH_SIZE,
  historyColors,
  historyRow,
  historyRowWrap,
  type HistoryColors,
} from "./vt/history-row.ts";
import { cellFields, type CellFields } from "../wasm/manifest.ts";

/** The advanced Ghostty API additionally creates frames for renderers. */
export class Ghostty extends NativeEngine<Terminal> {
  private constructor(exports: GhosttyExports) {
    super(exports, (_, config, handle) => new Terminal(this, config, handle));
  }

  /**
   * Wrap a WASM instance produced by `loadGhosttyWasm()`.
   * Use this when you want to share one WASM instance across multiple terminals.
   */
  static override fromInstance(opts: { exports: GhosttyExports }): Ghostty {
    return new Ghostty(opts.exports);
  }

  /**
   * Create a new {@link RenderState} bound to this WASM instance.
   *
   * Wraps `ghostty_render_state_new(allocator, &handle)` from `render.h`.
   * Most callers should use `Terminal.renderState` (lazy-created per terminal)
   * rather than this factory.
   */
  createRenderState(): RenderState {
    return new RenderState({ exports: this.exports });
  }
}

/** A terminal with paint and buffer access. Reads share the one native screen with the owner. */
export class Terminal extends NativeTerminal<RenderState> {
  private paint?: "live" | "held";
  private historyFields?: CellFields;

  constructor(ghostty: Ghostty, opts: TerminalConfig, adoptHandle?: number) {
    super(ghostty, opts, adoptHandle, RenderState, HISTORY_SCRATCH_SIZE);
  }

  /**
   * @internal Wrap a terminal handle the caller already owns, such as one
   * returned by the snapshot decoder. Size is read from the terminal itself.
   */
  static adopt(ghostty: Ghostty, handle: number): Terminal {
    return new Terminal(ghostty, { cols: 0, rows: 0 }, handle);
  }

  override updateRenderState(): RenderStateDirty {
    this.paint = undefined;
    return super.updateRenderState();
  }

  // ─── Renderer-facing convenience ─────────────────────────────────────────────
  //
  // These methods convert the Ghostty-native APIs (RenderState, GridRef, modes)
  // into the flat shapes that the canvas renderer and the buffer API
  // already speak (`GhosttyCell[]`, `{x, y, visible}`, etc.). They are NOT
  // mirrors of any C function; each one cites the underlying calls.

  /** Sync the render state and return its dirty kind. Wraps `updateRenderState`. */
  update(): RenderStateDirty {
    return this.updateRenderState();
  }

  /**
   * Begin a render frame. Re-snapshots the render state so subsequent reads
   * (`getCursor`, `getColors`, `getLine`, `isRowDirty`) return values consistent
   * with the same point in time.
   *
   * VT_NOTE: explicit framing replaces the previous arrangement where
   * `getCursor()` carried a hidden `updateRenderState()` side effect — that
   * coupled "I want the cursor" with "refresh the snapshot" and made the
   * lifecycle invisible at the call site. Now the renderer's frame loop owns
   * the contract: `beginFrame()` → reads → `endFrame()`.
   *
   * Mirrors `ghostty_render_state_update(state, term)` from `render.h`.
   */
  override beginFrame(): RenderStateDirty {
    const state = this.renderState;
    this.paint = undefined;
    const held = state.hasHeldFrame;
    const dirty = state.update(this.handle, true);
    this.paint = held ? "held" : "live";
    return dirty;
  }

  /**
   * End a render frame. Clears the global + per-row dirty flags.
   *
   * Mirrors `ghostty_render_state_clean(state)` for a fully consumed frame.
   */
  override endFrame(): void {
    this.paint = undefined;
    super.endFrame();
  }

  /**
   * Cursor x/y/visible from the most recent render-state snapshot.
   *
   * VT_NOTE: pure read. Out-of-frame callers (e.g. one-off cursor probes
   * after `write()`) get a stale snapshot if they haven't called
   * `beginFrame()` yet — that's intentional. The renderer's frame loop
   * is the single owner of snapshot freshness; sprinkling implicit
   * `update()` calls inside getters is exactly the asymmetry we removed.
   */
  getCursor(): { x: number; y: number; visible: boolean } {
    if (!this._renderState) this.updateRenderState();
    const c = this.renderState.cursor;
    return { x: c.x, y: c.y, visible: c.visible && c.hasValue };
  }

  /**
   * Viewport `{ cols, rows }`.
   *
   * Prefers the render-state snapshot (the authoritative view at frame time)
   * and falls back to the live terminal dims before the first frame.
   */
  getDimensions(): { cols: number; rows: number } {
    if (this._renderState && this._renderState.cols > 0) {
      return { cols: this._renderState.cols, rows: this._renderState.rows };
    }
    return { cols: this.cols, rows: this.rows };
  }

  /** True if the render state's last update marked any dirty rows or full. */
  isDirty(): boolean {
    if (!this._renderState) return true;
    return this.renderState.dirty !== RenderStateDirty.NONE;
  }

  /** True if the render state's last update marked the whole frame dirty. */
  needsFullRedraw(): boolean {
    if (!this._renderState) return true;
    return this.renderState.dirty === RenderStateDirty.FULL;
  }

  /** True if row `y` is dirty (cached from last update). */
  isRowDirty(y: number): boolean {
    if (!this._renderState) return true;
    return this.renderState.isRowDirty(y);
  }

  /** Clear all dirty flags. Call after the renderer has painted the frame. */
  clearDirty(): void {
    this.endFrame();
  }

  /**
   * Get the cells of viewport row `y` in the legacy packed-RGB shape.
   *
   * VT_NOTE: caches the rows during the last `update()`. If the consumer
   * calls `getLine()` before any `update()`, we trigger one to populate.
   */
  getLine(y: number): GhosttyCell[] | null {
    // Bound by the snapshot's rows, not the live terminal handle's. Mid-resize
    // they can disagree; the renderer paints snapshot-sized frames, so the
    // bounds check has to use the snapshot too. Without this, a stale row at
    // index `snapshot.rows ≤ y < live.rows` returns `null` and the renderer
    // skips it, leaving previous-frame content visible (e.g. a dropdown that
    // doesn't redraw when the agent changes its dropdown size).
    if (!this._renderState) this.updateRenderState();
    if (y < 0 || y >= this.renderState.rows) return null;
    const cells = this.renderState.getRow(y);
    if (!cells) return null;
    const colors = this.renderState.colors;
    return cells.map((c) => toGhosttyCell(c, colors.foreground, colors.background));
  }

  /** During a frame, overwrite caller-owned cells. Keep getLine() for rows a reader will retain. */
  getPaintLine(y: number, into: GhosttyCell[]): GhosttyCell[] | null {
    return this.paint ? this.renderState.paintRow(y, into) : this.getLine(y);
  }

  /** Effective foreground/background/cursor colors from the render state. */
  getColors(): { background: RGB; foreground: RGB; cursor: RGB | null } {
    if (!this._renderState) this.updateRenderState();
    const c = this.renderState.colors;
    return {
      background: c.background,
      foreground: c.foreground,
      cursor: c.cursorHasValue ? c.cursor : null,
    };
  }

  /**
   * Get cells for scrollback line `offset` (0 = oldest), in the legacy packed-RGB shape.
   *
   * Walks {@link gridRef} cell-by-cell — slower than the active-screen path but
   * fine for the JS-side selection/link/copy code paths that need it.
   */
  getScrollbackLine(offset: number): GhosttyCell[] | null {
    // An unfinished update can change the live palette. A held paint must neither
    // use nor populate the cache that serves current history and buffer readers.
    if (this.paint === "held") {
      if (!isCellCoordinate(0, offset)) return null;
      const ex = this.ghostty.exports;
      return historyRow(ex, this.handle, offset, this.cols, this.renderState.colors, this.historyFields ??= cellFields(ex), this.work);
    }
    return this.readScrollbackRow(offset);
  }

  /** Whether snapshot row y soft-wraps to the next row (screen.h, GHOSTTY_ROW_DATA_WRAP). */
  isRowWrapped(y: number): boolean {
    return this.rowWrap(y, false)?.wrapsToNext ?? false;
  }

  /** @internal Inspect a buffer line without making either renderer fetch wrap flags. */
  rowWrap(y: number, inHistory: boolean): RowWrap | undefined {
    if (inHistory) {
      const cells = this.readScrollbackRow(y);
      return cells ? this.readScrollbackWrap(y, cells) : undefined;
    }
    if (!this._renderState) this.updateRenderState();
    return this.renderState.getRowWrap(y);
  }

  /** @internal Copy a history line's metadata and any multi-codepoint cells for the buffer API. */
  getScrollbackBufferRow(offset: number): { cells: GhosttyCell[]; wrap: RowWrap; graphemes?: string[] } | undefined {
    const cells = this.readScrollbackRow(offset);
    if (!cells) return undefined;
    const wrap = this.readScrollbackWrap(offset, cells);
    let graphemes: string[] | undefined;
    for (let x = 0; x < cells.length; x++) {
      if (cells[x].grapheme_len === 0) continue;
      graphemes ??= [];
      graphemes[x] = this.getScrollbackGraphemeString(offset, x);
    }
    return { cells, wrap, graphemes };
  }

  /**
   * Get the full grapheme string at viewport (row, col). Wraps a {@link GridRef}.
   */
  getGraphemeString(row: number, col: number): string {
    const ref = this.gridRef({ tag: PointTag.VIEWPORT, x: col, y: row });
    if (!ref) return ' ';
    try {
      const s = ref.graphemes();
      return s.length === 0 ? ' ' : s;
    } finally {
      ref.dispose();
    }
  }

  /** Get the full grapheme string at scrollback (offset, col). */
  getScrollbackGraphemeString(offset: number, col: number): string {
    const ref = this.gridRef({ tag: PointTag.HISTORY, x: col, y: offset });
    if (!ref) return ' ';
    try {
      const s = ref.graphemes();
      return s.length === 0 ? ' ' : s;
    } finally {
      ref.dispose();
    }
  }

  /** Get the OSC 8 hyperlink URI at viewport (row, col), or `null`. */
  getHyperlinkUri(row: number, col: number): string | null {
    const ref = this.gridRef({ tag: PointTag.VIEWPORT, x: col, y: row });
    if (!ref) return null;
    try {
      return ref.hyperlinkUri();
    } finally {
      ref.dispose();
    }
  }

  /** Get the OSC 8 hyperlink URI at scrollback (offset, col), or `null`. */
  getScrollbackHyperlinkUri(offset: number, col: number): string | null {
    const ref = this.gridRef({ tag: PointTag.HISTORY, x: col, y: offset });
    if (!ref) return null;
    try {
      return ref.hyperlinkUri();
    } finally {
      ref.dispose();
    }
  }

  // ─── Internal helpers used by the renderer-facing convenience methods ────────

  // Two viewports keep adjacent scroll positions warm. The hard ceilings also
  // cover unusually short, tall or wide grids and apply to each terminal.
  private static readonly SCROLLBACK_CACHE_MAX_ROWS = 256;
  private static readonly SCROLLBACK_CACHE_MAX_CELLS = 32_768;
  private readonly scrollbackRowCache = new Map<number, GhosttyCell[]>();
  private historyWraps?: WeakMap<GhosttyCell[], RowWrap>;
  private cachedHistoryColors?: HistoryColors;

  /** @internal Cached offsets and colors are valid only until the next grid or color mutation. */
  override invalidateScrollbackCache(): void {
    this.scrollbackRowCache.clear();
    this.historyWraps = undefined;
    this.cachedHistoryColors = undefined;
  }

  /** @internal A suspended display can discard JS copies while the engine keeps history and the last painted frame. */
  releaseCachedRows(): void {
    this.paint = undefined;
    this.invalidateScrollbackCache();
    this._renderState?.releaseCachedRows();
  }

  private readScrollbackRow(offset: number): GhosttyCell[] | null {
    this.assertAlive();
    const cache = this.scrollbackRowCache;
    const cached = cache.get(offset);
    if (cached !== undefined) {
      // Touch the row so one miss doesn't evict the rest of a scrolling viewport.
      cache.delete(offset);
      cache.set(offset, cached);
      return cached;
    }
    if (!isCellCoordinate(0, offset)) return null;
    const ex = this.ghostty.exports;
    this.historyFields ??= cellFields(ex);
    const colors = this.cachedHistoryColors ??=
      historyColors(ex, this.handle, this.getMode(GHOSTTY_MODE_REVERSE_COLORS), this.work);
    const row = historyRow(ex, this.handle, offset, this.cols, colors, this.historyFields, this.work);
    const limit = Math.min(
      this.rows * 2,
      Terminal.SCROLLBACK_CACHE_MAX_ROWS,
      Math.floor(Terminal.SCROLLBACK_CACHE_MAX_CELLS / this.cols),
    );
    if (row && limit > 0) {
      if (cache.size === limit) cache.delete(cache.keys().next().value!);
      cache.set(offset, row);
    }
    return row;
  }

  private readScrollbackWrap(offset: number, cells: GhosttyCell[]): RowWrap {
    const cache = this.historyWraps ??= new WeakMap();
    const cached = cache.get(cells);
    if (cached) return cached;
    const wrap = historyRowWrap(this.ghostty.exports, this.handle, offset, this.work);
    cache.set(cells, wrap);
    return wrap;
  }
}

// The display entry accepts display terminals. Reuse the same constructors and
// prototypes so instanceof works for results created by either native factory.
export type GridRef = NativeGridRef;
export const GridRef: typeof NativeGridRef & {
  fromPoint(terminal: Terminal, point: Point): GridRef | null;
} = NativeGridRef;

export type KeyEncoder = NativeKeyEncoder<Terminal>;
export const KeyEncoder: {
  readonly prototype: KeyEncoder;
  new(ghostty: Ghostty): KeyEncoder;
} = NativeKeyEncoder;

// Re-export the input shape for convenience (consumers often import from this module).
export type { KeyEvent, GhosttyCell, RGB, RenderCell } from "./types.ts";
export { CellFlags } from "./types.ts";

// Re-export the per-header VT modules for back-compat with consumers that
// imported `RenderState` from `./ghostty.js`. New code should reach for
// `./vt/render-state.js` directly.
export { RenderState } from "./vt/render-state.ts";

// Backwards-compat alias for upstream consumers that imported `GhosttyTerminal`.
// New code should use `Terminal` directly.
export { Terminal as GhosttyTerminal };
