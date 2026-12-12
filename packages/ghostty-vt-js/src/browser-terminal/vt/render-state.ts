/**
 * @module browser-terminal/vt/render-state
 *
 * TypeScript wrapper for `GhosttyRenderState` — the snapshot-based rendering
 * API documented in `vendor/ghostty/include/ghostty/vt/render.h`.
 *
 * The render state is the canonical bridge between mutable terminal state and
 * a per-frame view of what to paint. Lifecycle:
 *
 * 1. `update(termHandle)` — mirrors `ghostty_render_state_update(state, term)`.
 *    Re-snapshots cols/rows, dirty flags, cursor, colors, and the per-row
 *    cell data.
 * 2. The renderer reads `cursor`, `colors`, `getRow(y)`, `isRowDirty(y)`.
 * 3. `clearDirty()` — mirrors `ghostty_render_state_set(state, DIRTY, &NONE)`
 *    plus a per-row iterator walk that clears `ROW_OPTION_DIRTY`.
 *
 * Dirty tracking is global+per-row. Per `render.h:139-144`, row data is only
 * valid until the next `update()`; we eagerly cache it on the JS side so
 * the canvas renderer can do O(1) `getRow(y)` lookups.
 */

import { FrameArena, ScratchPool, allocZeroedBytes, freeBytes } from "../../wasm/alloc.ts";
import {
  GhosttyRenderStateData as RenderStateData,
  GhosttyRenderStateOption as RenderStateOption,
  GhosttyRenderStateRowData as RenderStateRowData,
  GhosttyRenderStateRowOption as RenderStateRowOption,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { createHandle } from "../../wasm/conventions.ts";
import { offsetOf, readRgb, readU8, readU16, readU32, sizeOf, writeU32 } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import {
  CursorVisualStyle,
  GhosttyResult,
  type RGB,
  type RenderCell,
  type RenderStateColors,
  type RenderStateCursor,
  RenderStateDirty,
} from "../types.ts";
import { OWN_BACKGROUND, OWN_FOREGROUND, RowCells, RowCellsReader, packRgb } from "./row-cells.ts";

/**
 * Structural writer used by zero-object-churn renderers.
 *
 * This is deliberately defined beside the C-API wrapper rather than importing
 * the GPU core. Any caller-owned SoA with this exact shape can consume it.
 */
export interface RenderFrameWriter {
  ensureSize(cols: number, rows: number): boolean;
  beginWrite(fullRedraw: boolean, hasChanges?: boolean): void;
  readonly codepoints: Uint32Array;
  readonly widths: Uint8Array;
  readonly foregrounds: Uint32Array;
  readonly backgrounds: Uint32Array;
  readonly styles: Uint16Array;
  readonly hyperlinks: Uint8Array;
  readonly graphemeOffsets: Uint32Array;
  readonly graphemeLengths: Uint16Array;
  readonly dirtyRows: Uint8Array;
  defaultForeground: number;
  defaultBackground: number;
  cursorColor: number;
  cursor: { x: number; y: number; visible: boolean };
  setGrapheme(cellIndex: number, codepoints: Uint32Array, sourceOffset?: number, length?: number): void;
  endWrite(): void;
}

const FRAME_KEYS = [
  RenderStateData.COLS,
  RenderStateData.ROWS,
  RenderStateData.DIRTY,
  RenderStateData.CURSOR_VISIBLE,
  RenderStateData.CURSOR_BLINKING,
  RenderStateData.CURSOR_VISUAL_STYLE,
  RenderStateData.CURSOR_VIEWPORT_HAS_VALUE,
] as const;
const CURSOR_POSITION_KEYS = [
  RenderStateData.CURSOR_VIEWPORT_X,
  RenderStateData.CURSOR_VIEWPORT_Y,
] as const;

/**
 * Minimal Ghostty-shaped dependency for {@link RenderState}: the module's exports. Struct layouts are the generated
 * ABI's (`offsetOf`, `sizeOf`), so nothing else is needed. The full `Ghostty` class satisfies this shape.
 */
export interface RenderStateDeps {
  readonly exports: GhosttyExports;
}


interface MemoryViews {
  buffer: ArrayBuffer;
  data: DataView;
  bytes: Uint8Array;
  words: Uint32Array;
}

const checkResult = check;

/**
 * Render-state instance — wraps a `GhosttyRenderState` opaque handle.
 *
 * After `update(termHandle)`, dirty state and per-row data are valid until the
 * next `update()` call.
 */
export class RenderState {
  private readonly deps: RenderStateDeps;
  /** @internal */
  readonly handle: number;
  private _disposed = false;

  /** Dirty kind from the last `update()`. */
  dirty: RenderStateDirty = RenderStateDirty.FULL;

  /**
   * Viewport width in cells captured at the last `update()`.
   * Read via `GHOSTTY_RENDER_STATE_DATA_COLS` (`render.h:131`) — this is the
   * authoritative size of the snapshot, not whatever the live terminal handle
   * is currently set to. They can disagree mid-resize.
   */
  private _cols: number = 0;
  /** Viewport height in cells from the last `update()`. (`render.h:134`) */
  private _rows: number = 0;

  /** Per-row cached data after `update()`. */
  private rowCache: Array<{ dirty: boolean; cells: RenderCell[] }> = [];
  /** False after an SoA update until an object-oriented caller asks for a row. */
  private rowsMaterialized = false;

  /** Cursor data after `update()`. */
  private _cursor: RenderStateCursor = {
    hasValue: false,
    x: 0,
    y: 0,
    visible: false,
    blinking: false,
    visualStyle: CursorVisualStyle.BLOCK,
  };

  /** Effective colors after `update()`. */
  private _colors: RenderStateColors | null = null;

  /** Cached row iterator handle, allocated lazily. */
  private rowIter?: number;
  /** Reads each row's cells in bulk (`ROW_DATA_CELLS_RAW`), for the frame and for the Canvas rows alike. */
  private readonly rowReader: RowCellsReader;
  /** The row being read, reused for every row. */
  private readonly decodedRow = new RowCells();

  /** Long-lived scratch slots for keyed `render_state_get` reads. */
  private readonly scratch: ScratchPool;
  /** Per-frame arena for the frame's scalar reads, reset at the start of every `updateInto()`. */
  private readonly cellArena: FrameArena;
  /**
   * Long-lived `GhosttyRenderStateColors` struct buffer, reused every frame
   * (audit B9). The struct is ~772 bytes (3-byte palette × 256 + scalars);
   * allocating fresh on every `update()` is pure churn.
   */
  private _colorsBuf?: { ptr: number; size: number };
  /** Reusable `[keys][value pointers][written]` storage for batch getters. */
  private _batchBuf?: { ptr: number; capacity: number };
  /** Current views, refreshed only after `memory.grow()` replaces the buffer. */
  private _memoryViews?: MemoryViews;
  /** Dirty rows from the latest SoA snapshot, until legacy rows materialize. */
  private _soaDirtyRows?: Uint8Array;

  constructor(deps: RenderStateDeps) {
    this.deps = deps;
    this.scratch = new ScratchPool(deps.exports);
    this.cellArena = new FrameArena(deps.exports, 256);
    this.handle = createHandle(deps.exports, "ghostty_render_state_new", (slot) => deps.exports.ghostty_render_state_new(0, slot));
    this.rowReader = new RowCellsReader(deps.exports);
  }

  /**
   * Sync from a terminal and refresh the cached snapshot.
   *
   * Mirrors `ghostty_render_state_update(state, terminal)` from `render.h`.
   * After this call:
   * - {@link dirty} reflects the global dirty kind
   * - {@link cursor}, {@link colors}, per-row data are all up to date
   *
   * The renderer should call `clearDirty()` after painting.
   */
  update(terminalHandle: number): RenderStateDirty {
    this.assertAlive();
    checkResult(
      "ghostty_render_state_update",
      this.deps.exports.ghostty_render_state_update(this.handle, terminalHandle),
    );

    // Read snapshot dimensions FIRST — every subsequent step (rows array sizing,
    // row-iterator walk) reads from these instead of the live terminal handle,
    // so we stay coherent even if a resize happens between updates.
    // See `render.h:131,134` (COLS / ROWS).
    this._cols = this.readU16Field(RenderStateData.COLS);
    this._rows = this.readU16Field(RenderStateData.ROWS);

    this.dirty = this.readDirty();
    this.refreshCursor();
    this.refreshColors();
    this.refreshRows();
    this.rowsMaterialized = true;
    this._soaDirtyRows = undefined;
    return this.dirty;
  }

  /**
   * Sync directly into caller-owned struct-of-arrays storage.
   *
   * Unlike {@link update}, this path never constructs `RenderCell`, `Style`,
   * or RGB objects. Each dirty row is read in one call (`ROW_DATA_CELLS_RAW`,
   * `vt/row-cells.ts`), and borrowed grapheme data is copied before the next
   * render-state update.
   */
  updateInto(terminalHandle: number, target: RenderFrameWriter): RenderStateDirty {
    this.assertAlive();
    checkResult(
      "ghostty_render_state_update",
      this.deps.exports.ghostty_render_state_update(this.handle, terminalHandle),
    );

    this.cellArena.reset();
    // Fixed slots for the frame's scalar reads.
    this.cellArena.reserve(64);

    const colsPtr = this.cellArena.borrow(2, 2);
    const rowsPtr = this.cellArena.borrow(2, 2);
    const dirtyPtr = this.cellArena.borrow(4, 4);
    const cursorVisiblePtr = this.cellArena.borrow(1);
    const cursorBlinkingPtr = this.cellArena.borrow(1);
    const cursorStylePtr = this.cellArena.borrow(4, 4);
    const cursorHasPtr = this.cellArena.borrow(1);
    this.callMulti(
      this.deps.exports.ghostty_render_state_get_multi,
      this.handle,
      FRAME_KEYS,
      [
        colsPtr,
        rowsPtr,
        dirtyPtr,
        cursorVisiblePtr,
        cursorBlinkingPtr,
        cursorStylePtr,
        cursorHasPtr,
      ],
    );

    // Initialize every lazy iterator/scratch handle before caching memory
    // views. Their first allocation may grow WASM memory and detach old views.
    const iter = this.rebindRowIter();
    let views = this.memoryViews();
    this._cols = views.data.getUint16(colsPtr, true);
    this._rows = views.data.getUint16(rowsPtr, true);
    this.dirty = views.data.getUint32(dirtyPtr, true) as RenderStateDirty;
    const resized = target.ensureSize(this._cols, this._rows);
    const fullRedraw = resized || this.dirty === RenderStateDirty.FULL;
    target.beginWrite(fullRedraw, this.dirty !== RenderStateDirty.NONE);
    this.rowsMaterialized = false;
    this._soaDirtyRows = target.dirtyRows;
    this._colors = null;

    const defaultFgPtr = this.cellArena.borrow(3);
    const defaultBgPtr = this.cellArena.borrow(3);
    const cursorColorPtr = this.cellArena.borrow(3);
    const defaultFgResult = this.deps.exports.ghostty_render_state_get(
      this.handle,
      RenderStateData.COLOR_FOREGROUND,
      defaultFgPtr,
    );
    const defaultBgResult = this.deps.exports.ghostty_render_state_get(
      this.handle,
      RenderStateData.COLOR_BACKGROUND,
      defaultBgPtr,
    );
    const cursorColorResult = this.deps.exports.ghostty_render_state_get(
      this.handle,
      RenderStateData.COLOR_CURSOR,
      cursorColorPtr,
    );
    views = this.memoryViews();
    if (defaultFgResult === GhosttyResult.SUCCESS) target.defaultForeground = packRgb(views.bytes, defaultFgPtr);
    if (defaultBgResult === GhosttyResult.SUCCESS) target.defaultBackground = packRgb(views.bytes, defaultBgPtr);
    target.cursorColor =
      cursorColorResult === GhosttyResult.SUCCESS ? packRgb(views.bytes, cursorColorPtr) : target.defaultForeground;

    const cursorHas = views.bytes[cursorHasPtr] !== 0;
    const cursorVisible = views.bytes[cursorVisiblePtr] !== 0;
    const cursorBlinking = views.bytes[cursorBlinkingPtr] !== 0;
    const cursorStyle = views.data.getUint32(cursorStylePtr, true) as CursorVisualStyle;
    let cursorX = 0;
    let cursorY = 0;
    if (cursorHas) {
      const cursorXPtr = this.cellArena.borrow(2, 2);
      const cursorYPtr = this.cellArena.borrow(2, 2);
      this.callMulti(
        this.deps.exports.ghostty_render_state_get_multi,
        this.handle,
        CURSOR_POSITION_KEYS,
        [cursorXPtr, cursorYPtr],
      );
      views = this.memoryViews();
      cursorX = views.data.getUint16(cursorXPtr, true);
      cursorY = views.data.getUint16(cursorYPtr, true);
    }
    target.cursor = { x: cursorX, y: cursorY, visible: cursorHas && cursorVisible };
    this._cursor = {
      hasValue: cursorHas,
      x: cursorX,
      y: cursorY,
      visible: cursorVisible,
      blinking: cursorBlinking,
      visualStyle: cursorStyle,
    };

    const rowDirtyPtr = this.cellArena.borrow(1);
    const row = this.decodedRow;
    let y = 0;
    while (this.deps.exports.ghostty_render_state_row_iterator_next(iter) !== 0 && y < this._rows) {
      views = this.memoryViews();
      views.bytes[rowDirtyPtr] = 0;
      checkResult(
        "ghostty_render_state_row_get(DIRTY)",
        this.deps.exports.ghostty_render_state_row_get(iter, RenderStateRowData.DIRTY, rowDirtyPtr),
      );
      views = this.memoryViews();
      const rowDirty = fullRedraw || views.bytes[rowDirtyPtr] !== 0;
      target.dirtyRows[y] = rowDirty ? 1 : 0;
      if (rowDirty) {
        this.rowReader.read(iter, this._cols, row);
        writeRow(row, y * this._cols, target);
      }
      y++;
    }

    target.endWrite();
    return this.dirty;
  }

  /** Cols from the last `update()` snapshot. (`GHOSTTY_RENDER_STATE_DATA_COLS`) */
  get cols(): number {
    return this._cols;
  }
  /** Rows from the last `update()` snapshot. (`GHOSTTY_RENDER_STATE_DATA_ROWS`) */
  get rows(): number {
    return this._rows;
  }

  /**
   * Clear the global dirty flag and per-row dirty flags.
   *
   * Mirrors `ghostty_render_state_set(state, DIRTY, &kind=NONE)` plus a per-row
   * walk via the row iterator that resets `GHOSTTY_RENDER_STATE_ROW_OPTION_DIRTY`
   * on each row.
   */
  clearDirty(): void {
    this.assertAlive();
    // Global: render_state_set(DIRTY, &NONE)
    const outPtr = this.scratchU32Ptr();
    writeU32(this.deps.exports.memory, outPtr, RenderStateDirty.NONE);
    checkResult(
      "ghostty_render_state_set",
      this.deps.exports.ghostty_render_state_set(this.handle, RenderStateOption.DIRTY, outPtr),
    );

    // Per-row: rebind the iterator to the start, then walk it clearing DIRTY.
    const iter = this.rebindRowIter();
    const flagPtr = this.scratchU8Ptr();
    new Uint8Array(this.deps.exports.memory.buffer)[flagPtr] = 0;
    while (this.deps.exports.ghostty_render_state_row_iterator_next(iter) !== 0) {
      this.deps.exports.ghostty_render_state_row_set(iter, RenderStateRowOption.DIRTY, flagPtr);
    }

    // Reset cached dirty flags in JS.
    this.dirty = RenderStateDirty.NONE;
    for (const row of this.rowCache) row.dirty = false;
    this._soaDirtyRows?.fill(0);
  }

  /** True if row `y` is dirty (cached from the last `update()`). */
  isRowDirty(y: number): boolean {
    if (y < 0 || y >= this._rows) return false;
    if (this.dirty === RenderStateDirty.FULL) return true;
    if (!this.rowsMaterialized) return this._soaDirtyRows?.[y] !== 0;
    return this.rowCache[y].dirty;
  }

  /** Read-only snapshot of the cursor at the time of the last `update()`. */
  get cursor(): RenderStateCursor {
    return this._cursor;
  }

  /** Read-only snapshot of effective colors at the time of the last `update()`. */
  get colors(): RenderStateColors {
    // SoA frames keep only packed defaults. Materialize the palette object
    // lazily when a legacy buffer/link caller asks for it.
    if (!this._colors) this.refreshColors();
    return this._colors!;
  }

  /** Cells of row `y` cached from the last `update()`. */
  getRow(y: number): RenderCell[] | null {
    if (!this.rowsMaterialized) {
      this.refreshRows();
      this.rowsMaterialized = true;
    }
    if (y < 0 || y >= this.rowCache.length) return null;
    return this.rowCache[y].cells;
  }

  /**
   * @internal Copy multi-codepoint cells for a buffer line from the same frame as getRow().
   * A grid reference would read the live terminal, which can already contain the next write.
   */
  getRowGraphemes(y: number): string[] {
    this.assertAlive();
    const result: string[] = [];
    if (!Number.isInteger(y) || y < 0 || y >= this._rows) return result;
    const iter = this.rebindRowIter();
    for (let i = 0; i <= y; i++) {
      if (!this.deps.exports.ghostty_render_state_row_iterator_next(iter)) return result;
    }
    const row = this.decodedRow;
    this.rowReader.read(iter, this._cols, row);
    for (let x = 0; x < row.columns; x++) {
      const length = row.graphemeLengths[x];
      if (length < 2) continue;
      let text = "";
      const start = row.graphemeStarts[x];
      for (let i = 0; i < length; i++) text += String.fromCodePoint(row.graphemeCodepoints[start + i]);
      result[x] = text;
    }
    return result;
  }

  /** Free the WASM render-state handle and any iterator/scratch slots. */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.rowReader.dispose();
    if (this.rowIter !== undefined) {
      this.deps.exports.ghostty_render_state_row_iterator_free(this.rowIter);
    }
    this.scratch.dispose();
    this.cellArena.dispose();
    if (this._colorsBuf) {
      freeBytes(this.deps.exports, this._colorsBuf.ptr, this._colorsBuf.size);
      this._colorsBuf = undefined;
    }
    if (this._batchBuf) {
      freeBytes(this.deps.exports, this._batchBuf.ptr, this._batchBuf.capacity);
      this._batchBuf = undefined;
    }
    this.deps.exports.ghostty_render_state_free(this.handle);
  }

  // ─── Internal: read raw render-state fields ────────────────────────────

  private readDirty(): RenderStateDirty {
    const outPtr = this.scratchU32Ptr();
    writeU32(this.deps.exports.memory, outPtr, 0);
    const result = this.deps.exports.ghostty_render_state_get(this.handle, RenderStateData.DIRTY, outPtr);
    if (result !== GhosttyResult.SUCCESS) return RenderStateDirty.FULL;
    return readU32(this.deps.exports.memory, outPtr) as RenderStateDirty;
  }

  /** Read a u16 keyed field from the render state. */
  private readU16Field(kind: number): number {
    const outPtr = this.scratchU32Ptr();
    writeU32(this.deps.exports.memory, outPtr, 0);
    const result = this.deps.exports.ghostty_render_state_get(this.handle, kind, outPtr);
    if (result !== GhosttyResult.SUCCESS) return 0;
    return readU16(this.deps.exports.memory, outPtr);
  }

  private refreshCursor(): void {
    const memory = this.deps.exports.memory;
    const u8Ptr = this.scratchU8Ptr();
    const u32Ptr = this.scratchU32Ptr();

    const readBool = (kind: number): boolean => {
      new Uint8Array(memory.buffer)[u8Ptr] = 0;
      const r = this.deps.exports.ghostty_render_state_get(this.handle, kind, u8Ptr);
      if (r !== GhosttyResult.SUCCESS) return false;
      return readU8(memory, u8Ptr) !== 0;
    };
    const readU32Field = (kind: number): number => {
      writeU32(memory, u32Ptr, 0);
      const r = this.deps.exports.ghostty_render_state_get(this.handle, kind, u32Ptr);
      if (r !== GhosttyResult.SUCCESS) return 0;
      return readU32(memory, u32Ptr);
    };
    const readU16Field = (kind: number): number => {
      writeU32(memory, u32Ptr, 0);
      const r = this.deps.exports.ghostty_render_state_get(this.handle, kind, u32Ptr);
      if (r !== GhosttyResult.SUCCESS) return 0;
      return readU16(memory, u32Ptr);
    };

    const hasValue = readBool(RenderStateData.CURSOR_VIEWPORT_HAS_VALUE);
    this._cursor = {
      hasValue,
      x: hasValue ? readU16Field(RenderStateData.CURSOR_VIEWPORT_X) : 0,
      y: hasValue ? readU16Field(RenderStateData.CURSOR_VIEWPORT_Y) : 0,
      visible: readBool(RenderStateData.CURSOR_VISIBLE),
      blinking: readBool(RenderStateData.CURSOR_BLINKING),
      visualStyle: readU32Field(RenderStateData.CURSOR_VISUAL_STYLE) as CursorVisualStyle,
    };
  }

  private refreshColors(): void {
    const memory = this.deps.exports.memory;
    // Reuse one struct buffer across frames (audit B9). Size is constant for
    // the lifetime of the WASM module so this can never need re-sizing.
    if (!this._colorsBuf) {
      const size = sizeOf("GhosttyRenderStateColors");
      this._colorsBuf = { ptr: allocZeroedBytes(this.deps.exports, size), size };
    }
    const { ptr, size } = this._colorsBuf;
    // A sized struct: re-initialize it before each read (`ghostty_sized_init` sets `size` and zeroes the rest).
    this.deps.exports.ghostty_sized_init(ptr, size);
    const result = this.deps.exports.ghostty_render_state_get(this.handle, RenderStateData.COLORS, ptr);
    if (result === GhosttyResult.SUCCESS) {
      const bgOff = offsetOf("GhosttyRenderStateColors", "background");
      const fgOff = offsetOf("GhosttyRenderStateColors", "foreground");
      const cursorOff = offsetOf("GhosttyRenderStateColors", "cursor");
      const cursorHasOff = offsetOf("GhosttyRenderStateColors", "cursor_has_value");
      const paletteOff = offsetOf("GhosttyRenderStateColors", "palette");
      const palette: RGB[] = [];
      for (let i = 0; i < 256; i++) {
        palette.push(readRgb(memory, ptr + paletteOff + i * 3));
      }
      this._colors = {
        background: readRgb(memory, ptr + bgOff),
        foreground: readRgb(memory, ptr + fgOff),
        cursor: readRgb(memory, ptr + cursorOff),
        cursorHasValue: readU8(memory, ptr + cursorHasOff) !== 0,
        palette,
      };
    } else {
      // Fall back to neutral defaults so first-render before any update doesn't crash.
      this._colors = {
        background: { r: 0, g: 0, b: 0 },
        foreground: { r: 204, g: 204, b: 204 },
        cursor: { r: 255, g: 255, b: 255 },
        cursorHasValue: false,
        palette: Array.from({ length: 256 }, () => ({ r: 0, g: 0, b: 0 })),
      };
    }
    // Buffer is reused next frame; do NOT free it here.
  }

  private refreshRows(): void {
    // VT_NOTE: B5 — walk the snapshot's own dims, not the live Terminal._cols/_rows.
    // The render-state row iterator yields exactly `this._rows` rows of `this._cols`
    // cells; if we sized our cache from the live Terminal handle we'd risk truncating
    // or padding mid-resize.
    const cols = this._cols;
    const rows = this._rows;
    if (this.rowCache.length !== rows) {
      this.rowCache = Array.from({ length: rows }, () => ({ dirty: false, cells: [] }));
    }

    const iter = this.rebindRowIter();
    const memory = this.deps.exports.memory;
    const dirtyPtr = this.scratchU8Ptr();
    const row = this.decodedRow;
    let y = 0;
    while (this.deps.exports.ghostty_render_state_row_iterator_next(iter) !== 0 && y < rows) {
      const cached = this.rowCache[y];
      new Uint8Array(memory.buffer)[dirtyPtr] = 0;
      this.deps.exports.ghostty_render_state_row_get(iter, RenderStateRowData.DIRTY, dirtyPtr);
      cached.dirty = readU8(memory, dirtyPtr) !== 0;
      this.rowReader.read(iter, cols, row);
      cached.cells = renderCellsOf(row);
      y++;
    }
  }

  // ─── Internal: handle/scratch lifecycle ────────────────────────────────

  private assertAlive(): void {
    if (this._disposed) throw new Error("RenderState has been disposed");
  }

  private ensureRowIter(): number {
    if (this.rowIter !== undefined) return this.rowIter;
    const ex = this.deps.exports;
    this.rowIter = createHandle(ex, "ghostty_render_state_row_iterator_new", (slot) => ex.ghostty_render_state_row_iterator_new(0, slot));
    return this.rowIter;
  }

  /**
   * Re-bind the row iterator to the start of the current render state.
   *
   * VT_NOTE: per `render.h`, an iterator obtained via
   * `ghostty_render_state_row_iterator_new` is undefined until populated by
   * `ghostty_render_state_get(state, ROW_ITERATOR, &iter)`. Each `_get` call
   * repositions the iterator at the start of the frame — there is no
   * `_reset` function. After walking the iterator to its end (the natural
   * end of `refreshRows`/`clearDirty`), `_next()` keeps returning false
   * until we re-bind. Without this, only the *first* `update()` populates
   * cells; every subsequent update walks an exhausted iterator and leaves
   * row cells empty, which is exactly the "canvas paints nothing despite
   * 100KB of bytes arriving" symptom we hit when adopting a newer libghostty-vt.
   */
  private rebindRowIter(): number {
    const iter = this.ensureRowIter();
    const u32Ptr = this.scratchU32Ptr();
    writeU32(this.deps.exports.memory, u32Ptr, iter);
    this.deps.exports.ghostty_render_state_get(this.handle, RenderStateData.ROW_ITERATOR, u32Ptr);
    return iter;
  }


  private scratchU8Ptr(): number {
    return this.scratch.u8();
  }

  private scratchU32Ptr(): number {
    // 8 bytes so we can reuse it for u32 + a couple of small reads.
    return this.scratch.u64();
  }

  private callMulti(
    fn: (
      handle: any,
      count: number,
      keysPtr: number,
      valuesPtr: number,
      outWrittenPtr: number,
    ) => number,
    handle: number | bigint,
    keys: readonly number[],
    values: readonly number[],
  ): void {
    if (keys.length !== values.length) throw new Error('batch getter key/value length mismatch');
    const required = keys.length * 8 + 4;
    const batchPtr = this.ensureBatchBuffer(required);
    const keysPtr = batchPtr;
    const valuesPtr = batchPtr + keys.length * 4;
    const writtenPtr = valuesPtr + values.length * 4;
    const view = this.memoryViews().data;
    for (let i = 0; i < keys.length; i++) {
      view.setUint32(keysPtr + i * 4, keys[i], true);
      view.setUint32(valuesPtr + i * 4, values[i], true);
    }
    view.setUint32(writtenPtr, 0, true);
    checkResult('batched Ghostty getter', fn(handle, keys.length, keysPtr, valuesPtr, writtenPtr));
    if (this.memoryViews().data.getUint32(writtenPtr, true) !== keys.length) {
      throw new Error('batched Ghostty getter wrote fewer values than requested');
    }
  }

  private memoryViews(): MemoryViews {
    const buffer = this.deps.exports.memory.buffer;
    if (!this._memoryViews || this._memoryViews.buffer !== buffer) {
      this._memoryViews = {
        buffer,
        data: new DataView(buffer),
        bytes: new Uint8Array(buffer),
        words: new Uint32Array(buffer),
      };
    }
    return this._memoryViews;
  }

  private ensureBatchBuffer(bytes: number): number {
    if (this._batchBuf && this._batchBuf.capacity >= bytes) return this._batchBuf.ptr;
    if (this._batchBuf) {
      freeBytes(this.deps.exports, this._batchBuf.ptr, this._batchBuf.capacity);
    }
    let capacity = this._batchBuf?.capacity ?? 64;
    while (capacity < bytes) capacity *= 2;
    const ptr = allocZeroedBytes(this.deps.exports, capacity);
    this._batchBuf = { ptr, capacity };
    return ptr;
  }
}

