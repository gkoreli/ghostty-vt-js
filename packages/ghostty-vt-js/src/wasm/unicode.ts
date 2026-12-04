/**
 * Text measured as the terminal measures it (`unicode.h`): the same width table the engine uses when it prints, for
 * text not written yet, such as an input method's preedit.
 */

import type { GhosttyExports } from "./abi.ts";

/** The cells a codepoint takes when printed: 0, 1 or 2 (`ghostty_unicode_codepoint_width`, pure, never fails). */
export function codepointWidth(exports: GhosttyExports, codepoint: number): number {
  return exports.ghostty_unicode_codepoint_width(codepoint);
}
