/**
 * @module engine/vt/render-state
 *
 * TypeScript wrapper for `GhosttyRenderState` — the snapshot-based rendering
 * API documented in `vendor/ghostty/include/ghostty/vt/render.h`.
 *
 * The render state is the canonical bridge between mutable terminal state and
 * a per-frame view of what to paint. Lifecycle:
 *
 * 1. `update(termHandle)` — mirrors `ghostty_render_state_update(state, term)`.
 *    Captures dimensions, dirty flags, cursor, colors, and cells.
 * 2. The renderer reads `cursor`, `colors`, `getRow(y)`, `isRowDirty(y)`.
 * 3. `clearDirty()` — acknowledge a complete frame with `ghostty_render_state_clean`.
 *
 * Per `render.h`, rows remain readable from the snapshot until the next
 * update. Copy only rows callers request, including clean ones (e.g. the
 * cursor blinks). Keep those mutable JS copies for this frame alone.
 */

import * as RenderStateData from "../../wasm/abi/GhosttyRenderStateData.ts";
import { GhosttyRenderStateRowData } from "../../wasm/abi.ts";
import { ScreenState } from "./screen-state.ts";
export type { RenderStateDeps } from "./screen-state.ts";
import { rowWrap, type RowWrap } from "./row-wrap.ts";
import { createHandle } from "../../wasm/conventions.ts";
import { readU16, readU64, writeU32 } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import {
  type GhosttyCell,
  type RGB,
  type RenderCell,
  RenderStateDirty,
} from "../types.ts";
import { OWN_BACKGROUND, OWN_FOREGROUND, RowCells, RowCellsReader } from "./row-cells.ts";

export type { RowWrap } from "./row-wrap.ts";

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

/**
 * Render-state instance — wraps a `GhosttyRenderState` opaque handle.
 *
 * After `update(termHandle)`, dirty state and per-row data are valid until the
 * next `update()` call.
 */
export class RenderState extends ScreenState {
  /** A release supersedes the previous snapshot. The next hold preserves that
   * completed update. Only a first hold can start on an already clean frame. */
  private held?: "released" | "first" | "captured" | "prepared";

  /** Object rows requested during this frame. Never mutate a row a reader might still hold. */
  private readonly rowCache: RenderCell[][] = [];
  private readonly wrapCache: RowWrap[] = [];
  /** Metadata can move the iterator without decoding cells. A new frame invalidates both positions. */
  private iteratorY = -1;
  private decodedY = -1;
  /** Only partial Canvas frames need per-row flags. */
  private canvasDirtyRows = new Uint8Array(0);

  /** Cached row iterator handle, allocated lazily. */
  private rowIter?: number;
  // A headless screen owns its own styled row reader and needs neither of these.
  private reader?: RowCellsReader;
  private decoded?: RowCells;
  private get rowReader() { return this.reader ??= new RowCellsReader(this.deps.exports); }
  private get decodedRow() { return this.decoded ??= new RowCells(); }

  /** Dirty rows from the latest SoA snapshot, also identifying its backing storage. */
  private _soaDirtyRows?: Uint8Array;

  /** In addition to the shared header, capture Canvas damage only once per displayed row. */
  override update(terminalHandle: number, paint = false): RenderStateDirty {
    this.readFrame(terminalHandle, paint);
    this._soaDirtyRows = undefined;
    if (this.dirty === RenderStateDirty.PARTIAL) {
      if (this.canvasDirtyRows.length !== this.frame.rows) this.canvasDirtyRows = new Uint8Array(this.frame.rows);
      else this.canvasDirtyRows.fill(0);
      const iter = this.rebindRowIter();
      const yPtr = this.frame.work;
      while (this.deps.exports.ghostty_render_state_row_iterator_next_dirty(iter, yPtr)) {
        this.canvasDirtyRows[readU16(this.deps.exports.memory, yPtr)] = 1;
      }
    }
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
    this.readFrame(terminalHandle, true);
    const resized = target.ensureSize(this.frame.columns, this.frame.rows);
    // A different frame (even one already sized) may have missed updates, as
    // may this one if a Canvas frame consumed the damage in between.
    const fullRedraw = resized || target.dirtyRows !== this._soaDirtyRows || this.dirty === RenderStateDirty.FULL;
    target.beginWrite(fullRedraw, this.dirty !== RenderStateDirty.NONE);
    this._soaDirtyRows = undefined;

    target.defaultForeground = this.frame.foreground;
    target.defaultBackground = this.frame.background;
    target.cursorColor = this.frame.cursorColor;
    const { x, y, hasValue, visible } = this.frame.cursor;
    target.cursor = { x, y, visible: hasValue && visible };

    // A new target needs every row even when the engine snapshot is clean. Otherwise
    // let Ghostty walk only the changed rows. With no overscan the index is viewport y.
    const row = this.decodedRow;
    if (fullRedraw) {
      const iter = this.rebindRowIter();
      for (let y = 0; y < this.frame.rows && this.deps.exports.ghostty_render_state_row_iterator_next(iter); y++) {
        this.rowReader.read(iter, this.frame.columns, row);
        writeRow(row, y * this.frame.columns, target);
      }
    } else if (this.dirty !== RenderStateDirty.NONE) {
      const iter = this.rebindRowIter();
      const yPtr = this.frame.work;
      while (this.deps.exports.ghostty_render_state_row_iterator_next_dirty(iter, yPtr)) {
        const y = readU16(this.deps.exports.memory, yPtr);
        target.dirtyRows[y] = 1;
        this.rowReader.read(iter, this.frame.columns, row);
        writeRow(row, y * this.frame.columns, target);
      }
    }

    target.endWrite();
    this._soaDirtyRows = target.dirtyRows;
    return this.dirty;
  }