/** Copy a decoded row into the frame at `base`, with the frame's default colors where a cell has none of its own. */
function writeRow(row: RowCells, base: number, target: RenderFrameWriter): void {
  for (let x = 0; x < row.columns; x++) {
    const index = base + x;
    const own = row.ownColors[x];
    target.codepoints[index] = row.codepoints[x];
    target.widths[index] = row.widths[x];
    target.hyperlinks[index] = row.hyperlinks[x];
    target.styles[index] = row.styles[x];
    target.foregrounds[index] = own & OWN_FOREGROUND ? row.foregrounds[x] : target.defaultForeground;
    target.backgrounds[index] = own & OWN_BACKGROUND ? row.backgrounds[x] : target.defaultBackground;
    const graphemeLength = row.graphemeLengths[x];
    if (graphemeLength > 1) {
      target.setGrapheme(index, row.graphemeCodepoints, row.graphemeStarts[x], graphemeLength);
    } else {
      target.graphemeOffsets[index] = 0;
      target.graphemeLengths[index] = 0;
    }
  }
}

function rgbOf(packed: number): RGB {
  return { r: packed & 0xff, g: (packed >>> 8) & 0xff, b: (packed >>> 16) & 0xff };
}

/** A decoded row as the Canvas renderer's cells: `null` for a color the cell does not have, extra codepoints counted. */
function renderCellsOf(row: RowCells): RenderCell[] {
  const cells = new Array<RenderCell>(row.columns);
  for (let x = 0; x < row.columns; x++) {
    const own = row.ownColors[x];
    const graphemeLength = row.graphemeLengths[x];
    cells[x] = {
      codepoint: row.codepoints[x],
      fg: own & OWN_FOREGROUND ? rgbOf(row.foregrounds[x]) : null,
      bg: own & OWN_BACKGROUND ? rgbOf(row.backgrounds[x]) : null,
      flags: row.styles[x],
      width: row.widths[x],
      hyperlinkId: row.hyperlinks[x],
      graphemeLen: graphemeLength > 0 ? graphemeLength - 1 : 0,
    };
  }
  return cells;
}
