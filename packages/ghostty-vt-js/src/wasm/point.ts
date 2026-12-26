import { isCellCoordinate, type ScreenCell } from "../domain/screen-range.ts";
import type { GhosttyPointTag } from "./abi.ts";
import { offsetOf } from "./memory.ts";

const TAG = offsetOf("GhosttyPoint", "tag");
const VALUE = offsetOf("GhosttyPoint", "value");
const X = offsetOf("GhosttyPointCoordinate", "x");
const Y = offsetOf("GhosttyPointCoordinate", "y");

/** All four point tags carry the same coordinate. Never let a narrowing write select another cell. */
export function writePoint(memory: WebAssembly.Memory, at: number, tag: GhosttyPointTag, { x, y }: ScreenCell): boolean {
  if (!isCellCoordinate(x, y)) return false;
  const view = new DataView(memory.buffer);
  view.setUint32(at + TAG, tag, true);
  view.setUint16(at + VALUE + X, x, true);
  view.setUint32(at + VALUE + Y, y, true);
  return true;
}

/** A coordinate returned by point_from_grid_ref or tracked_grid_ref_point. */
export function readCoordinate(memory: WebAssembly.Memory, at: number): ScreenCell {
  const view = new DataView(memory.buffer);
  return { x: view.getUint16(at + X, true), y: view.getUint32(at + Y, true) };
}
