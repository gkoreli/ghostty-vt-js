import type { ScreenCell } from "../domain/screen-range.ts";
import { GhosttyPointTag, GhosttyResult, type GhosttyExports } from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { offsetOf, readU16, readU32, sizeOf, writeU16, writeU32 } from "./memory.ts";
import { check } from "./result.ts";

/** Owned by one screen. A missing pin must never prevent the mutation it would follow. */
export interface TrackedCell {
  point(): ScreenCell | null;
  dispose(): void;
}

/** Follow a cell through writes, scrolling and reflow until evicted (grid_ref_tracked.h). */
export function trackCell(exports: GhosttyExports, terminal: number, cell: ScreenCell): TrackedCell | null {
  const pointSize = sizeOf("GhosttyPoint");
  const x = offsetOf("GhosttyPointCoordinate", "x");
  const y = offsetOf("GhosttyPointCoordinate", "y");
  let ref = withMemory(exports, pointSize + 4, (point) => {
    const slot = point + pointSize;
    const coord = point + offsetOf("GhosttyPoint", "value");
    writeU32(exports.memory, point + offsetOf("GhosttyPoint", "tag"), GhosttyPointTag.SCREEN);
    writeU16(exports.memory, coord + x, cell.x);
    writeU32(exports.memory, coord + y, cell.y);
    return exports.ghostty_terminal_grid_ref_track(terminal, point, slot) === GhosttyResult.SUCCESS
      ? readU32(exports.memory, slot) : 0;
  });
  if (!ref) return null;
  return {
    point() {
      if (!ref) return null;
      return withMemory(exports, sizeOf("GhosttyPointCoordinate"), (coord) => {
        const result = exports.ghostty_tracked_grid_ref_point(ref, GhosttyPointTag.SCREEN, coord);
        if (result === GhosttyResult.NO_VALUE) return null;
        check("ghostty_tracked_grid_ref_point", result);
        return { x: readU16(exports.memory, coord + x), y: readU32(exports.memory, coord + y) };
      });
    },
    dispose() {
      if (ref) exports.ghostty_tracked_grid_ref_free(ref);
      ref = 0;
    },
  };
}
