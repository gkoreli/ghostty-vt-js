import {
  GhosttyGridRefLayout,
  GhosttyPointCoordinateLayout,
  GhosttyPointLayout,
  GhosttyCellContentTag,
  GhosttyCellWide,
  GhosttyRowData,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { withMemory } from "../../wasm/conventions.ts";
import { cellFields, readBits } from "../../wasm/manifest.ts";
import { check } from "../../wasm/result.ts";
import { PointTag } from "../types.ts";

interface GridCell {
  wide: number;
  hasText: boolean;
  styled: boolean;
  linked: boolean;
  background: boolean;
}

const MARGIN_KEYS = [GhosttyRowData.WRAP, GhosttyRowData.STYLED, GhosttyRowData.HYPERLINK];

/** Read facts in screen coordinates without moving the viewport or consuming render damage.
 * The scratch slot is valid only during the callback. Only copied values may escape. */
export interface GridReader {
  cell(x: number, y: number): GridCell;
  wraps(y: number): boolean;
  continues(y: number): boolean;
  /** An ordinary hard line with no styling or links needs no last-cell read. */
  margin(x: number, y: number): { wraps: boolean; end: GridCell } | undefined;
}

export function withGrid<T>(exports: GhosttyExports, terminal: number, read: (grid: GridReader) => T): T {
  let fields: ReturnType<typeof cellFields> | undefined;
  const { memory } = exports;
  const coordinate = GhosttyPointLayout.offset.value;
  const ref = GhosttyPointLayout.size;
  const value = ref + GhosttyGridRefLayout.size;
  const keys = value + 8;
  const offsets = keys + MARGIN_KEYS.length * 4;
  const size = offsets + MARGIN_KEYS.length * 4;
  return withMemory(exports, size, (point) => {
    // Reuse one small view during a walk. A native call can grow memory, even
    // when a reader only requests one row. Rebind before the next access.
    let view = new DataView(memory.buffer, point, size);
    const current = () => {
      if (view.buffer.byteLength === 0) view = new DataView(memory.buffer, point, size);
      return view;
    };
    view.setUint32(GhosttyPointLayout.offset.tag, PointTag.SCREEN, true);
    // The three boolean results can reuse the raw row slot after it is passed by value.
    MARGIN_KEYS.forEach((key, i) => {
      view.setUint32(keys + 4 * i, key, true);
      view.setUint32(offsets + 4 * i, point + value + i, true);
    });
    const seek = (x: number, y: number): void => {
      const at = current();
      at.setUint16(coordinate + GhosttyPointCoordinateLayout.offset.x, x, true);
      at.setUint32(coordinate + GhosttyPointCoordinateLayout.offset.y, y, true);
      check("ghostty_terminal_grid_ref", exports.ghostty_terminal_grid_ref(terminal, point, point + ref));
    };
    const empty = { wide: GhosttyCellWide.NARROW, hasText: false, styled: false, linked: false, background: false };
    const readCell = () => {
      check("ghostty_grid_ref_cell", exports.ghostty_grid_ref_cell(point + ref, point + value));
      const at = current();
      const low = at.getUint32(value, true), high = at.getUint32(value + 4, true);
      if ((low | high) === 0) return empty;
      fields ??= cellFields(exports);
      const tag = readBits(low, high, fields.contentTag);
      const isText = tag === GhosttyCellContentTag.CODEPOINT || tag === GhosttyCellContentTag.CODEPOINT_GRAPHEME;
      return {
        wide: readBits(low, high, fields.wide),
        hasText: isText && readBits(low, high, fields.codepoint) !== 0,
        styled: readBits(low, high, fields.styleId) !== 0,
        linked: readBits(low, high, fields.hyperlink) !== 0,
        background: !isText,
      };
    };
    const row = () => {
      check("ghostty_grid_ref_row", exports.ghostty_grid_ref_row(point + ref, point + value));
      return current().getBigUint64(value, true);
    };
    const flag = (key: number) => {
      check("ghostty_row_get", exports.ghostty_row_get(row(), key, point + value));
      return current().getUint8(value) !== 0;
    };
    return read({
      cell(x, y) { seek(x, y); return readCell(); },
      wraps(y) { seek(0, y); return flag(GhosttyRowData.WRAP); },
      continues(y) { seek(0, y); return flag(GhosttyRowData.WRAP_CONTINUATION); },
      margin(x, y) {
        seek(x, y);
        check("ghostty_row_get_multi", exports.ghostty_row_get_multi(
          row(), MARGIN_KEYS.length, point + keys, point + offsets, 0,
        ));
        // STYLED and HYPERLINK may be false positives. Only the actual cell
        // determines whether a blank at the margin carries a style or link.
        const at = current();
        const wraps = at.getUint8(value) !== 0;
        if (!wraps && !at.getUint8(value + 1) && !at.getUint8(value + 2)) return undefined;
        return { wraps, end: readCell() };
      },
    });
  });
}
