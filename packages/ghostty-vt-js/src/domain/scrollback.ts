/** Reserve wasm32 SIZE_MAX for the explicit unlimited choice. Never narrow an invalid budget to zero. */
export function validateScrollbackBytes(bytes: number): void {
  if (bytes !== Infinity && (!Number.isInteger(bytes) || bytes < 0 || bytes >= 0xffff_ffff)) {
    throw new RangeError("scrollbackBytes must be an integer from 0 through 4294967294 or Infinity");
  }
}

/** Resolve a history request against the rows preceding this view. Infinity means all available rows. */
export function historyDepth(request: number, available: number): number {
  if (typeof request !== "number" || Number.isNaN(request)) throw new RangeError("Invalid scrollback depth");
  return Math.min(available, Math.max(0, Math.floor(request)));
}

/** Physical buffer rows start at the oldest retained row. Only the renderer measures up from the live screen. */
export function viewportTop(retained: number, distance: number): number {
  return Math.max(0, retained - Math.max(0, Math.floor(distance)));
}

/**
 * Restore the first cell being read after a screen mutation. A pruned cell (null) falls back to the oldest
 * survivor. A row now on the live screen can only be shown at the bottom scroll position.
 */
export function distanceFromLive(retained: number, row: number | null, previous: number): number {
  if (row === null) return retained;
  if (row > retained) return 0;
  return Math.min(retained, retained - row + (previous - Math.floor(previous)));
}
