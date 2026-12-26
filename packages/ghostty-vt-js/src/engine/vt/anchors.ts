import type { ScreenCell } from "../../domain/screen-range.ts";
import { GhosttyResult } from "../../wasm/abi.ts";
import { GhosttyError } from "../../wasm/result.ts";
import { trackCell, type TrackedCell } from "../../wasm/tracked-row.ts";
import type { NativeTerminal } from "../instance.ts";
import type { CommandTracker } from "./command-tracker.ts";
import type { SelectionOwner } from "./selection.ts";
import { withGrid } from "./grid.ts";

function optionalLocation<T>(read: () => T): T | null {
  try { return read(); }
  catch (error) {
    if (error instanceof GhosttyError && error.result === GhosttyResult.OUT_OF_MEMORY) return null;
    throw error;
  }
}

/**
 * A passive reference must never give a blank cell layout significance. Ghostty 1.1.0
 * extends lines to pins on width changes and retains pinned empty rows on height changes.
 * Only actual text can support a reader across resize. The hard break guard in reflow.ts
 * is a property of the grid itself and runs identically with every combination of readers.
 */
export class TerminalAnchors {
  private reading?: Set<TrackedCell>;

  /** A listener can synchronously resize or replace the terminal before mutate returns. */
  followRow(vt: NativeTerminal, row: number, mutate: () => void): number | null {
    const ref = optionalLocation(() => trackCell(vt._ghostty.exports, vt.handle, { x: 0, y: row }));
    if (!ref) {
      mutate();
      return null;
    }
    const reading = this.reading ??= new Set();
    reading.add(ref);
    try {
      mutate();
      return optionalLocation(() => ref.point())?.y ?? null;
    } finally {
      reading.delete(ref);
      ref.dispose();
    }
  }

  beforeResize(vt: NativeTerminal, selection?: SelectionOwner, command?: CommandTracker): void {
    if (!selection && !command?.anchored && !this.reading?.size) return;
    const checked = optionalLocation(() => withGrid(vt._ghostty.exports, vt.handle, ({ cell }) => {
      const hidden = vt.isAlternateScreen();
      const supported = (at: ScreenCell | null) => !!at && cell(at.x, at.y).hasText;
      selection?.beforeResize(vt, supported);
      command?.beforeResize(hidden, supported);
      if (this.reading) {
        for (const ref of this.reading) {
          if (hidden || !supported(ref.point())) ref.dispose();
        }
      }
    }));
    if (checked === null) {
      // A scratch allocation failed. Lose only evidence, never the resize or the next PTY write.
      selection?.invalidate(vt);
      command?.invalidate();
      this.release();
    }
  }

  release(): void {
    if (!this.reading) return;
    for (const ref of this.reading) ref.dispose();
    this.reading.clear();
  }
}
