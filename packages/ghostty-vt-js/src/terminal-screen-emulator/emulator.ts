/**
 * @module terminal-screen-emulator/emulator
 *
 * The headless terminal screen: a libghostty-vt terminal in its own WebAssembly instance, written to as a pty would
 * write to it and read back through Ghostty's formatter.
 *
 * ```
 * createTerminalScreen()
 *   → instantiateEmulator()             one compiled module per realm, one instance per screen
 *     → ghostty_terminal_new            the terminal
 *       → write()   ghostty_terminal_vt_write
 *       → render()  a formatter: plain text, VT or HTML, cells only
 *       → replay()  a formatter with the extras a reconstruction needs, then the cursor
 *       → dispose() ghostty_terminal_free
 * ```
 *
 * @internal The implementation details are not part of the public API.
 * Users interact only through the {@link TerminalScreen} interface.
 */

import {
  OutputFormat,
  type TerminalScreen,
  type TerminalScreenConfig,
  type RenderOptions,
} from "./types.js";

import { instantiateEmulator, type GhosttyExports } from "./wasm-loader.js";
import {
  GHOSTTY_FORMATTER_EXTRAS_ALL,
  GHOSTTY_FORMATTER_EXTRAS_NONE,
  GHOSTTY_FORMATTER_EXTRA_CURSOR,
  GHOSTTY_FORMATTER_EXTRA_PALETTE,
  GhosttyFormatterOption,
  GhosttyTerminalData,
  GhosttyTerminalOption,
} from "../wasm/abi.js";
import { createHandle, getScalar, setScalar, takeAllocated, withMemory } from "../wasm/conventions.js";
import { check } from "../wasm/result.js";

// ─── Formatter extras ────────────────────────────────────────────────────────

/**
 * The state a replay asks Ghostty's formatter for (`TerminalScreen.replay`, ADR-029 Decision 4): every extra but two.
 * The formatter writes the modes and tab stops before the cells, so the alternate screen is entered before its cells
 * are drawn, and the rest after them (`TerminalFormatter.format` in `src/terminal/formatter.zig`).
 *
 * - `PALETTE` is left out: the formatter writes all 256 entries, the defaults included, over the viewer's theme.
 * - `CURSOR` is left out: the formatter writes its CUP before the scrolling region's DECSTBM, which moves the cursor
 *   home (still so at vt-1.0.2). The replay places the cursor itself, last ({@link cursorPosition}).
 *
 * `test/replay.test.mts`'s round trip catches either coming back.
 */
const REPLAY_EXTRAS = GHOSTTY_FORMATTER_EXTRAS_ALL & ~GHOSTTY_FORMATTER_EXTRA_PALETTE & ~GHOSTTY_FORMATTER_EXTRA_CURSOR;

/** The cursor's position as CUP (1-based), read with `ghostty_terminal_get` (`CURSOR_X`, `CURSOR_Y`, `terminal.h`). */
function cursorPosition(exports: GhosttyExports, terminal: number): string {
  const read = (key: number) => getScalar(exports, "ghostty_terminal_get", "u16", (out) => exports.ghostty_terminal_get(terminal, key, out));
  return `\x1b[${read(GhosttyTerminalData.CURSOR_Y) + 1};${read(GhosttyTerminalData.CURSOR_X) + 1}H`;
}

// ─── Screen rendering ────────────────────────────────────────────────────────

/** How one format call is asked: the `GHOSTTY_FORMATTER_OPT_*` values (`formatter.h`). */
interface FormatRequest {
  readonly format: number;
  readonly unwrap: boolean;
  readonly trim: boolean;
  readonly extras: number;
}

/**
 * Format the terminal's active screen with Ghostty's formatter: create one for the terminal, set its options by key,
 * format into a buffer the library allocates, and free both.
 *
 * @throws {GhosttyError} If any call fails.
 */
function formatScreen(exports: GhosttyExports, terminal: number, request: FormatRequest): string {
  const formatter = createHandle(exports, "ghostty_formatter_terminal_new", (slot) => exports.ghostty_formatter_terminal_new(0, slot, terminal));
  try {
    const set = (option: number, type: "u32" | "bool", value: number | boolean) =>
      setScalar(exports, "ghostty_formatter_set", type, value, (pointer) => exports.ghostty_formatter_set(formatter, option, pointer));
    set(GhosttyFormatterOption.EMIT, "u32", request.format);
    set(GhosttyFormatterOption.UNWRAP, "bool", request.unwrap);
    set(GhosttyFormatterOption.TRIM, "bool", request.trim);
    set(GhosttyFormatterOption.EXTRAS, "u32", request.extras);
    const bytes = withMemory(exports, 8, (out) => {
      check("ghostty_formatter_format_alloc", exports.ghostty_formatter_format_alloc(formatter, 0, out, out + 4));
      const view = new DataView(exports.memory.buffer);
      return takeAllocated(exports, view.getUint32(out, true), view.getUint32(out + 4, true));
    });
    return new TextDecoder().decode(bytes);
  } finally {
    exports.ghostty_formatter_free(formatter);
  }
}

