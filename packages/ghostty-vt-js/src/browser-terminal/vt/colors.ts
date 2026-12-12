import { GhosttyTerminalOption, type GhosttyExports } from '../../wasm/abi.ts';
import { withMemory } from '../../wasm/conventions.ts';
import { check } from '../../wasm/result.ts';
import type { RGB } from '../types.ts';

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
