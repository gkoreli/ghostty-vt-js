/** Random access outside the render snapshot. Never scroll the viewport to answer a buffer read. */
import {
  GhosttyCellContentTag as Tag,
  GhosttyResult,
  GhosttyRowData as RowData,
  GhosttyTerminalData as TerminalData,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import type { ScratchBuffer } from "../../wasm/conventions.ts";
import { packedField, readBits } from "../../wasm/manifest.ts";
import { offsetOf, readU32, sizeOf } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { PointTag, styleToFlags, type GhosttyCell, type RenderStateColors, type RGB } from "../types.ts";
import type { RowWrap } from "./render-state.ts";
import { cellFields, cellWidth } from "./row-cells.ts";
import { readStyle, resolveStyleColor } from "./style.ts";

const REF = sizeOf("GhosttyPoint");
const CELL = REF + sizeOf("GhosttyGridRef");
const STYLE = CELL + sizeOf("GhosttyCell");
const EXTRA = STYLE + sizeOf("GhosttyStyle");
const POINT_TAG = offsetOf("GhosttyPoint", "tag");
const X = offsetOf("GhosttyPoint", "value") + offsetOf("GhosttyPointCoordinate", "x");
const Y = offsetOf("GhosttyPoint", "value") + offsetOf("GhosttyPointCoordinate", "y");

function historyPoint(view: DataView, point: number, offset: number) {
  view.setUint32(point + POINT_TAG, PointTag.HISTORY, true);
  view.setUint32(point + Y, offset, true);
}

export type HistoryColors = Pick<RenderStateColors, "foreground" | "background" | "palette">;
const RGB_SIZE = sizeOf("GhosttyColorRgb");
const PALETTE_COLORS = 256;
const PALETTE_SIZE = PALETTE_COLORS * RGB_SIZE;
/** A full palette and two defaults are the largest history scratch request. */
export const HISTORY_SCRATCH_SIZE = PALETTE_SIZE + 2 * RGB_SIZE;

/** Use the live palette and defaults without updating the renderer's frame. */
export function historyColors(ex: GhosttyExports, terminal: number, reverse: boolean, scratch: ScratchBuffer): HistoryColors {
  return scratch.with(HISTORY_SCRATCH_SIZE, pointer => {
    const fgAt = pointer + PALETTE_SIZE, bgAt = fgAt + RGB_SIZE;
    check("ghostty_terminal_get(COLOR_PALETTE)", ex.ghostty_terminal_get(terminal, TerminalData.COLOR_PALETTE, pointer));
    const fg = ex.ghostty_terminal_get(terminal, TerminalData.COLOR_FOREGROUND, fgAt);
    const bg = ex.ghostty_terminal_get(terminal, TerminalData.COLOR_BACKGROUND, bgAt);
    if (fg !== GhosttyResult.NO_VALUE) check("ghostty_terminal_get(COLOR_FOREGROUND)", fg);
    if (bg !== GhosttyResult.NO_VALUE) check("ghostty_terminal_get(COLOR_BACKGROUND)", bg);
    const bytes = new Uint8Array(ex.memory.buffer);
    const rgb = (at: number) => ({ r: bytes[at], g: bytes[at + 1], b: bytes[at + 2] });
    const foreground = fg === GhosttyResult.NO_VALUE ? { r: 255, g: 255, b: 255 } : rgb(fgAt);
    const background = bg === GhosttyResult.NO_VALUE ? { r: 0, g: 0, b: 0 } : rgb(bgAt);
    const palette = Array.from({ length: PALETTE_COLORS }, (_, index) => rgb(pointer + index * RGB_SIZE));
    return reverse ? { foreground: background, background: foreground, palette } : { foreground, background, palette };
  });
}

/** Fetch wrap flags only for buffer inspection, as opaque row metadata from screen.h. */
export function historyRowWrap(ex: GhosttyExports, terminal: number, offset: number, scratch: ScratchBuffer): RowWrap {
  const keys = CELL + sizeOf("GhosttyRow");
  const values = keys + 8;
  const out = values + 8;
  return scratch.with(out + 2, point => {
    const memory = ex.memory;
    historyPoint(new DataView(memory.buffer), point, offset);
    const ref = point + REF, row = point + CELL;
    check("ghostty_terminal_grid_ref", ex.ghostty_terminal_grid_ref(terminal, point, ref));
    check("ghostty_grid_ref_row", ex.ghostty_grid_ref_row(ref, row));
    const view = new DataView(memory.buffer);
    view.setUint32(point + keys, RowData.WRAP, true);
    view.setUint32(point + keys + 4, RowData.WRAP_CONTINUATION, true);
    view.setUint32(point + values, point + out, true);
    view.setUint32(point + values + 4, point + out + 1, true);
    check("ghostty_row_get_multi", ex.ghostty_row_get_multi(view.getBigUint64(row, true), 2, point + keys, point + values, 0));
    const result = new Uint8Array(memory.buffer);
    return { wrapsToNext: result[point + out] !== 0, continuesPrevious: result[point + out + 1] !== 0 };
  });
}

/** The color-only cell arms, like the codepoint arm, come from the loaded module's manifest. */
export function historyCellFields(ex: GhosttyExports) {
  return {
    ...cellFields(ex),
    paletteIndex: packedField(ex, "GhosttyCell", "content", "BG_COLOR_PALETTE", "index"),
    red: packedField(ex, "GhosttyCell", "content", "BG_COLOR_RGB", "r"),
    green: packedField(ex, "GhosttyCell", "content", "BG_COLOR_RGB", "g"),
    blue: packedField(ex, "GhosttyCell", "content", "BG_COLOR_RGB", "b"),
  };
}
export type HistoryCellFields = ReturnType<typeof historyCellFields>;

interface Paint { fg: RGB; bg: RGB; flags: number }

export function historyRow(
  ex: GhosttyExports, terminal: number, offset: number, columns: number,
  colors: HistoryColors, fields: HistoryCellFields, scratch: ScratchBuffer,
): GhosttyCell[] | null {
  const { memory, ghostty_terminal_grid_ref: resolve, ghostty_grid_ref_cell: readCell } = ex;
  return scratch.with(EXTRA + 4, (point) => {
    const ref = point + REF, cell = point + CELL, style = point + STYLE, extra = point + EXTRA;
    let view = new DataView(memory.buffer);
    let bytes = new Uint8Array(view.buffer);
    const refreshViews = () => {
      // Growing WASM invalidates both views. A detached typed array has length zero.
      if (bytes.length !== 0) return;
      view = new DataView(memory.buffer);
      bytes = new Uint8Array(view.buffer);
    };
    historyPoint(view, point, offset);
    const defaults = { fg: colors.foreground, bg: colors.background, flags: 0 };
    // Style IDs belong to one page. A row is on one page, so forget its IDs at the end of the row.
    let styles: Map<number, Paint> | undefined;
    const cells: GhosttyCell[] = [];
    let x = 0;
    for (; x < columns; x++) {
      view.setUint16(point + X, x, true);
      // The reference is borrowed from the terminal and consumed before resolving the next.
      const found = resolve(terminal, point, ref);
      if (found === GhosttyResult.INVALID_VALUE) {
        if (x === 0) return null;
        break;
      }
      if (found !== GhosttyResult.SUCCESS) check("ghostty_terminal_grid_ref", found);
      const read = readCell(ref, cell);
      if (read !== GhosttyResult.SUCCESS) check("ghostty_grid_ref_cell", read);
      refreshViews();
      const low = view.getUint32(cell, true);
      const high = view.getUint32(cell + 4, true);
      const tag = readBits(low, high, fields.contentTag);
      const id = readBits(low, high, fields.styleId);
      let paint = defaults;
      let otherNativeRead = false;
      if (id !== 0) {
        styles ??= new Map();
        const cached = styles.get(id);
        if (cached) {
          paint = cached;
        } else {
          check("ghostty_grid_ref_style", ex.ghostty_grid_ref_style(ref, style));
          otherNativeRead = true;
          const value = readStyle(memory, style);
          paint = {
            fg: resolveStyleColor(value.fgColor, colors.palette, defaults.fg),
            bg: resolveStyleColor(value.bgColor, colors.palette, defaults.bg),
            flags: styleToFlags(value),
          };
          styles.set(id, paint);
        }
      }
      const { fg, flags } = paint;
      let bg = paint.bg;
      let codepoint = 0, graphemeLength = 0;
      if (tag === Tag.CODEPOINT || tag === Tag.CODEPOINT_GRAPHEME) {
        codepoint = readBits(low, high, fields.codepoint);
        if (tag === Tag.CODEPOINT_GRAPHEME) {
          // The packed cell contains the base codepoint. Fetch the count and leave text and links lazy.
          const result = ex.ghostty_grid_ref_graphemes(ref, 0, 0, extra);
          if (result !== GhosttyResult.OUT_OF_SPACE) check("ghostty_grid_ref_graphemes", result);
          otherNativeRead = true;
          graphemeLength = Math.max(0, readU32(memory, extra) - 1);
        }
      } else if (tag === Tag.BG_COLOR_RGB) {
        bg = { r: readBits(low, high, fields.red), g: readBits(low, high, fields.green), b: readBits(low, high, fields.blue) };
      } else if (tag === Tag.BG_COLOR_PALETTE) {
        bg = colors.palette[readBits(low, high, fields.paletteIndex)];
      }
      cells.push({
        codepoint,
        fg_r: fg.r, fg_g: fg.g, fg_b: fg.b,
        bg_r: bg.r, bg_g: bg.g, bg_b: bg.b,
        flags, width: cellWidth(readBits(low, high, fields.wide)),
        hyperlink_id: readBits(low, high, fields.hyperlink), grapheme_len: graphemeLength,
      });
      if (otherNativeRead) refreshViews();
    }
    // An incompletely reflowed page can be narrower than the current grid.
    const { fg, bg } = defaults;
    for (; x < columns; x++) {
      cells.push({
        codepoint: 0,
        fg_r: fg.r, fg_g: fg.g, fg_b: fg.b,
        bg_r: bg.r, bg_g: bg.g, bg_b: bg.b,
        flags: 0, width: 1, hyperlink_id: 0, grapheme_len: 0,
      });
    }
    return cells;
  });
}
