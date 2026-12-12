/**
 * @module wasm/terminal
 *
 * The one way a libghostty-vt terminal is made, shared by the headless screen emulator and the browser terminal, so both
 * use the same scrollback policy and measure text the same way.
 */
import { GHOSTTY_MODE_GRAPHEME_CLUSTER, GhosttyTerminalOption, type GhosttyExports } from "./abi.ts";
import { createHandle, setScalar, withMemory } from "./conventions.ts";
import { offsetOf, sizeOf, writeU16, writeU8 } from "./memory.ts";
import { check } from "./result.ts";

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
    keepScrollback(exports, terminal, scrollbackLines);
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
  // GHOSTTY_TERMINAL_OPT_MODE_DEFAULT sets the mode and the value RIS restores (`terminal.h`), so a reset keeps it.
  withMemory(exports, sizeOf("GhosttyTerminalModeConfig"), (config) => {
    writeU16(exports.memory, config + offsetOf("GhosttyTerminalModeConfig", "mode"), GHOSTTY_MODE_GRAPHEME_CLUSTER);
    writeU8(exports.memory, config + offsetOf("GhosttyTerminalModeConfig", "value"), widths === "unicode" ? 1 : 0);
    check("ghostty_terminal_set(OPT_MODE_DEFAULT)", exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.MODE_DEFAULT, config));
  });
}

/**
 * Apply the scrollback target described by {@link newTerminal}. Also for a
 * terminal restored from a snapshot, which comes with the limits of the terminal that made it.
 *
 * @throws {GhosttyError} If an option is refused.
 */
export function keepScrollback(exports: GhosttyExports, terminal: number, scrollbackLines: number): void {
  const lines = Math.max(0, Math.floor(scrollbackLines));
  setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_BYTES)", "u32", lines > 0 ? NO_BYTE_LIMIT : 0, (pointer) =>
    exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_BYTES, pointer));
  if (lines > 0) {
    setScalar(exports, "ghostty_terminal_set(OPT_SCROLLBACK_MAX_LINES)", "u32", lines, (pointer) =>
      exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_LINES, pointer));
  }
}
