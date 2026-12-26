import { GHOSTTY_MODE_WRAPAROUND } from "../../wasm/abi.ts";
import { trackCell, type TrackedCell } from "../../wasm/tracked-row.ts";
import type { NativeTerminal } from "../instance.ts";
import { withGrid } from "./grid.ts";

/**
 * In libghostty-vt 1.1.0 a fully erased continuation can drop its hard break on
 * reflow unless some reader happens to track it. Make the break a property of
 * the grid. Only column zero is needed. See ADR-044 and docs/upstream.
 */
export function reflow(vt: NativeTerminal, resize: () => void): void {
  if (vt.isAlternateScreen() || !vt.getMode(GHOSTTY_MODE_WRAPAROUND)) return resize();
  const ex = vt._ghostty.exports;
  const rows = vt.scrollbackRows() + vt.rows;
  const breaks: TrackedCell[] = [];
  try {
    withGrid(ex, vt.handle, ({ wraps, cell }) => {
      for (let y = 1; y < rows; y++) {
        if (!wraps(y - 1) || cell(0, y).hasText || wraps(y)) continue;
        const pin = trackCell(ex, vt.handle, { x: 0, y });
        if (pin) breaks.push(pin);
      }
    });
    resize();
  } finally {
    for (const pin of breaks) pin.dispose();
  }
}
