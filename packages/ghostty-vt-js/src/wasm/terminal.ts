/**
 * @module wasm/terminal
 *
 * The headless screen and the browser share terminal construction, scrollback policy, text measurement
 * and the transfer of VT output into WebAssembly.
 */
import * as GhosttyTerminalData from "./abi/GhosttyTerminalData.ts";
import * as GhosttyTerminalOption from "./abi/GhosttyTerminalOption.ts";
import {
  GhosttyTerminalModeConfigLayout,
  GhosttyTerminalWriteStopLayout,
  GHOSTTY_MODE_GRAPHEME_CLUSTER,
  GhosttyResult,
  GhosttyTerminalBoundary,
  type GhosttyExports,
} from "./abi.ts";
import { createHandle, setScalar, withMemory } from "./conventions.ts";
import { readU32, writeU32, writeU16, writeU8 } from "./memory.ts";
import { allocateBytes, freeBytes, withAllocation, STAGING_BYTES } from "./alloc.ts";
import { check } from "./result.ts";
import { validateScrollbackBytes } from "../domain/scrollback.ts";
import { inputBuffer, inputLength, QueuedBytes } from "../domain/bytes.ts";

const encoder = new TextEncoder();
const INPUT_BYTES = 4096;
const STOP_BYTES = GhosttyTerminalWriteStopLayout.size;
// In the signed vt-1.1.0 module 65,528 bytes fit one allocation page.
// Requesting 65,529 takes two. This margin affects capacity only, never the
// number of bytes consumed. See the allocation probe in test/input-window.test.ts.
const WINDOW_MARGIN = 8;

/**
 * Scratch space owned by one terminal. Ordinary writes make one parser call. Only command capture
 * pauses at OSC ends, without delivering effects or returning to the application mid-write.
 * A view is reusable only while the backing buffer and the window still match (wasm.h).
 */
export class TerminalInput {
  private pointer = 0;
  private burst = 0;
  private capacity = 0;
  private target?: Uint8Array<ArrayBuffer>;
  private columnView?: DataView<ArrayBuffer>;
  private readonly exports: GhosttyExports;

  constructor(exports: GhosttyExports) {
    this.exports = exports;
  }

  /** Own any input that preparation could detach. Return the final native
   * width, or undefined for an empty write that needed no preparation. */
  write(
    terminal: number,
    data: string | Uint8Array,
    afterOsc?: () => void,
    prepare?: () => void,
  ): number | undefined {
    let units = inputLength(data);
    if (!units) return;
    const ex = this.exports;
    const prefix = afterOsc ? STOP_BYTES : 0;
    // Allocation can detach a caller's view into this instance. An in-parser callback
    // could also transfer or change a byte array before the next window copies it.
    if (typeof data !== "string") {
      const buffer = inputBuffer(data);
      // A length-tracking shared view can grow before set(). Own one snapshot.
      if (!(buffer instanceof ArrayBuffer) || buffer === ex.memory.buffer ||
          (units > STAGING_BYTES - prefix && !(data instanceof QueuedBytes))) {
        data = new Uint8Array(data);
        units = data.length;
      }
    }

    // Selection scratch can grow this instance just as input staging can.
    prepare?.();
    // Three bytes per UTF-16 code unit covers lone surrogates too.
    const size = prefix + (typeof data === "string" ? units * 3 : units);
    if (size > INPUT_BYTES && data instanceof QueuedBytes) {
      // Only the private FIFO drains consecutive chunks on this stack.
      // The next task (including a time-slice continuation) starts fresh.
      const needed = Math.min(STAGING_BYTES - WINDOW_MARGIN, size);
      if (needed > this.capacity) {
        const capacity = 2 ** Math.ceil(Math.log2(needed + WINDOW_MARGIN)) - WINDOW_MARGIN;
        const first = !this.burst;
        this.releaseBurst();
        this.burst = allocateBytes(ex, capacity);
        this.capacity = capacity;
        if (first) queueMicrotask(() => this.releaseBurst());
      }
      return this.stage(terminal, data, units, this.burst, this.capacity, afterOsc);
    }
    if (size <= INPUT_BYTES) {
      if (!this.pointer) this.pointer = allocateBytes(ex, INPUT_BYTES);
      return this.stage(terminal, data, units, this.pointer, INPUT_BYTES, afterOsc);
    }
    const bytes = Math.min(size, STAGING_BYTES);
    return withAllocation(ex, bytes, base => {
      try { return this.stage(terminal, data, units, base, bytes, afterOsc); }
      finally { this.target = undefined; }
    });
  }

