/**
 * @module terminal-screen-emulator/emulator
 *
 * The screen emulator's API over a headless terminal (`../headless/terminal.ts`), which does the work.
 *
 * @internal The implementation details are not part of the public API.
 * Users interact only through the {@link TerminalScreen} interface.
 */

import { loadEngine } from "../headless/engine.ts";
import type { FormatOptions } from "../headless/terminal.ts";
import { OutputFormat, type RenderOptions, type TerminalScreen, type TerminalScreenConfig } from "./types.ts";

const FORMATS: Readonly<Record<OutputFormat, FormatOptions["format"]>> = {
  [OutputFormat.PlainText]: "text",
  [OutputFormat.AnsiEscapes]: "ansi",
  [OutputFormat.Html]: "html",
};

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
 * `createHeadlessTerminal` (`@gkoreli/ghostty-vt-js/headless`) makes the terminal this one is built on, which also has
 * the screen as data, events, the answers to a program's queries, and input.
 *
 * @param config - Terminal dimensions and scrollback configuration.
 * @returns A ready-to-use terminal screen emulator.
 *
 * @throws {Error} If the WASM binary cannot be found or loaded.
 * @throws {GhosttyError} If the terminal cannot be created.
 *
 * @example
 * ```typescript
 * import { createTerminalScreen, OutputFormat } from "@gkoreli/ghostty-vt-js/terminal-screen-emulator";
 *
 * const screen = await createTerminalScreen({ columns: 120, rows: 40 });
 * screen.write("\x1b[1;31mERROR\x1b[0m: connection refused\r\n");
 * console.log(screen.render(OutputFormat.PlainText)); // for an agent
 * console.log(screen.render(OutputFormat.Html));      // for a page
 * screen.dispose();
 * ```
 */
export async function createTerminalScreen(config: TerminalScreenConfig = {}): Promise<TerminalScreen> {
  const { columns, rows, maxScrollbackLines = 0, graphemeWidthMethod } = config;
  const terminal = (await loadEngine()).createTerminal({
    columns, rows, scrollback: maxScrollbackLines, scrollbackBytes: config.maxScrollbackBytes, graphemeWidthMethod,
  });
  return {
    write: (data) => terminal.write(data),
    render(options = OutputFormat.PlainText) {
      const request: RenderOptions = typeof options === "object" ? options : { format: options };
      return terminal.format({
        format: FORMATS[request.format],
        scrollback: Infinity,
        unwrap: request.unwrapSoftWraps,
        trim: request.trimTrailingWhitespace,
        palette: false,
      });
    },
    replay: () => terminal.replay(),
    snapshot: () => terminal.snapshot(),
    engineVersion: terminal.engineVersion,
    resize: (newColumns, newRows) => terminal.resize(newColumns, newRows),
    reset: () => terminal.reset(),
    dispose: () => terminal.dispose(),
  };
}
