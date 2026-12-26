/**
 * @module engine/vt/row-cells
 *
 * One row of a render-state snapshot, read in bulk: the one reader both renderers use, the GPU frame
 * (`RenderState.updateInto`) and the Canvas rows (`RenderState.getRow`).
 *
 * `GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW` (`render.h`) gives a row's packed cells in one call, "the bulk alternative
 * to iterating cells one at a time" for "callers with expensive call boundaries (e.g. WebAssembly embedders)". A cell
 * whose raw value says it has the default style and a plain codepoint needs nothing more. Only the others are read
 * through the row-cells iterator: a styled cell's resolved colors and style flags (once per style in a row; style ids
 * are a page's, and a row is in one page), a background-only cell's color, and a cell's extra codepoints.
 *
 * The raw value's bit positions are not frozen by the ABI, so they come from the loaded module's manifest
 * (`wasm/manifest.ts`), and every cell is placed by its column.
 */
import { allocZeroedBytes, freeBytes } from "../../wasm/alloc.ts";
import {
  GhosttyCellContentTag as CellContentTag,
  GhosttyCellWide as CellWide,
  GhosttyRenderStateRowCellsData as RowCellsData,
  GhosttyRenderStateRowData as RowData,
  GhosttyResult,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { createHandle } from "../../wasm/conventions.ts";
import { packedField, readBits } from "../../wasm/manifest.ts";
import { offsetOf, sizeOf } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { readStyleFlagsFromView } from "./style.ts";

/** `ownColors` bit: the cell has a foreground color of its own; otherwise draw the default foreground. */
export const OWN_FOREGROUND = 1;
/** `ownColors` bit: the cell has a background color of its own; otherwise draw the default background. */
export const OWN_BACKGROUND = 2;

/** A `GhosttyColorRgb` (3 bytes) as one number: R | G << 8 | B << 16 | 0xff << 24, the GPU frame's packing. */
export function packRgb(bytes: Uint8Array, pointer: number): number {
  return (bytes[pointer] | (bytes[pointer + 1] << 8) | (bytes[pointer + 2] << 16) | 0xff000000) >>> 0;
}

/** One decoded row, by column. Reused from row to row: its arrays grow and are overwritten, never reallocated per row. */
export class RowCells {
  columns = 0;
  codepoints = new Uint32Array(0);
  /** 1 for a narrow cell, 2 for a wide one, 0 for a wide cell's spacer. */
  widths = new Uint8Array(0);
  foregrounds = new Uint32Array(0);
  backgrounds = new Uint32Array(0);
  /** `OWN_FOREGROUND | OWN_BACKGROUND`: which of `foregrounds` and `backgrounds` hold a color. */
  ownColors = new Uint8Array(0);
  /** `CellFlags`, from the cell's style. */
  styles = new Uint16Array(0);
  hyperlinks = new Uint8Array(0);
  /** Codepoints in the cell, its base included: 0 for no text, 1 for one codepoint. */
  graphemeLengths = new Uint16Array(0);
  /** Where a cell of more than one codepoint starts in `graphemeCodepoints`. */
  graphemeStarts = new Uint32Array(0);
  graphemeCodepoints = new Uint32Array(64);
  graphemeCount = 0;

  /** Size the row for `columns` cells and forget the last row's graphemes. */
  reset(columns: number): void {
    if (columns > this.codepoints.length) {
      this.codepoints = new Uint32Array(columns);
      this.widths = new Uint8Array(columns);
      this.foregrounds = new Uint32Array(columns);
      this.backgrounds = new Uint32Array(columns);
      this.ownColors = new Uint8Array(columns);
      this.styles = new Uint16Array(columns);
      this.hyperlinks = new Uint8Array(columns);
      this.graphemeLengths = new Uint16Array(columns);
      this.graphemeStarts = new Uint32Array(columns);
    }
    this.columns = columns;
    this.graphemeCount = 0;
  }

  /** Keep a cell's codepoints, copied out of WebAssembly memory before the next render-state update. */
  addGrapheme(column: number, source: Uint32Array, offset: number, length: number): void {
    if (this.graphemeCount + length > this.graphemeCodepoints.length) {
      let capacity = this.graphemeCodepoints.length * 2;
      while (capacity < this.graphemeCount + length) capacity *= 2;
      const grown = new Uint32Array(capacity);
      grown.set(this.graphemeCodepoints.subarray(0, this.graphemeCount));
      this.graphemeCodepoints = grown;
    }
    this.graphemeCodepoints.set(source.subarray(offset, offset + length), this.graphemeCount);
    this.graphemeStarts[column] = this.graphemeCount;
    this.graphemeLengths[column] = length;
    this.graphemeCount += length;
  }
}

/** The same packed cell layout describes both render snapshots and individual grid references. */
export function cellFields(exports: GhosttyExports) {
  return {
    contentTag: packedField(exports, "GhosttyCell", "content_tag"),
    codepoint: packedField(exports, "GhosttyCell", "content", "CODEPOINT", "codepoint"),
    styleId: packedField(exports, "GhosttyCell", "style_id"),
    wide: packedField(exports, "GhosttyCell", "wide"),
    hyperlink: packedField(exports, "GhosttyCell", "hyperlink"),
    semantic: packedField(exports, "GhosttyCell", "semantic_content"),
    palette: packedField(exports, "GhosttyCell", "content", "BG_COLOR_PALETTE", "index"),
    red: packedField(exports, "GhosttyCell", "content", "BG_COLOR_RGB", "r"),
    green: packedField(exports, "GhosttyCell", "content", "BG_COLOR_RGB", "g"),
    blue: packedField(exports, "GhosttyCell", "content", "BG_COLOR_RGB", "b"),
  };
}
export type CellFields = ReturnType<typeof cellFields>;

export function cellWidth(wide: number): 0 | 1 | 2 {
  return wide === CellWide.WIDE ? 2 : wide === CellWide.SPACER_TAIL || wide === CellWide.SPACER_HEAD ? 0 : 1;
}

/** Scratch the reader keeps for its whole life: the cells view, the row-cells handle slot and the per-cell values. */
const VIEW = 0;
const CELLS_SLOT = 8;
const FOREGROUND = 12;
const BACKGROUND = 16;
const STYLE = 20;
const INLINE_CAPACITY = 16;
const INLINE = STYLE + sizeOf("GhosttyStyle") + sizeOf("GhosttyCodepointBuffer");

/** Reads the row a render-state row iterator is on into a {@link RowCells}. */
export class RowCellsReader {
  private readonly exports: GhosttyExports;
  private readonly rowCells: number;
  private readonly scratch: number;
  private readonly scratchSize: number;
  private readonly codepointBuffer: number;
  private graphemes: { pointer: number; capacity: number };
  private disposed = false;

  private readonly fields: CellFields;

  /** The colors and flags of each style read in the current row, by style id. */
  private readonly styleSlots = new Map<number, number>();
  private readonly styleForegrounds: number[] = [];
  private readonly styleBackgrounds: number[] = [];
  private readonly styleOwnColors: number[] = [];
  private readonly styleFlags: number[] = [];

  private buffer?: ArrayBuffer;
  private data!: DataView;
  private bytes!: Uint8Array;
  private words!: Uint32Array;

  constructor(exports: GhosttyExports) {
    this.exports = exports;
    this.fields = cellFields(exports);

    this.scratchSize = INLINE + INLINE_CAPACITY * 4;
    this.scratch = allocZeroedBytes(exports, this.scratchSize);
    this.codepointBuffer = this.scratch + STYLE + sizeOf("GhosttyStyle");
    this.graphemes = { pointer: this.scratch + INLINE, capacity: INLINE_CAPACITY };
    try {
      this.rowCells = createHandle(exports, "ghostty_render_state_row_cells_new", slot => exports.ghostty_render_state_row_cells_new(0, slot));
    } catch (error) {
      freeBytes(exports, this.scratch, this.scratchSize);
      throw error;
    }
  }

  /**
   * Read the row `rowIterator` is on, `columns` cells wide. Valid until the render state is next updated; `into` holds
   * copies, graphemes included.
   */
  read(rowIterator: number, columns: number, into: RowCells): void {
    const ex = this.exports;
    into.reset(columns);
    this.styleSlots.clear();
    this.styleForegrounds.length = this.styleBackgrounds.length = this.styleOwnColors.length = this.styleFlags.length = 0;

    const view = this.scratch + VIEW;
    check("ghostty_render_state_row_get(CELLS_RAW)", ex.ghostty_render_state_row_get(rowIterator, RowData.CELLS_RAW, view));
    this.refreshViews();
    const cells = this.data.getUint32(view + offsetOf("GhosttyCellsView", "ptr"), true);
    const count = Math.min(this.data.getUint32(view + offsetOf("GhosttyCellsView", "len"), true), columns);

    let iteratorBound = false;
    for (let x = 0; x < count; x++) {
      const at = cells + x * 8;
      const low = this.data.getUint32(at, true);
      const high = this.data.getUint32(at + 4, true);
      const tag = readBits(low, high, this.fields.contentTag);
      const styleId = readBits(low, high, this.fields.styleId);
      const text = tag === CellContentTag.CODEPOINT || tag === CellContentTag.CODEPOINT_GRAPHEME;
      const codepoint = text ? readBits(low, high, this.fields.codepoint) : 0;
      const wide = readBits(low, high, this.fields.wide);

      into.codepoints[x] = codepoint;
      into.widths[x] = cellWidth(wide);
      into.hyperlinks[x] = readBits(low, high, this.fields.hyperlink);
      into.graphemeLengths[x] = codepoint !== 0 ? 1 : 0;
      into.graphemeStarts[x] = 0;
      into.ownColors[x] = 0;
      into.styles[x] = 0;
      if (styleId === 0 && tag === CellContentTag.CODEPOINT) continue;

      // Select the cell only for what the raw value cannot answer: a background-only cell's color, a style this row
      // has not read yet, and extra codepoints. A cell of a style already read copies it and makes no call.
      const grapheme = tag === CellContentTag.CODEPOINT_GRAPHEME;
      if (!text || grapheme || !this.styleSlots.has(styleId)) {
        if (!iteratorBound) {
          // row_get(CELLS) fills the row-cells handle the slot names with this row.
          this.data.setUint32(this.scratch + CELLS_SLOT, this.rowCells, true);
          check("ghostty_render_state_row_get(CELLS)", ex.ghostty_render_state_row_get(rowIterator, RowData.CELLS, this.scratch + CELLS_SLOT));
          iteratorBound = true;
        }
        check("ghostty_render_state_row_cells_select", ex.ghostty_render_state_row_cells_select(this.rowCells, x));
      }
      if (!text) this.readColors(x, styleId !== 0, into);
      else if (styleId !== 0) this.applyStyle(x, styleId, into);
      if (grapheme) this.readGraphemes(x, into);
      // A call may have grown memory, which replaces the buffer the views read; the cells stay where they were.
      this.refreshViews();
    }
    for (let x = count; x < columns; x++) {
      into.codepoints[x] = 0;
      into.widths[x] = 1;
      into.hyperlinks[x] = 0;
      into.graphemeLengths[x] = 0;
      into.graphemeStarts[x] = 0;
      into.ownColors[x] = 0;
      into.styles[x] = 0;
    }
  }

  /** Free the row-cells handle and the scratch. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.exports.ghostty_render_state_row_cells_free(this.rowCells);
    freeBytes(this.exports, this.scratch, this.scratchSize);
    if (this.graphemes.capacity > INLINE_CAPACITY) freeBytes(this.exports, this.graphemes.pointer, this.graphemes.capacity * 4);
  }

  /** A styled text cell: its style's colors and flags, read for the first cell of that style in the row. */
  private applyStyle(x: number, styleId: number, into: RowCells): void {
    let slot = this.styleSlots.get(styleId);
    if (slot === undefined) {
      this.readColors(x, true, into);
      slot = this.styleFlags.length;
      this.styleSlots.set(styleId, slot);
      this.styleForegrounds.push(into.foregrounds[x]);
      this.styleBackgrounds.push(into.backgrounds[x]);
      this.styleOwnColors.push(into.ownColors[x]);
      this.styleFlags.push(into.styles[x]);
      return;
    }
    into.foregrounds[x] = this.styleForegrounds[slot];
    into.backgrounds[x] = this.styleBackgrounds[slot];
    into.ownColors[x] = this.styleOwnColors[slot];
    into.styles[x] = this.styleFlags[slot];
  }

  /** The selected cell's resolved colors (`FG_COLOR`, `BG_COLOR`: `GHOSTTY_NO_VALUE` for none) and, if styled, flags. */
  private readColors(x: number, styled: boolean, into: RowCells): void {
    const ex = this.exports;
    const foreground = ex.ghostty_render_state_row_cells_get(this.rowCells, RowCellsData.FG_COLOR, this.scratch + FOREGROUND);
    const background = ex.ghostty_render_state_row_cells_get(this.rowCells, RowCellsData.BG_COLOR, this.scratch + BACKGROUND);
    let flags = 0;
    if (styled) {
      // GhosttyStyle is a frozen 16-byte struct with no size field: zeroing it is all it needs.
      this.refreshViews();
      this.bytes.fill(0, this.scratch + STYLE, this.scratch + STYLE + sizeOf("GhosttyStyle"));
      if (ex.ghostty_render_state_row_cells_get(this.rowCells, RowCellsData.STYLE, this.scratch + STYLE) === GhosttyResult.SUCCESS) {
        this.refreshViews();
        flags = readStyleFlagsFromView(this.data, this.scratch + STYLE);
      }
    }
    this.refreshViews();
    into.foregrounds[x] = foreground === GhosttyResult.SUCCESS ? packRgb(this.bytes, this.scratch + FOREGROUND) : 0;
    into.backgrounds[x] = background === GhosttyResult.SUCCESS ? packRgb(this.bytes, this.scratch + BACKGROUND) : 0;
    into.ownColors[x] = (foreground === GhosttyResult.SUCCESS ? OWN_FOREGROUND : 0) | (background === GhosttyResult.SUCCESS ? OWN_BACKGROUND : 0);
    into.styles[x] = flags;
  }

  /** The selected cell's codepoints (`GRAPHEMES_BUF`), retried once with room for all of them. */
  private readGraphemes(x: number, into: RowCells): void {
    const ex = this.exports;
    const buffer = this.codepointBuffer;
    for (let attempt = 0; attempt < 2; attempt++) {
      this.refreshViews();
      this.data.setUint32(buffer + offsetOf("GhosttyCodepointBuffer", "ptr"), this.graphemes.pointer, true);
      this.data.setUint32(buffer + offsetOf("GhosttyCodepointBuffer", "cap"), this.graphemes.capacity, true);
      this.data.setUint32(buffer + offsetOf("GhosttyCodepointBuffer", "len"), 0, true);
      const result = ex.ghostty_render_state_row_cells_get(this.rowCells, RowCellsData.GRAPHEMES_BUF, buffer);
      this.refreshViews();
      const length = this.data.getUint32(buffer + offsetOf("GhosttyCodepointBuffer", "len"), true);
      if (result === GhosttyResult.OUT_OF_SPACE && attempt === 0) {
        const capacity = Math.max(length, this.graphemes.capacity * 2);
        const pointer = allocZeroedBytes(ex, capacity * 4);
        if (this.graphemes.capacity > INLINE_CAPACITY) freeBytes(ex, this.graphemes.pointer, this.graphemes.capacity * 4);
        this.graphemes = { pointer, capacity };
        continue;
      }
      check("ghostty_render_state_row_cells_get(GRAPHEMES_BUF)", result);
      into.addGrapheme(x, this.words, this.graphemes.pointer >>> 2, length);
      return;
    }
  }

  private refreshViews(): void {
    const buffer = this.exports.memory.buffer;
    if (this.buffer === buffer) return;
    this.buffer = buffer;
    this.data = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
    this.words = new Uint32Array(buffer);
  }
}
