import type { ScreenCell, ScreenRange } from "../../domain/screen-range.ts";
import { GhosttyResult } from "../../wasm/abi.ts";
import { GhosttyError } from "../../wasm/result.ts";
import { setTerminalSelection, terminalSelection } from "../../wasm/selection.ts";
import { trackCell, type TrackedCell } from "../../wasm/tracked-row.ts";
import type { NativeTerminal } from "../instance.ts";

/**
 * OPT_SELECTION can only be cleared on the active screen. A write can hide the primary
 * screen, leaving its selection pinned through a later reflow. While parsing, follow
 * both endpoints with releasable Ghostty references instead. No second text buffer.
 */
export class SelectionOwner {
  private primary = false;
  private held?: { start: TrackedCell; end: TrackedCell; rectangle: boolean };

  set(vt: NativeTerminal, range: ScreenRange | null): void {
    setTerminalSelection(vt._ghostty.exports, vt.handle, range);
    if (!vt.isAlternateScreen()) this.primary = range !== null;
  }

  beforeWrite(vt: NativeTerminal): void {
    if (!this.primary || this.held || vt.isAlternateScreen()) return;
    try { this.hold(vt); }
    catch (error) {
      if (!(error instanceof GhosttyError && error.result === GhosttyResult.OUT_OF_MEMORY)) throw error;
      this.invalidate(vt);
    }
  }

  private hold(vt: NativeTerminal): void {
    const ex = vt._ghostty.exports;
    const range = terminalSelection(ex, vt.handle);
    if (range) setTerminalSelection(ex, vt.handle, null);
    this.primary = false;
    if (!range) return;
    const start = trackCell(ex, vt.handle, range.start);
    if (!start) return;
    try {
      const end = trackCell(ex, vt.handle, range.end);
      if (end) this.held = { start, end, rectangle: range.rectangle };
    } finally {
      if (!this.held) start.dispose();
    }
  }

  afterWrite(vt: NativeTerminal): void {
    const held = this.held;
    if (!held || vt.isAlternateScreen()) return;
    try {
      const start = held.start.point(), end = held.end.point();
      if (start && end) this.set(vt, { start, end, rectangle: held.rectangle });
    } catch (error) {
      if (!(error instanceof GhosttyError && error.result === GhosttyResult.OUT_OF_MEMORY)) throw error;
    } finally { this.dropHidden(); }
  }

  beforeResize(vt: NativeTerminal, supported: (at: ScreenCell) => boolean): void {
    this.dropHidden();
    if (!this.primary && !vt.isAlternateScreen()) return;
    const range = terminalSelection(vt._ghostty.exports, vt.handle);
    if (range && (!supported(range.start) || !supported(range.end))) this.set(vt, null);
  }

  /** Clearing the native selection needs no scratch allocation. */
  invalidate(vt: NativeTerminal): void {
    this.dropHidden();
    setTerminalSelection(vt._ghostty.exports, vt.handle, null);
    this.primary = false;
  }

  /** An invisible selection cannot take part in reflow. Never rebind stale coordinates. */
  dropHidden(): void {
    this.held?.start.dispose();
    this.held?.end.dispose();
    this.held = undefined;
  }
}
