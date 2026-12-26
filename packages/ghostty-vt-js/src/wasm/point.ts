import { isCellCoordinate, type ScreenCell } from "../domain/screen-range.ts";
import { GhosttyPointCoordinateLayout, GhosttyPointLayout, type GhosttyPointTag } from "./abi.ts";

const TAG = GhosttyPointLayout.offset.tag;
const VALUE = GhosttyPointLayout.offset.value;
const X = GhosttyPointCoordinateLayout.offset.x;
const Y = GhosttyPointCoordinateLayout.offset.y;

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
