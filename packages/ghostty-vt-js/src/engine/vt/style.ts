/**
 * @module engine/vt/style
 *
 * Reading `GhosttyStyle` and `GhosttyStyleColor` out of WebAssembly memory (`style.h`).
 *
 * Since libghostty-vt 1.0 a style is a frozen 16-byte struct: three colors, then one `uint16_t` of flags whose bits are
 * the `GHOSTTY_STYLE_FLAG_*` macros, with the underline kind in the bits `GHOSTTY_STYLE_UNDERLINE_MASK` selects. A
 * color is a one-byte tag and a three-byte value (a palette index or an RGB triple). Offsets come from the release's
 * manifest.
 */

import {
  GhosttyStyleColorLayout,
  GhosttyStyleLayout,
  GHOSTTY_STYLE_FLAG_BLINK,
  GHOSTTY_STYLE_FLAG_BOLD,
  GHOSTTY_STYLE_FLAG_FAINT,
  GHOSTTY_STYLE_FLAG_INVERSE,
  GHOSTTY_STYLE_FLAG_INVISIBLE,
  GHOSTTY_STYLE_FLAG_ITALIC,
  GHOSTTY_STYLE_FLAG_OVERLINE,
  GHOSTTY_STYLE_FLAG_STRIKETHROUGH,
  GHOSTTY_STYLE_UNDERLINE_MASK,
  GHOSTTY_STYLE_UNDERLINE_SHIFT,
} from "../../wasm/abi.ts";
import { readRgb } from "../../wasm/memory.ts";
import { CellFlags, type Style, StyleColorTag } from "../types.ts";

const FLAGS = GhosttyStyleLayout.offset.flags;
const COLOR_TAG = GhosttyStyleColorLayout.offset.tag;
const COLOR_VALUE = GhosttyStyleColorLayout.offset.value;

/** The underline kind in a style's flags: a `GhosttySgrUnderline` value, 0 for none. */
function underlineOf(flags: number): number {
  return (flags & GHOSTTY_STYLE_UNDERLINE_MASK) >> GHOSTTY_STYLE_UNDERLINE_SHIFT;
}

/** A style's {@link CellFlags}, read from the `GhosttyStyle` at `basePtr`. */
export function readStyleFlags(memory: WebAssembly.Memory, basePtr: number): number {
  return readStyleFlagsFromView(new DataView(memory.buffer), basePtr);
}

/** The same as {@link readStyleFlags}, through a view the caller already holds for this frame. */
export function readStyleFlagsFromView(view: DataView, basePtr: number): number {
  const style = view.getUint16(basePtr + FLAGS, true);
  let flags = 0;
  if (style & GHOSTTY_STYLE_FLAG_BOLD) flags |= CellFlags.BOLD;
  if (style & GHOSTTY_STYLE_FLAG_ITALIC) flags |= CellFlags.ITALIC;
  if (underlineOf(style) > 0) flags |= CellFlags.UNDERLINE;
  if (style & GHOSTTY_STYLE_FLAG_STRIKETHROUGH) flags |= CellFlags.STRIKETHROUGH;
  if (style & GHOSTTY_STYLE_FLAG_INVERSE) flags |= CellFlags.INVERSE;
  if (style & GHOSTTY_STYLE_FLAG_INVISIBLE) flags |= CellFlags.INVISIBLE;
  if (style & GHOSTTY_STYLE_FLAG_BLINK) flags |= CellFlags.BLINK;
  if (style & GHOSTTY_STYLE_FLAG_FAINT) flags |= CellFlags.FAINT;
  return flags;
}

/** The whole `GhosttyStyle` at `basePtr`. */
export function readStyle(memory: WebAssembly.Memory, basePtr: number): Style {
  const flags = new DataView(memory.buffer).getUint16(basePtr + FLAGS, true);
  return {
    fgColor: readStyleColor(memory, basePtr + GhosttyStyleLayout.offset.fg_color),
    bgColor: readStyleColor(memory, basePtr + GhosttyStyleLayout.offset.bg_color),
    underlineColor: readStyleColor(memory, basePtr + GhosttyStyleLayout.offset.underline_color),
    bold: (flags & GHOSTTY_STYLE_FLAG_BOLD) !== 0,
    italic: (flags & GHOSTTY_STYLE_FLAG_ITALIC) !== 0,
    faint: (flags & GHOSTTY_STYLE_FLAG_FAINT) !== 0,
    blink: (flags & GHOSTTY_STYLE_FLAG_BLINK) !== 0,
    inverse: (flags & GHOSTTY_STYLE_FLAG_INVERSE) !== 0,
    invisible: (flags & GHOSTTY_STYLE_FLAG_INVISIBLE) !== 0,
    strikethrough: (flags & GHOSTTY_STYLE_FLAG_STRIKETHROUGH) !== 0,
    overline: (flags & GHOSTTY_STYLE_FLAG_OVERLINE) !== 0,
    underline: underlineOf(flags),
  };
}

/** The `GhosttyStyleColor` at `basePtr`: none, a palette index, or an RGB triple. */
export function readStyleColor(memory: WebAssembly.Memory, basePtr: number) {
  const tag = new DataView(memory.buffer).getUint8(basePtr + COLOR_TAG) as StyleColorTag;
  if (tag === StyleColorTag.RGB) {
    return { tag, rgb: readRgb(memory, basePtr + COLOR_VALUE) } as const;
  }
  if (tag === StyleColorTag.PALETTE) {
    return { tag, palette: new DataView(memory.buffer).getUint8(basePtr + COLOR_VALUE) } as const;
  }
  return { tag: StyleColorTag.NONE } as const;
}

/**
 * Resolve a tagged {@link readStyleColor} value to concrete RGB:
 * RGB passes through, PALETTE indexes the 256-entry palette, NONE (or a
 * missing style) falls back to the caller's default. The single vocabulary
 * for turning style colors into paintable RGB — scrollback and any future
 * consumer must use this rather than substituting defaults.
 */
export function resolveStyleColor(
  color: ReturnType<typeof readStyleColor> | undefined,
  palette: { r: number; g: number; b: number }[],
  fallback: { r: number; g: number; b: number },
): { r: number; g: number; b: number } {
  if (!color) return fallback;
  if (color.tag === StyleColorTag.RGB) return color.rgb;
  if (color.tag === StyleColorTag.PALETTE) return palette[color.palette] ?? fallback;
  return fallback;
}
