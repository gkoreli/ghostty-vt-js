/** Random access outside the render snapshot. Never scroll the viewport to answer a buffer read. */
import { GhosttyCellContentTag as Tag, GhosttyCellData as Data, GhosttyResult, type GhosttyExports } from "../../wasm/abi.ts";
import type { ScratchBuffer } from "../../wasm/conventions.ts";
import { readBits } from "../../wasm/manifest.ts";
import { offsetOf, readU32, readU64, sizeOf } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { PointTag, styleToFlags, type GhosttyCell, type RenderStateColors, type RGB } from "../types.ts";
import { cellWidth, type CellFields } from "./row-cells.ts";
import { readStyle, resolveStyleColor } from "./style.ts";

const REF = sizeOf("GhosttyPoint");
const CELL = REF + sizeOf("GhosttyGridRef");
const STYLE = CELL + sizeOf("GhosttyCell");
const EXTRA = STYLE + sizeOf("GhosttyStyle");
const X = offsetOf("GhosttyPoint", "value") + offsetOf("GhosttyPointCoordinate", "x");
const Y = offsetOf("GhosttyPoint", "value") + offsetOf("GhosttyPointCoordinate", "y");

function historyPoint(view: DataView, point: number, offset: number) {
  view.setUint32(point + offsetOf("GhosttyPoint", "tag"), PointTag.HISTORY, true);
  view.setUint32(point + Y, offset, true);
}

/** Resolve one history row for buffer inspection. Leave the renderer's cell-only walk unchanged. */
export function historyRowValue(ex: GhosttyExports, terminal: number, offset: number, scratch: ScratchBuffer): bigint {
  return scratch.with(CELL + sizeOf("GhosttyRow"), point => {
    const view = new DataView(ex.memory.buffer);
    historyPoint(view, point, offset);
    view.setUint16(point + X, 0, true);
    check("ghostty_terminal_grid_ref", ex.ghostty_terminal_grid_ref(terminal, point, point + REF));
    check("ghostty_grid_ref_row", ex.ghostty_grid_ref_row(point + REF, point + CELL));
    return readU64(ex.memory, point + CELL);
  });
}

interface Paint { fg: RGB; bg: RGB; flags: number }

export function historyRow(
  ex: GhosttyExports, terminal: number, offset: number, columns: number,
  colors: RenderStateColors, fields: CellFields, scratch: ScratchBuffer,
): GhosttyCell[] | null {
  return scratch.with(EXTRA + 4, (point) => {
    const ref = point + REF, cell = point + CELL, style = point + STYLE, extra = point + EXTRA;
    let view = new DataView(ex.memory.buffer);
    historyPoint(view, point, offset);
    const defaults = { fg: colors.foreground, bg: colors.background, flags: 0 };
    // Style IDs belong to one page. A row is on one page, so forget its IDs at the end of the row.
    const styles = new Map<number, Paint>();
    const cells: GhosttyCell[] = [];
    let padding = false;
    for (let x = 0; x < columns; x++) {
      let low = 0, high = 0;
      if (!padding) {
        if (view.buffer !== ex.memory.buffer) view = new DataView(ex.memory.buffer);
        view.setUint16(point + X, x, true);
        // Each reference is borrowed from the terminal and consumed before resolving the next.
        if (ex.ghostty_terminal_grid_ref(terminal, point, ref) !== GhosttyResult.SUCCESS) {
          if (x === 0) return null;
          padding = true;
        } else {
          check("ghostty_grid_ref_cell", ex.ghostty_grid_ref_cell(ref, cell));
          if (view.buffer !== ex.memory.buffer) view = new DataView(ex.memory.buffer);
          low = view.getUint32(cell, true);
          high = view.getUint32(cell + 4, true);
        }
      }
      const tag = readBits(low, high, fields.contentTag);
      const id = readBits(low, high, fields.styleId);
      let paint = id === 0 ? defaults : styles.get(id);
      if (!paint) {
        check("ghostty_grid_ref_style", ex.ghostty_grid_ref_style(ref, style));
        const value = readStyle(ex.memory, style);
        paint = {
          fg: resolveStyleColor(value.fgColor, colors.palette, defaults.fg),
          bg: resolveStyleColor(value.bgColor, colors.palette, defaults.bg),
          flags: styleToFlags(value),
        };
        styles.set(id, paint);
      }
      const { fg, flags } = paint;
      let bg = paint.bg;
      let graphemeLength = 0;
      const text = tag === Tag.CODEPOINT || tag === Tag.CODEPOINT_GRAPHEME;
      if (!text) {
        // An erased cell can keep its background in the content union even with style ID zero.
        const rgb = tag === Tag.BG_COLOR_RGB;
        const raw = (BigInt(high) << 32n) | BigInt(low);
        check("ghostty_cell_get", ex.ghostty_cell_get(raw, rgb ? Data.COLOR_RGB : Data.COLOR_PALETTE, extra));
        const bytes = new Uint8Array(ex.memory.buffer, extra, 3);
        bg = rgb ? { r: bytes[0], g: bytes[1], b: bytes[2] } : colors.palette[bytes[0]];
      } else if (tag === Tag.CODEPOINT_GRAPHEME) {
        // Only the number of additional Unicode scalars belongs in GhosttyCell. Text and URIs stay lazy.
        const result = ex.ghostty_grid_ref_graphemes(ref, 0, 0, extra);
        if (result !== GhosttyResult.OUT_OF_SPACE) check("ghostty_grid_ref_graphemes", result);
        graphemeLength = Math.max(0, readU32(ex.memory, extra) - 1);
      }
      cells.push({
        codepoint: text ? readBits(low, high, fields.codepoint) : 0,
        fg_r: fg.r, fg_g: fg.g, fg_b: fg.b,
        bg_r: bg.r, bg_g: bg.g, bg_b: bg.b,
        flags, width: cellWidth(readBits(low, high, fields.wide)),
        hyperlink_id: readBits(low, high, fields.hyperlink), grapheme_len: graphemeLength,
      });
    }
    return cells;
  });
}