// ─── Factory ─────────────────────────────────────────────────────────────────

/**
 * Create a new terminal screen emulator instance.
 *
 * Each call creates an independent terminal with its own WebAssembly memory, screen and cursor. The returned
 * {@link TerminalScreen}:
 * - `write()` — feed raw terminal bytes (as if from a PTY)
 * - `render()` — get the screen content in any format
 * - `replay()` — a sequence that reconstructs this terminal in another one
 * - `resize()` — change terminal dimensions
 * - `reset()` — clear everything and start fresh
 * - `dispose()` — free WASM memory when done
 *
 * @param config - Terminal dimensions and scrollback configuration.
 * @returns A ready-to-use terminal screen emulator.
 *
 * @throws {Error} If the WASM binary cannot be found or loaded.
 * @throws {GhosttyError} If the terminal cannot be created.
 *
 * @example
 * ```typescript
 * import { createTerminalScreen, OutputFormat } from "./index.js";
 *
 * const screen = await createTerminalScreen({ columns: 120, rows: 40 });
 * screen.write("\x1b[1;31mERROR\x1b[0m: connection refused\r\n");
 * console.log(screen.render(OutputFormat.PlainText)); // for an agent
 * console.log(screen.render(OutputFormat.Html));      // for a page
 * screen.dispose();
 * ```
 */
export async function createTerminalScreen(
  config: TerminalScreenConfig = {},
): Promise<TerminalScreen> {
  const {
    columns = 80,
    rows = 24,
    maxScrollbackLines = 0,
  } = config;

  const { exports } = await instantiateEmulator();
  const terminal = createHandle(exports, "ghostty_terminal_new", (slot) => exports.ghostty_terminal_new(0, slot, columns, rows));
  if (maxScrollbackLines > 0) {
    setScalar(exports, "ghostty_terminal_set", "u32", maxScrollbackLines, (pointer) =>
      exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.SCROLLBACK_MAX_LINES, pointer));
  }

  let isDisposed = false;

  /** @throws {Error} If the screen has been disposed. */
  function assertAlive(): void {
    if (isDisposed) {
      throw new Error(
        "This TerminalScreen has been disposed and cannot be used. " +
          "Create a new instance with createTerminalScreen().",
      );
    }
  }

  const screen: TerminalScreen = {
    write(data: string | Uint8Array): void {
      assertAlive();
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
      if (bytes.length === 0) return;
      withMemory(exports, bytes.length, (pointer) => {
        new Uint8Array(exports.memory.buffer).set(bytes, pointer);
        exports.ghostty_terminal_vt_write(terminal, pointer, bytes.length);
      });
    },

    render(options?: RenderOptions | OutputFormat): string {
      assertAlive();
      const request: RenderOptions = typeof options === "object" ? options : { format: options ?? OutputFormat.PlainText };
      return formatScreen(exports, terminal, {
        format: request.format,
        unwrap: request.unwrapSoftWraps ?? false,
        trim: request.trimTrailingWhitespace ?? true,
        // Cells and their styling only, as render() has always been; a new formatter's default would add the palette.
        extras: GHOSTTY_FORMATTER_EXTRAS_NONE,
      });
    },

    replay(): string {
      assertAlive();
      const state = formatScreen(exports, terminal, { format: OutputFormat.AnsiEscapes, unwrap: false, trim: true, extras: REPLAY_EXTRAS });
      return `\x1bc${state}${cursorPosition(exports, terminal)}`;
    },

    resize(newColumns: number, newRows: number): void {
      assertAlive();
      if (newColumns <= 0 || newRows <= 0) {
        throw new Error(
          `Invalid dimensions: ${newColumns}×${newRows}. Both must be positive integers.`,
        );
      }
      // No cell pixel size: a headless screen has no pixels, and only size reports (CSI 14 t) read them.
      check("ghostty_terminal_resize", exports.ghostty_terminal_resize(terminal, newColumns, newRows, 0, 0));
    },

    reset(): void {
      assertAlive();
      exports.ghostty_terminal_reset(terminal);
    },

    dispose(): void {
      if (isDisposed) return;
      isDisposed = true;
      exports.ghostty_terminal_free(terminal);
    },
  };

  return screen;
}
