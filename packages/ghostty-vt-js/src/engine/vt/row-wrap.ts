import { GhosttyRowData, type GhosttyExports } from "../../wasm/abi.ts";
import { check } from "../../wasm/result.ts";

export interface RowWrap {
  readonly wrapsToNext: boolean;
  readonly continuesPrevious: boolean;
}

/** Two keys, two result pointers and two booleans. The caller lends aligned scratch. */
export const WRAP_BYTES = 18;

/** A GhosttyRow is opaque. Live and historical buffer reads use the same two screen.h flags. */
export function rowWrap(ex: GhosttyExports, row: bigint, at: number): RowWrap {
  const view = new DataView(ex.memory.buffer, at, WRAP_BYTES);
  view.setUint32(0, GhosttyRowData.WRAP, true);
  view.setUint32(4, GhosttyRowData.WRAP_CONTINUATION, true);
  view.setUint32(8, at + 16, true);
  view.setUint32(12, at + 17, true);
  check("ghostty_row_get_multi", ex.ghostty_row_get_multi(row, 2, at, at + 8, 0));
  const flags = new Uint8Array(ex.memory.buffer, at + 16, 2);
  return { wrapsToNext: !!flags[0], continuesPrevious: !!flags[1] };
}
