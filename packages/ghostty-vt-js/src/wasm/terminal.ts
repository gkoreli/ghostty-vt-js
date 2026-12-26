/**
 * @module wasm/terminal
 *
 * The headless screen and the browser share terminal construction, scrollback policy, text measurement
 * and the transfer of VT output into WebAssembly.
 */
import { GHOSTTY_MODE_GRAPHEME_CLUSTER, GhosttyResult, GhosttyTerminalOption, type GhosttyExports } from "./abi.ts";
import { createHandle, setScalar, withMemory } from "./conventions.ts";
import { offsetOf, sizeOf, writeU16, writeU8 } from "./memory.ts";
import { check, GhosttyError } from "./result.ts";

const encoder = new TextEncoder();
const INPUT_BYTES = 4096;

/**
 * Scratch space owned by one terminal. Each write still makes one synchronous
 * ghostty_terminal_vt_write call, so effects and write callbacks keep their boundaries.
 * Keep only a pointer between calls, since parsing or another terminal can grow memory (wasm.h).
 */
export class TerminalInput {
  private pointer = 0;
  private readonly exports: GhosttyExports;

  constructor(exports: GhosttyExports) {
    this.exports = exports;
  }

  write(terminal: number, data: string | Uint8Array): void {
    if (!data.length) return;
    const ex = this.exports;
    // An embedder may pass a view into this instance. Allocation can detach that view.
    if (typeof data !== "string" && data.buffer === ex.memory.buffer) data = new Uint8Array(data);

    // A UTF-16 code unit needs at most three UTF-8 bytes, including lone surrogates.
    // Give larger writes a temporary allocation without growing every pane permanently.
    if ((typeof data === "string" ? data.length * 3 : data.length) > INPUT_BYTES) {
      const bytes = typeof data === "string" ? encoder.encode(data) : data;
      withMemory(ex, bytes.length, (ptr) => {
        new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
        ex.ghostty_terminal_vt_write(terminal, ptr, bytes.length);
      });
      return;
    }
    if (!this.pointer) {
      this.pointer = ex.ghostty_wasm_alloc(INPUT_BYTES);
      if (!this.pointer) throw new GhosttyError("ghostty_wasm_alloc", GhosttyResult.OUT_OF_MEMORY);
    }
    // Both paths overwrite the entire prefix we pass to the engine, including after a shorter write.
    const target = new Uint8Array(ex.memory.buffer, this.pointer, INPUT_BYTES);
    let length: number;
    if (typeof data === "string") {
      length = encoder.encodeInto(data, target).written;
    } else {
      target.set(data);
      length = data.length;
    }
    ex.ghostty_terminal_vt_write(terminal, this.pointer, length);
  }

  dispose(): void {
    if (this.pointer) this.exports.ghostty_wasm_free(this.pointer, INPUT_BYTES);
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

/**
 * Create a terminal of `columns` × `rows` with a `scrollbackLines` physical row target. Zero disables history.
 *
 * libghostty-vt has two scrollback limits, and "the first-reached limit is used first" (`terminal.h`,
 * `GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES`). Its byte limit defaults to 10,000 bytes, a single page in practice,
 * which ended an 80-column terminal's history at about 800 lines whatever line limit was set. So a line count lifts the
 * byte limit. Zero disables scrollback. A positive target is an estimate. The engine evicts whole pages, so a write
 * may add one row and remove hundreds. Read SCROLLBACK_ROWS for current depth. Never infer positions or the number
 * of rows appended from a change in depth.
 *
 * @throws {GhosttyError} If the terminal cannot be created or an option is refused; no terminal is left behind.
 */
export function newTerminal(
  exports: GhosttyExports,
  columns: number,
  rows: number,
  scrollbackLines: number,
  widths: GraphemeWidthMethod = DEFAULT_GRAPHEME_WIDTH_METHOD,
): number {
  const terminal = createHandle(exports, "ghostty_terminal_new", (slot) => exports.ghostty_terminal_new(0, slot, columns, rows));
  try {
    keepScrollback(exports, terminal, columns, scrollbackLines);
    measureText(exports, terminal, widths);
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
  withMemory(exports, sizeOf("GhosttyTerminalModeConfig"), (config) => {
    writeU16(exports.memory, config + offsetOf("GhosttyTerminalModeConfig", "mode"), mode);
    writeU8(exports.memory, config + offsetOf("GhosttyTerminalModeConfig", "value"), enabled ? 1 : 0);
    check("ghostty_terminal_set(OPT_MODE_DEFAULT)", exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.MODE_DEFAULT, config));
  });
}

/**
 * Apply the scrollback target described by {@link newTerminal}. Also for a
 * terminal restored from a snapshot, which comes with the limits of the terminal that made it.
 *
 * @throws {GhosttyError} If an option is refused.
 */
export function keepScrollback(exports: GhosttyExports, terminal: number, columns: number, scrollbackLines: number): void {
  const lines = Math.max(0, Math.floor(scrollbackLines));
  setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_BYTES)", "u32", lines > 0 ? NO_BYTE_LIMIT : 0, (pointer) =>
    exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_BYTES, pointer));
  if (lines > 0) setHistoryLimit(exports, terminal, columns, lines);
}

/**
 * PageList.Limits.enforce drops a whole historical page as soon as the line limit is exceeded.
 * Leave room for one such eviction. At width 80 a page can hold 573 rows, so passing 100
 * straight through lets history fall to a single row. This is a limit, not an allocation.
 *
 * Bound the standard page at the pinned vt-1.1.0 (src/terminal/page.zig, std_capacity and
 * Capacity.fitRows). Each row costs one u64 header and one u64 per cell. Allow the full
 * 64-byte cell alignment and one wasm page of rounding beyond the 215 × 215 grid.
 * Pages trading rows for extra styles or graphemes only hold fewer rows.
 */
export function setHistoryLimit(exports: GhosttyExports, terminal: number, columns: number, target: number): void {
  const words = 215 * (215 + 1) + (64 + 65_536) / 8;
  // PageList.initialCapacity falls back to the standard row count when even one
  // row cannot fit the standard allocation. Cover that case at extreme widths.
  const standardRows = Math.floor(words / (columns + 1));
  const pageRows = columns >= 215 * 216 ? 215 : standardRows;
  const limit = Math.min(0xffff_ffff, Math.floor(target) + pageRows - 1);
  setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_LINES)", "u32", limit, (pointer) =>
    exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_LINES, pointer));
}
