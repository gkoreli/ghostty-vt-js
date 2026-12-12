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