  override clearDirty(): void {
    super.clearDirty();
    this._soaDirtyRows?.fill(0);
  }

  /** True if row `y` is dirty (cached from the last `update()`). */
  isRowDirty(y: number): boolean {
    if (!Number.isInteger(y) || y < 0 || y >= this.frame.rows) return false;
    if (this.dirty === RenderStateDirty.FULL) return true;
    if (this._soaDirtyRows) return this._soaDirtyRows[y] !== 0;
    return this.dirty === RenderStateDirty.PARTIAL && this.canvasDirtyRows[y] !== 0;
  }

  /** Copy row `y` on first access in this snapshot. */
  getRow(y: number): RenderCell[] | null {
    this.assertAlive();
    if (!Number.isInteger(y) || y < 0 || y >= this.frame.rows) return null;
    return this.rowCache[y] ??= renderCellsOf(this.readRow(y));
  }

  /** @internal During a paint, overwrite a renderer-owned row without retaining a second object grid. */
  paintRow(y: number, into: GhosttyCell[]): GhosttyCell[] | null {
    this.assertAlive();
    if (!Number.isInteger(y) || y < 0 || y >= this.frame.rows) return null;
    const row = this.readRow(y);
    into.length = row.columns;
    for (let x = 0; x < row.columns; x++) {
      const cell = into[x] ??= {
        codepoint: 0, fg_r: 0, fg_g: 0, fg_b: 0, bg_r: 0, bg_g: 0, bg_b: 0,
        flags: 0, width: 1, hyperlink_id: 0, grapheme_len: 0, grapheme: undefined,
      };
      const own = row.ownColors[x];
      const fg = own & OWN_FOREGROUND ? row.foregrounds[x] : this.frame.foreground;
      const bg = own & OWN_BACKGROUND ? row.backgrounds[x] : this.frame.background;
      cell.codepoint = row.codepoints[x];
      cell.fg_r = fg & 255;
      cell.fg_g = (fg >>> 8) & 255;
      cell.fg_b = (fg >>> 16) & 255;
      cell.bg_r = bg & 255;
      cell.bg_g = (bg >>> 8) & 255;
      cell.bg_b = (bg >>> 16) & 255;
      cell.flags = row.styles[x];
      cell.width = row.widths[x];
      cell.hyperlink_id = row.hyperlinks[x];
      cell.grapheme_len = Math.max(0, row.graphemeLengths[x] - 1);
      cell.grapheme = cell.grapheme_len ? row.grapheme(x) : undefined;
    }
    return into;
  }

  /** Read flags from the same snapshot as the cells. Ordinary paints need neither flag. */
  getRowWrap(y: number): RowWrap | undefined {
    this.assertAlive();
    if (!Number.isInteger(y) || y < 0 || y >= this.frame.rows) return undefined;
    if (this.wrapCache[y]) return this.wrapCache[y];
    const iter = this.positionRow(y);
    const ex = this.deps.exports;
    const out = this.frame.work;
    check("ghostty_render_state_row_get(RAW)", ex.ghostty_render_state_row_get(iter, GhosttyRenderStateRowData.RAW, out));
    return this.wrapCache[y] = this.decodeRowWrap(readU64(ex.memory, out));
  }

  /** @internal GhosttyRow is opaque. Query both screen.h flags in one call for live and historical rows. */
  decodeRowWrap(raw: bigint): RowWrap {
    this.assertAlive();
    return rowWrap(this.deps.exports, raw, this.frame.work);
  }

  /**
   * @internal Copy multi-codepoint cells for a buffer line from the same frame as getRow().
   * A grid reference would read the live terminal, which can already contain the next write.
   */
  getRowGraphemes(y: number): string[] {
    this.assertAlive();
    const result: string[] = [];
    if (!Number.isInteger(y) || y < 0 || y >= this.frame.rows) return result;
    const row = this.readRow(y);
    for (let x = 0; x < row.columns; x++) {
      if (row.graphemeLengths[x] > 1) result[x] = row.grapheme(x);
    }
    return result;
  }

