/**
 * @module engine/vt/row-cells
 *
 * One row of a render-state snapshot, read in bulk: the one reader both renderers use, the GPU frame
 * (`RenderState.updateInto`) and the Canvas rows (`RenderState.paintRow`).
 *
 * `GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW` (`render.h`) gives a row's packed cells in one call, "the bulk alternative
 * to iterating cells one at a time" for "callers with expensive call boundaries (e.g. WebAssembly embedders)". A cell
 * whose raw value says it has the default style and a plain codepoint needs nothing more. Only the others are read
 * through the row-cells iterator: a styled cell's resolved colors and style flags (once per style in a row; style ids
 * are a page's, and a row is in one page), a palette fill, and a cell's extra codepoints.
 *
 * The raw value's bit positions are not frozen by the ABI, so they come from the loaded module's manifest
 * (`wasm/manifest.ts`), and every cell is placed by its column.
 */
import { allocZeroedBytes, freeBytes } from "../../wasm/alloc.ts";
import {
  GhosttyCellsViewLayout,
  GhosttyStyleLayout,
  GhosttyCellContentTag as CellContentTag,
  GhosttyRenderStateRowCellsData as RowCellsData,
  GhosttyRenderStateRowData as RowData,
  GhosttyResult,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { GRAPHEME_BYTES, GraphemeBuffer } from "../../wasm/graphemes.ts";
import { createHandle } from "../../wasm/conventions.ts";
import { cellFields, readBits, type CellFields } from "../../wasm/manifest.ts";
import { check } from "../../wasm/result.ts";
import { CellFlags, cellWidth, opaqueRgb, packRgb } from "../types.ts";
import { readStyleFlagsFromView } from "./style.ts";

/** `ownColors` bit: the cell has a foreground color of its own; otherwise draw the default foreground. */
export const OWN_FOREGROUND = 1;
/** `ownColors` bit: the cell has a background color of its own; otherwise draw the default background. */
export const OWN_BACKGROUND = 2;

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

  /** Extra codepoints belong to this row's snapshot, even while another update is in progress. */
  grapheme(x: number): string {
    let text = "";
    const start = this.graphemeStarts[x];
    for (let i = 0; i < this.graphemeLengths[x]; i++) text += String.fromCodePoint(this.graphemeCodepoints[start + i]);
    return text;
  }
}

// Read the cells view and bind the handle before selecting a cell. The
// per-cell colors can then reuse those eight bytes. Similarly, consume the
// style count before the grapheme reader writes its header. The two tables
// live for the reader's lifetime and contain offsets, never borrowed views.
const VIEW = 0;
const CELLS_SLOT = VIEW;
const FOREGROUND = VIEW;
const BACKGROUND = FOREGROUND + 4;
const STYLE = BACKGROUND + 4;
const KEYS = STYLE + GhosttyStyleLayout.size;
const VALUES = KEYS + 3 * 4;
const GRAPHEMES = VALUES + 3 * 4;
const WRITTEN = GRAPHEMES;

/** Reads the row a render-state row iterator is on into a {@link RowCells}. */
export class RowCellsReader {
  private readonly exports: GhosttyExports;
  private readonly rowCells: number;
  private readonly scratch: number;
  private readonly scratchSize: number;
  private readonly graphemes: GraphemeBuffer;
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

    this.scratchSize = GRAPHEMES + GRAPHEME_BYTES;
    this.scratch = allocZeroedBytes(exports, this.scratchSize);
    this.graphemes = new GraphemeBuffer(exports, this.scratch + GRAPHEMES);
    try {
      const table = new DataView(exports.memory.buffer, this.scratch, this.scratchSize);
      for (const [i, [key, at]] of [
        [RowCellsData.STYLE, STYLE],
        [RowCellsData.FG_COLOR, FOREGROUND],
        [RowCellsData.BG_COLOR, BACKGROUND],
      ].entries()) {
        table.setUint32(KEYS + i * 4, key, true);
        table.setUint32(VALUES + i * 4, this.scratch + at, true);
      }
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
    const cells = this.data.getUint32(view + GhosttyCellsViewLayout.offset.ptr, true);
    const count = Math.min(this.data.getUint32(view + GhosttyCellsViewLayout.offset.len, true), columns);

    let iteratorBound = false;
    let paletteIndex = -1, paletteColor = 0;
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

      // EL and ED can fill a whole row. For an unstyled blank the native
      // getter uses the raw RGB directly or looks up the frame's palette
      // (vt-1.1.0, src/terminal/c/render.zig). Keep a palette hit local
      // to this row. OSC 4 can change the next snapshot's answer.
      const palette = !styleId && tag === CellContentTag.BG_COLOR_PALETTE
        ? readBits(low, high, this.fields.palette) : -1;
      if ((!styleId && tag === CellContentTag.BG_COLOR_RGB) || (palette >= 0 && palette === paletteIndex)) {
        into.ownColors[x] = OWN_BACKGROUND;
        into.styles[x] = CellFlags.EXPLICIT_BACKGROUND;
        into.backgrounds[x] = palette >= 0 ? paletteColor : opaqueRgb(
          readBits(low, high, this.fields.red),
          readBits(low, high, this.fields.green),
          readBits(low, high, this.fields.blue),
        );
        continue;
      }

      // Only select a cell for values the packed row and this row's styles cannot answer.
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
      if (!text) {
        this.readColors(x, styleId !== 0, into);
        if (palette >= 0 && into.ownColors[x] === OWN_BACKGROUND) {
          paletteIndex = palette;
          paletteColor = into.backgrounds[x];
        }
      }
      else if (styleId !== 0) this.applyStyle(x, styleId, into);
      const length = grapheme ? this.graphemes.read(this.rowCells) : 0;
      // A call may have grown memory, which replaces the buffer the views read; the cells stay where they were.
      this.refreshViews();
      if (length) into.addGrapheme(x, this.words, this.graphemes.start, length);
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
    this.graphemes.dispose();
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
    let written = 0;
    let flags = 0;
    if (styled) {
      const result = ex.ghostty_render_state_row_cells_get_multi(
        this.rowCells, 3, this.scratch + KEYS, this.scratch + VALUES, this.scratch + WRITTEN,
      );
      this.refreshViews();
      written = this.data.getUint32(this.scratch + WRITTEN, true);
      if (result !== GhosttyResult.NO_VALUE || (written !== 1 && written !== 2)) {
        check("ghostty_render_state_row_cells_get_multi", result);
        if (written !== 3) throw new Error("Incomplete cell style");
      }
      flags = readStyleFlagsFromView(this.data, this.scratch + STYLE);
    }
    // get_multi stops at the first absent field. If foreground was absent,
    // background is still unknown. An erased palette cell needs only this read.
    const foreground = written >= 2;
    let background = written === 3;
    if (!foreground) {
      const result = ex.ghostty_render_state_row_cells_get(this.rowCells, RowCellsData.BG_COLOR, this.scratch + BACKGROUND);
      if (result !== GhosttyResult.NO_VALUE) check("ghostty_render_state_row_cells_get(BG_COLOR)", result);
      background = result === GhosttyResult.SUCCESS;
      this.refreshViews();
    }
    into.foregrounds[x] = foreground ? packRgb(this.bytes, this.scratch + FOREGROUND) : 0;
    into.backgrounds[x] = background ? packRgb(this.bytes, this.scratch + BACKGROUND) : 0;
    into.ownColors[x] = (foreground ? OWN_FOREGROUND : 0) | (background ? OWN_BACKGROUND : 0);
    into.styles[x] = background ? flags | CellFlags.EXPLICIT_BACKGROUND : flags;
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
