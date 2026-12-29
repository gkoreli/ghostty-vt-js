import {
  GhosttyGridRefLayout,
  GhosttyPointCoordinateLayout,
  GhosttyPointLayout,
  GhosttyCellContentTag,
  GhosttyRowData,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { withMemory } from "../../wasm/conventions.ts";
import { cellFields, readBits } from "../../wasm/manifest.ts";
import { check } from "../../wasm/result.ts";
import { PointTag } from "../types.ts";

/** Read facts in screen coordinates without moving the viewport or consuming render damage.
 * The scratch slot is valid only during the callback. Only copied values may escape. */
interface GridReader {
  cell(x: number, y: number): { wide: number; hasText: boolean };
  wraps(y: number): boolean;
}

export function withGrid<T>(exports: GhosttyExports, terminal: number, read: (grid: GridReader) => T): T {
  let fields: ReturnType<typeof cellFields> | undefined;
  const { memory } = exports;
  const coordinate = GhosttyPointLayout.offset.value;
  const ref = GhosttyPointLayout.size;
  const value = ref + GhosttyGridRefLayout.size;
  return withMemory(exports, value + 8, (point) => {
    // Reuse one small view during a walk. A native call can grow memory, even
    // when a reader only requests one row. Rebind before the next access.
    let view = new DataView(memory.buffer, point, value + 8);
    const current = () => {
      if (view.buffer.byteLength === 0) view = new DataView(memory.buffer, point, value + 8);
      return view;
    };
    view.setUint32(GhosttyPointLayout.offset.tag, PointTag.SCREEN, true);
    const seek = (x: number, y: number): void => {
      const at = current();
      at.setUint16(coordinate + GhosttyPointCoordinateLayout.offset.x, x, true);
      at.setUint32(coordinate + GhosttyPointCoordinateLayout.offset.y, y, true);
      check("ghostty_terminal_grid_ref", exports.ghostty_terminal_grid_ref(terminal, point, point + ref));
    };
    const cell = (x: number, y: number) => {
      seek(x, y);
      check("ghostty_grid_ref_cell", exports.ghostty_grid_ref_cell(point + ref, point + value));
      const at = current();
      const low = at.getUint32(value, true), high = at.getUint32(value + 4, true);
      fields ??= cellFields(exports);
      const tag = readBits(low, high, fields.contentTag);
      const isText = tag === GhosttyCellContentTag.CODEPOINT || tag === GhosttyCellContentTag.CODEPOINT_GRAPHEME;
      return { wide: readBits(low, high, fields.wide), hasText: isText && readBits(low, high, fields.codepoint) !== 0 };
    };
    const wraps = (y: number) => {
      seek(0, y);
      check("ghostty_grid_ref_row", exports.ghostty_grid_ref_row(point + ref, point + value));
      check("ghostty_row_get(WRAP)", exports.ghostty_row_get(current().getBigUint64(value, true), GhosttyRowData.WRAP, point + value));
      return current().getUint8(value) !== 0;
    };
    return read({ cell, wraps });
  });
}
