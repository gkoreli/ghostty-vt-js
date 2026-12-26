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
import { validateScrollbackBytes } from "../domain/scrollback.ts";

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

export interface TerminalConfig {
  cols: number;
  rows: number;
  maxScrollback?: number;
  maxScrollbackBytes?: number;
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
  const { cols, rows, maxScrollback = 0, maxScrollbackBytes, graphemeWidthMethod = DEFAULT_GRAPHEME_WIDTH_METHOD } = options;
  const terminal = createHandle(exports, "ghostty_terminal_new", (slot) => exports.ghostty_terminal_new(0, slot, cols, rows));
  try {
    keepScrollback(exports, terminal, maxScrollback, maxScrollbackBytes);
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
export function keepScrollback(exports: GhosttyExports, terminal: number, scrollbackLines: number, bytes = Infinity): void {
  const lines = Math.max(0, Math.floor(scrollbackLines));
  setScrollbackBytes(exports, terminal, lines, bytes);
  if (lines > 0) {
    setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_LINES)", "u32", lines, (pointer) =>
      exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_LINES, pointer));
  }
}

/** Update only the byte budget. A zero row target always wins, including after the budget is lifted. */
export function setScrollbackBytes(exports: GhosttyExports, terminal: number, lines: number, bytes: number): void {
  validateScrollbackBytes(bytes);
  const limit = lines >= 1 ? (bytes === Infinity ? NO_BYTE_LIMIT : bytes) : 0;
  setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_BYTES)", "u32", limit, (pointer) =>
    exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_BYTES, pointer));
}
