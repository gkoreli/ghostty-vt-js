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
import { readU32, readU64, readU8, writeU16, writeU32 } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { PointTag } from "../types.ts";

/** Read facts in screen coordinates without moving the viewport or consuming render damage.
 * The scratch slot is valid only during the callback. Only copied values may escape. */
interface GridReader {
  cell(x: number, y: number): { wide: number; hasText: boolean };
  wraps(y: number): boolean;
}

export function withGrid<T>(exports: GhosttyExports, terminal: number, read: (grid: GridReader) => T): T {
  const fields = cellFields(exports);
  const { memory } = exports;
  const coordinate = GhosttyPointLayout.offset.value;
  const ref = GhosttyPointLayout.size;
  const value = ref + GhosttyGridRefLayout.size;
  return withMemory(exports, value + 8, (point) => {
    writeU32(memory, point + GhosttyPointLayout.offset.tag, PointTag.SCREEN);
    const seek = (x: number, y: number): void => {
      writeU16(memory, point + coordinate + GhosttyPointCoordinateLayout.offset.x, x);
      writeU32(memory, point + coordinate + GhosttyPointCoordinateLayout.offset.y, y);
      check("ghostty_terminal_grid_ref", exports.ghostty_terminal_grid_ref(terminal, point, point + ref));
    };
    const cell = (x: number, y: number) => {
      seek(x, y);
      check("ghostty_grid_ref_cell", exports.ghostty_grid_ref_cell(point + ref, point + value));
      const [low, high] = [readU32(memory, point + value), readU32(memory, point + value + 4)];
      const tag = readBits(low, high, fields.contentTag);
      const isText = tag === GhosttyCellContentTag.CODEPOINT || tag === GhosttyCellContentTag.CODEPOINT_GRAPHEME;
      return { wide: readBits(low, high, fields.wide), hasText: isText && readBits(low, high, fields.codepoint) !== 0 };
    };
    const wraps = (y: number) => {
      seek(0, y);
      check("ghostty_grid_ref_row", exports.ghostty_grid_ref_row(point + ref, point + value));
      check("ghostty_row_get(WRAP)", exports.ghostty_row_get(readU64(memory, point + value), GhosttyRowData.WRAP, point + value));
      return readU8(memory, point + value) !== 0;
    };
    return read({ cell, wraps });
  });
}
