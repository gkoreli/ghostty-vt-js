/** Options for reconstructing a terminal by writing VT to another terminal. */
export interface ReplayOptions {
  /** How many rows of history to bring along, at most. Default all of them. */
  readonly scrollback?: number;
  /**
   * How large the replay may be, in UTF-8 bytes. History gives way, oldest first. The screen is never cut: when it
   * alone is larger, the replay is the screen alone. Default no limit.
   */
  readonly maxBytes?: number;
}

/**
 * A complete replay or a size refusal. A refusal may estimate the number of rows
 * that fit. Rows at the end can have very different costs, so only a complete,
 * checked result can win. Even when the screen alone exceeds the budget it stays.
 */
type Attempt = string | { estimate?: number };

/** Probe the estimate, then widen the search from it until both sides are known.
 * Only the first estimate matters. Once bracketed, halve the remaining interval. */
export function fitReplay(history: number, read: (above: number) => Attempt): string {
  const full = read(history);
  if (typeof full === "string") return full;

  let low = 0,
    high = history;
  let best: string | undefined;
  let step = 0;
  while (high - low > 1) {
    let next = low + Math.floor((high - low) / 2);
    if (full.estimate !== undefined && Number.isFinite(full.estimate)) {
      if (high === history && low === 0) next = Math.max(1, Math.min(high - 1, full.estimate));
      else if (high === history) next = Math.min(next, low + step);
      else if (low === 0) next = Math.max(next, high - step);
      step = step ? 2 * step : 1;
    }
    const attempt = read(next);
    if (typeof attempt === "string") {
      low = next;
      best = attempt;
    } else high = next;
  }
  if (best !== undefined) return best;
  const screen = read(0);
  if (typeof screen !== "string") throw new Error("A replay must include the visible screen");
  return screen;
}