  /** Keep set() and encodeInto() bounded by the actual allocation. Tracking
   * commands moves the start past the stop record even without memory growth. */
  private stagingView(ptr: number, capacity: number): Uint8Array<ArrayBuffer> {
    const buffer = this.exports.memory.buffer;
    const last = this.target;
    if (last?.buffer === buffer && last.byteOffset === ptr && last.byteLength === capacity) return last;
    this.target = new Uint8Array(buffer, ptr, capacity);
    return this.target;
  }

  private stage(terminal: number, data: string | Uint8Array, units: number, base: number, size: number, afterOsc?: () => void): number {
    // The engine tracks unfinished VT sequences and UTF-8 between windows just as it does between PTY reads.
    const prefix = afterOsc ? STOP_BYTES : 0;
    const ptr = base + prefix;
    const capacity = size - prefix;
    // Use the extent accepted at entry. A clipboard decision can resize the
    // caller's buffer in the middle of the final native call.
    for (let at = 0; at < units;) {
      // Parsing and command capture can both grow memory. Rebind on each pass.
      const target = this.stagingView(ptr, capacity);
      if (typeof data === "string") {
        // Bound the *source* slice too. Repeatedly handing an encoder the whole
        // remaining string can make a long Unicode write quadratic. A high
        // surrogate at a cut belongs to the next slice, never encode it alone.
        let end = at + capacity;
        if (end < units && (data.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--;
        const { read, written } = encoder.encodeInto(!at && end >= units ? data : data.slice(at, end), target);
        this.feed(terminal, ptr, written, afterOsc);
        at += read;
      } else {
        const length = Math.min(capacity, units - at);
        target.set(length === units ? data : data.subarray(at, at + length));
        this.feed(terminal, ptr, length, afterOsc);
        at += length;
      }
    }
    return this.columns(terminal, base);
  }

  // DECCOLM changes only the column count and has no size callback. The parser
  // has finished with these bytes. Reuse them even if its last call grew memory.
  private columns(terminal: number, scratch: number): number {
    const ex = this.exports;
    check("ghostty_terminal_get(COLS)", ex.ghostty_terminal_get(terminal, GhosttyTerminalData.COLS, scratch));
    const buffer = ex.memory.buffer;
    if (this.columnView?.buffer !== buffer) this.columnView = new DataView(buffer);
    return this.columnView.getUint16(scratch, true);
  }

  private feed(terminal: number, ptr: number, length: number, afterOsc?: () => void): void {
    const ex = this.exports;
    if (!afterOsc) return ex.ghostty_terminal_vt_write(terminal, ptr, length);
    const stop = ptr - STOP_BYTES;
    new Uint8Array(ex.memory.buffer, stop, STOP_BYTES).fill(0);
    writeU32(ex.memory, stop + GhosttyTerminalWriteStopLayout.offset.size, STOP_BYTES);
    while (length) {
      const result = ex.ghostty_terminal_vt_write_until(terminal, ptr, length, GhosttyTerminalBoundary.OSC_END, stop);
      if (result === GhosttyResult.NO_VALUE) return; // Consumed the rest without an OSC end.
      check("ghostty_terminal_vt_write_until", result);
      const consumed = readU32(ex.memory, stop + GhosttyTerminalWriteStopLayout.offset.consumed);
      if (!consumed || consumed > length) throw new Error("Invalid Ghostty write boundary");
      ptr += consumed;
      length -= consumed;
      afterOsc();
    }
  }

  private releaseBurst(): void {
    this.target = undefined;
    freeBytes(this.exports, this.burst, this.capacity);
    this.burst = 0;
    this.capacity = 0;
  }

  dispose(): void {
    this.releaseBurst();
    this.columnView = undefined;
    freeBytes(this.exports, this.pointer, INPUT_BYTES);
    this.pointer = 0;
  }
}

/**
 * How a terminal measures the text it prints, as Ghostty's `grapheme-width-method` (`src/config/Config.zig`):
 * `unicode` measures grapheme clusters (mode 2027), so an emoji ZWJ sequence, a flag or a skin-tone emoji takes two
 * cells; `legacy` measures each codepoint on its own, as `wcswidth` does. Ghostty's default is `unicode`.
 */
export type GraphemeWidthMethod = "unicode" | "legacy";
export const DEFAULT_GRAPHEME_WIDTH_METHOD: GraphemeWidthMethod = "unicode";

/** `SIZE_MAX` on wasm32, where `size_t` is 32 bits: "Pass SIZE_MAX for no byte limit" (`terminal.h`). */
const NO_BYTE_LIMIT = 0xffff_ffff;

export interface ScrollbackConfig {
  maxScrollback?: number;
  maxScrollbackBytes?: number;
}

export interface TerminalConfig extends ScrollbackConfig {
  cols: number;
  rows: number;
  graphemeWidthMethod?: GraphemeWidthMethod;
}

/**
 * Create the grid and apply both scrollback limits. The first reached wins (terminal.h).
 * A positive row target lifts the native 10,000-byte default unless the caller supplies a budget.
 * Zero disables history. The engine evicts whole pages, so a write may add one row and remove
 * hundreds. Read SCROLLBACK_ROWS for actual depth. A change in depth cannot locate an old row.
 *
 * @throws {GhosttyError} If the terminal cannot be created or an option is refused.
 */
export function newTerminal(exports: GhosttyExports, options: TerminalConfig): number {
  const { cols, rows, graphemeWidthMethod = DEFAULT_GRAPHEME_WIDTH_METHOD } = options;
  const terminal = createHandle(exports, "ghostty_terminal_new", (slot) => exports.ghostty_terminal_new(0, slot, cols, rows));
  try {
    keepScrollback(exports, terminal, options);
    measureText(exports, terminal, graphemeWidthMethod);
    return terminal;
  } catch (error) {
    exports.ghostty_terminal_free(terminal);
    throw error;
  }
}

/**
 * Measure text by `widths` from now on and after every reset: mode 2027 on for `unicode`, off for `legacy`. A program
 * can still set or reset the mode itself until the next reset.
 *
 * @throws {GhosttyError} If the option is refused.
 */
export function measureText(exports: GhosttyExports, terminal: number, widths: GraphemeWidthMethod): void {
  setModeDefault(exports, terminal, GHOSTTY_MODE_GRAPHEME_CLUSTER, widths === "unicode");
}

/** Set both the current mode and the value a full reset restores (terminal.h, OPT_MODE_DEFAULT). */
export function setModeDefault(exports: GhosttyExports, terminal: number, mode: number, enabled: boolean): void {
  withMemory(exports, GhosttyTerminalModeConfigLayout.size, (config) => {
    writeU16(exports.memory, config + GhosttyTerminalModeConfigLayout.offset.mode, mode);
    writeU8(exports.memory, config + GhosttyTerminalModeConfigLayout.offset.value, enabled ? 1 : 0);
    check("ghostty_terminal_set(OPT_MODE_DEFAULT)", exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.MODE_DEFAULT, config));
  });
}

/**
 * Apply the scrollback target described by {@link newTerminal}. Also for a
 * terminal restored from a snapshot, which comes with the limits of the terminal that made it.
 *
 * @throws {GhosttyError} If an option is refused.
 */
export function keepScrollback(exports: GhosttyExports, terminal: number, config: ScrollbackConfig & { cols: number }): void {
  setScrollbackBytes(exports, terminal, config);
  setHistoryLimit(exports, terminal, config);
}

/** Only change the byte budget. A disabled row target wins even after a live budget increase. */
export function setScrollbackBytes(exports: GhosttyExports, terminal: number, config: ScrollbackConfig): void {
  const { maxScrollback = 0, maxScrollbackBytes = Infinity } = config;
  validateScrollbackBytes(maxScrollbackBytes);
  const limit = maxScrollback >= 1 ? Math.min(maxScrollbackBytes, NO_BYTE_LIMIT) : 0;
  setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_BYTES)", "u32", limit, (pointer) =>
    exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_BYTES, pointer));
}

/**
 * Ghostty evicts a whole page once the row limit is exceeded. Allow one eviction
 * without raising the independent byte budget. This is a limit, not an allocation.
 *
 * vt-1.1.0 page.zig (std_capacity, Capacity.fitRows) charges one u64 per row
 * plus one per cell. Bound the 215 × 215 grid with 64 bytes for cell alignment
 * and one WASM page for rounding. Styles and graphemes can only reduce capacity.
 * PageList.initialCapacity falls back to the standard height for very wide grids.
 */
export function setHistoryLimit(exports: GhosttyExports, terminal: number, config: Pick<TerminalConfig, "cols" | "maxScrollback">): void {
  const { cols, maxScrollback = 0 } = config;
  if (!(maxScrollback >= 1)) return; // Byte limit zero disables history.
  const gridWords = 215 * (215 + 1);
  const words = gridWords + (64 + 65_536) / 8;
  const pageRows = cols >= gridWords ? 215 : Math.floor(words / (cols + 1));
  const limit = Math.min(0xffff_ffff, Math.floor(maxScrollback) + pageRows - 1);
  setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_LINES)", "u32", limit, (pointer) =>
    exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_LINES, pointer));
}
