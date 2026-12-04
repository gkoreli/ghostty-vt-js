/**
 * @module wasm/terminal
 *
 * The one way a libghostty-vt terminal is made, shared by the headless screen emulator and the browser terminal, so a
 * scrollback setting means the same lines in both.
 */
import { GhosttyTerminalOption, type GhosttyExports } from "./abi.ts";
import { createHandle, setScalar } from "./conventions.ts";

/** `SIZE_MAX` on wasm32, where `size_t` is 32 bits: "Pass SIZE_MAX for no byte limit" (`terminal.h`). */
const NO_BYTE_LIMIT = 0xffff_ffff;

/**
 * Create a terminal of `columns` × `rows` that keeps `scrollbackLines` lines of history, and none for 0.
 *
 * libghostty-vt has two scrollback limits, and "the first-reached limit is used first" (`terminal.h`,
 * `GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES`). Its byte limit defaults to 10,000 bytes, a single page in practice,
 * which ended an 80-column terminal's history at about 800 lines whatever line limit was set. So a line count lifts the
 * byte limit and the lines decide; 0 sets the byte limit to 0, which "disables scrollback".
 *
 * @throws {GhosttyError} If the terminal cannot be created or an option is refused; no terminal is left behind.
 */
export function newTerminal(exports: GhosttyExports, columns: number, rows: number, scrollbackLines: number): number {
  const terminal = createHandle(exports, "ghostty_terminal_new", (slot) => exports.ghostty_terminal_new(0, slot, columns, rows));
  try {
    keepScrollback(exports, terminal, scrollbackLines);
    return terminal;
  } catch (error) {
    exports.ghostty_terminal_free(terminal);
    throw error;
  }
}

/**
 * Keep `scrollbackLines` lines of history, and none for 0, by the rule {@link newTerminal} explains. Also for a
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
