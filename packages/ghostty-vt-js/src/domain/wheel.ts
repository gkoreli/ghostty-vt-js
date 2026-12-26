/**
 * What a wheel does, by Ghostty's rules (`scrollCallback`, `src/Surface.zig` 3678-3815, ADR-032 decision 2).
 * The browser supplies the event and geometry. Only fractional movement carries over.
 *
 * Signs follow the browser: a positive delta scrolls down, toward newer output.
 */

/** Where a wheel's rows go: cursor keys for the program, mouse reports for the program, or the viewport. */
export type WheelRoute = 'cursor-keys' | 'mouse-reports' | 'viewport';

/** Bound expansion before allocating a batch. One event can cover even the largest terminal grid. */
function validTravel(rows: number, columns: number): boolean {
  return Number.isInteger(rows) && Number.isInteger(columns) && Math.abs(rows) <= 0xffff && Math.abs(columns) <= 0xffff;
}

export function checkWheelTravel(rows: number, columns: number): void {
  if (!validTravel(rows, columns)) {
    throw new RangeError('Wheel travel must be whole cells between -65535 and 65535 per axis');
  }
}

/** The terminal state the route depends on. */
export interface WheelState {
  /** The alternate screen is active. */
  readonly alternateScreen: boolean;
  /** The program tracks the mouse (any of modes 9, 1000, 1002, 1003). */
  readonly mouseTracking: boolean;
  /** Mode 1007, alternate scroll (Ghostty sets it by default, `src/terminal/modes.zig`). */
  readonly alternateScroll: boolean;
}

/**
 * The route, as `scrollCallback` decides it: on the alternate screen with no mouse tracking and alternate scroll on,
 * cursor keys; with mouse tracking, mouse reports; otherwise the viewport.
 */
export function wheelRoute(state: WheelState): WheelRoute {
  if (state.alternateScreen && !state.mouseTracking && state.alternateScroll) return 'cursor-keys';
  if (state.mouseTracking) return 'mouse-reports';
  return 'viewport';
}

/** `WheelEvent.deltaMode` values (`DOM_DELTA_*`), so the rules need no DOM. */
export const DeltaMode = { PIXEL: 0, LINE: 1, PAGE: 2 } as const;

/**
 * A wheel delta in CSS pixels. A pixel delta is precise, as a trackpad's is for Ghostty (ADR-032 judgment call 5); a
 * line is one cell; a page is the screen's cells.
 */
export function wheelPixels(delta: number, deltaMode: number, cellPx: number, screenCells: number): number {
  switch (deltaMode) {
    case DeltaMode.LINE: return delta * cellPx;
    case DeltaMode.PAGE: return delta * screenCells * cellPx;
    default: return delta;
  }
}

/** Whole cells to scroll, and what is left for the next event. */
export interface ScrollStep {
  readonly cells: number;
  readonly pending: number;
}

/**
 * Add a delta to what earlier events left, and scroll the whole cells in it, toward zero. Under a cell nothing scrolls
 * and everything is kept, as in `scrollCallback`. Past a cell, the fraction is kept for the next event, which is what
 * that function's comment says it does; its code computes `poff - (poff / cell) * cell`, which is zero, and drops it.
 */
export function accumulateScroll(pending: number, delta: number, cellPx: number): ScrollStep {
  const total = pending + delta;
  if (cellPx <= 0 || Math.abs(total) < cellPx) return { cells: 0, pending: total };
  const cells = Math.trunc(total / cellPx);
  return { cells, pending: total - cells * cellPx };
}

/** Only fractions survive a browser event. A new route never inherits movement owed to another one. */
export class WheelAccumulator {
  private route?: WheelRoute;
  private x = 0;
  private y = 0;

  reset(): void {
    this.x = this.y = 0;
    this.route = undefined;
  }

  take(route: Exclude<WheelRoute, 'viewport'>, dx: number, dy: number, cell: { width: number; height: number }) {
    if (this.route !== route) this.reset();
    this.route = route;
    const y = accumulateScroll(this.y, dy, cell.height);
    const x = accumulateScroll(this.x, route === 'cursor-keys' ? 0 : dx, cell.width);
    if (!validTravel(y.cells, x.cells)) return null;
    this.x = x.pending;
    this.y = y.pending;
    return y.cells || x.cells ? { rows: y.cells, columns: x.cells } : null;
  }
}

/**
 * What alternate scroll sends for a number of rows: one cursor key per row, `ESC O A`/`ESC O B` when the program set
 * application cursor keys (DECCKM) and `CSI A`/`CSI B` otherwise, the sequences `scrollCallback` writes.
 */
export function alternateScrollKeys(rows: number, applicationCursorKeys: boolean): string {
  checkWheelTravel(rows, 0);
  if (rows === 0) return '';
  const key = applicationCursorKeys ? (rows < 0 ? '\x1bOA' : '\x1bOB') : (rows < 0 ? '\x1b[A' : '\x1b[B');
  return key.repeat(Math.abs(rows));
}