  /** @internal Drop decoded copies and any pending frame when updating or suspending the display. */
  override releaseCachedRows(): void {
    this.held = undefined;
    this.iteratorY = this.decodedY = -1;
    this.rowCache.length = 0;
    this.wrapCache.length = 0;
    super.releaseCachedRows();
  }

  /** Free the WASM render-state handle and any iterator/scratch slots. */
  override dispose(): void {
    if (this._disposed) return;
    this._soaDirtyRows = undefined;
    this.reader?.dispose();
    this.reader = this.decoded = undefined;
    if (this.rowIter !== undefined) {
      this.deps.exports.ghostty_render_state_row_iterator_free(this.rowIter);
    }
    super.dispose();
  }

  /** @internal Called during parsing. Ghostty's rendering guide permits exactly this snapshot
   * at the start of a hold. Leave decoding, drawing and dirty acknowledgement to the renderer. */
  onRenderHold(terminalHandle: number, held: boolean): void {
    if (!held) {
      this.held = "released";
      return;
    }
    // Even the first hold can follow completed text in this same write.
    // A second start can supersede a hold that DECCOLM silently ended.
    const first = this.held === undefined;
    super.capture(terminalHandle);
    this.held = first ? "first" : "captured";
  }

  /** @internal A completed frame is ready even though the next update is still open. */
  override get hasHeldFrame(): boolean { return this.held !== undefined && this.held !== "released"; }

  /** A clean first hold needs no paint. Cursor motion and appearance can
   * change without dirtying a row, so compare those fields as well. */
  prepareHeldFrame(): boolean {
    if (this.held !== "first") return this.hasHeldFrame;
    const { columns, rows, cursor, foreground, background, cursorColor } = this.frame;
    this.dirty = this.frame.read(this.handle, true);
    const next = this.frame.cursor;
    if (this.dirty === RenderStateDirty.NONE && columns === this.frame.columns && rows === this.frame.rows &&
        foreground === this.frame.foreground && background === this.frame.background && cursorColor === this.frame.cursorColor &&
        cursor.x === next.x && cursor.y === next.y && cursor.hasValue === next.hasValue &&
        cursor.visible === next.visible && cursor.blinking === next.blinking && cursor.visualStyle === next.visualStyle) {
      this.held = undefined;
      return false;
    }
    this.held = "prepared";
    return true;
  }

  private readFrame(terminalHandle: number, paint: boolean): void {
    if (!this.hasHeldFrame) {
      super.update(terminalHandle, paint);
      return;
    }
    if (this.held !== "prepared") this.dirty = this.frame.read(this.handle, paint);
    this.releaseCachedRows();
  }

  /** A top-to-bottom paint walks the iterator once. A backward lookup rebinds it. */
  private positionRow(y: number): number {
    if (this.iteratorY === y) return this.rowIter!;
    const previous = this.iteratorY < y ? this.iteratorY : -1;
    // If a read fails, the next attempt must start from a known position.
    this.iteratorY = -1;
    const iter = previous < 0 ? this.rebindRowIter() : this.rowIter!;
    for (let i = previous + 1; i <= y; i++) {
      if (!this.deps.exports.ghostty_render_state_row_iterator_next(iter)) {
        throw new Error("Render-state iterator ended before the requested row");
      }
    }
    this.iteratorY = y;
    return iter;
  }

  private readRow(y: number): RowCells {
    if (this.decodedY === y) return this.decodedRow;
    this.decodedY = -1;
    this.rowReader.read(this.positionRow(y), this.frame.columns, this.decodedRow);
    this.decodedY = y;
    return this.decodedRow;
  }

  // ─── Internal: handle/scratch lifecycle ────────────────────────────────

  private ensureRowIter(): number {
    if (this.rowIter !== undefined) return this.rowIter;
    const ex = this.deps.exports;
    this.rowIter = createHandle(ex, "ghostty_render_state_row_iterator_new", (slot) => ex.ghostty_render_state_row_iterator_new(0, slot));
    return this.rowIter;
  }

  /** ROW_ITERATOR binds a new iterator or rewinds an existing one to the current snapshot. */
  private rebindRowIter(): number {
    const iter = this.ensureRowIter();
    const u32Ptr = this.frame.work;
    writeU32(this.deps.exports.memory, u32Ptr, iter);
    check(
      "ghostty_render_state_get(ROW_ITERATOR)",
      this.deps.exports.ghostty_render_state_get(this.handle, RenderStateData.ROW_ITERATOR, u32Ptr),
    );
    return iter;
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
