import * as GhosttyTerminalOption from '../../wasm/abi/GhosttyTerminalOption.ts';
import type { GhosttyExports } from '../../wasm/abi.ts';
import { withMemory } from '../../wasm/conventions.ts';
import { check } from '../../wasm/result.ts';
import type { RGB } from '../../domain/color.ts';
import { themeColors, type ITheme } from '../../domain/theme.ts';

/** The color options in terminal.h take one GhosttyColorRgb, 256 for the palette, or null to reset. */
export function setColors(exports: GhosttyExports, terminal: number, option: number, color: RGB | RGB[] | null): void {
  const colors = color === null ? [] : Array.isArray(color) ? color : [color];
  if (color !== null && option === GhosttyTerminalOption.COLOR_PALETTE && colors.length !== 256) {
    throw new Error(`Palette must have 256 entries, got ${colors.length}`);
  }
  withMemory(exports, colors.length * 3, (pointer) => {
    const bytes = new Uint8Array(exports.memory.buffer);
    let at = pointer;
    for (const { r, g, b } of colors) {
      bytes[at++] = r;
      bytes[at++] = g;
      bytes[at++] = b;
    }
    check('ghostty_terminal_set(color)', exports.ghostty_terminal_set(terminal, option, pointer));
  });
}

/**
 * Set the terminal's default colors, for the program's color queries (OSC 4, 10, 11 and 12) and for drawing. A color
 * the program set itself stays: the engine keeps it apart from the default (`terminal.h`, `GHOSTTY_TERMINAL_OPT_COLOR_*`).
 * Null clears them: the engine then draws with its own and leaves the queries unanswered.
 */
export function applyTheme(exports: GhosttyExports, terminal: number, theme: ITheme | null): void {
  const colors = theme ? themeColors(theme) : { foreground: null, background: null, cursor: null, palette: null };
  setColors(exports, terminal, GhosttyTerminalOption.COLOR_FOREGROUND, colors.foreground);
  setColors(exports, terminal, GhosttyTerminalOption.COLOR_BACKGROUND, colors.background);
  setColors(exports, terminal, GhosttyTerminalOption.COLOR_CURSOR, colors.cursor);
  setColors(exports, terminal, GhosttyTerminalOption.COLOR_PALETTE, colors.palette);
}
