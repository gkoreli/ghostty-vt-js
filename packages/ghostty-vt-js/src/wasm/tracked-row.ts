import { GhosttyPointTag, GhosttyResult, type GhosttyExports } from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { offsetOf, readU32, sizeOf, writeU16, writeU32 } from "./memory.ts";
import { check } from "./result.ts";

/**
 * Follow column zero of one SCREEN row through a synchronous write or reflow (terminal.h, grid_ref_tracked.h).
 * The reference belongs to the original screen. It must never escape this call or be applied to another screen.
 * Tracking is optional: a failed pin must not drop output. Return null for a missing or evicted cell.
 */
export function trackRow(exports: GhosttyExports, terminal: number, row: number, mutate: () => void): number | null {
  const pointSize = sizeOf("GhosttyPoint");
  return withMemory(exports, pointSize + 4, (point) => {
    const slot = point + pointSize; // wasm32 handle
    const coord = point + offsetOf("GhosttyPoint", "value");
    const y = coord + offsetOf("GhosttyPointCoordinate", "y");
    writeU32(exports.memory, point + offsetOf("GhosttyPoint", "tag"), GhosttyPointTag.SCREEN);
    writeU16(exports.memory, coord + offsetOf("GhosttyPointCoordinate", "x"), 0);
    writeU32(exports.memory, y, row);
    const ref = exports.ghostty_terminal_grid_ref_track(terminal, point, slot) === GhosttyResult.SUCCESS
      ? readU32(exports.memory, slot) : 0;
    try {
      mutate();
      if (!ref) return null;
      const result = exports.ghostty_tracked_grid_ref_point(ref, GhosttyPointTag.SCREEN, coord);
      if (result === GhosttyResult.NO_VALUE) return null;
      check("ghostty_tracked_grid_ref_point", result);
      return readU32(exports.memory, y);
    } finally {
      exports.ghostty_tracked_grid_ref_free(ref);
    }
  });
}
