/**
 * What the engine knows of a shell's prompts from OSC 133 (`terminal.h`, ADR-035): whether the cursor is at one, and
 * where a jump by prompts lands, by the engine's own navigation (`GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA_PROMPT`).
 */

import * as GhosttyTerminalData from "./abi/GhosttyTerminalData.ts";
import {
  GhosttyTerminalScrollViewportLayout,
  GhosttyTerminalScrollbarLayout,
  GhosttyTerminalScrollViewportTag,
  type GhosttyExports,
} from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { readU8 } from "./memory.ts";
import { check } from "./result.ts";

/**
 * Whether the cursor is at a shell prompt or its input (`GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT`). False without
 * prompt marks and on the alternate screen. Ghostty asks it before closing a terminal without confirmation.
 */
export function cursorAtPrompt(exports: GhosttyExports, terminal: number): boolean {
  return withMemory(exports, 1, (out) => {
    check("ghostty_terminal_get", exports.ghostty_terminal_get(terminal, GhosttyTerminalData.CURSOR_AT_PROMPT, out));
    return readU8(exports.memory, out) !== 0;
  });
}

function scrollViewport(exports: GhosttyExports, terminal: number, tag: number, value: number): void {
  withMemory(exports, GhosttyTerminalScrollViewportLayout.size, (pointer) => {
    const view = new DataView(exports.memory.buffer);
    view.setUint32(pointer + GhosttyTerminalScrollViewportLayout.offset.tag, tag, true);
    // The value union is an intptr_t or a size_t, 32 bits on wasm32, written signed for the deltas.
    view.setInt32(pointer + GhosttyTerminalScrollViewportLayout.offset.value, value, true);
    check("ghostty_terminal_scroll_viewport", exports.ghostty_terminal_scroll_viewport(terminal, pointer));
  });
}

/** The viewport's top row in the scrollable area (`GhosttyTerminalScrollbar.offset`), the row space of a ROW scroll. */
export function viewportTop(exports: GhosttyExports, terminal: number): number {
  return withMemory(exports, GhosttyTerminalScrollbarLayout.size, (out) => {
    check("ghostty_terminal_get", exports.ghostty_terminal_get(terminal, GhosttyTerminalData.SCROLLBAR, out));
    return Number(new DataView(exports.memory.buffer).getBigUint64(out + GhosttyTerminalScrollbarLayout.offset.offset, true));
  });
}

/**
 * The top row a viewport at `top` lands on after `delta` prompts, back (negative) or forward, as Ghostty's
 * `jump_to_prompt` moves it: to the prompt's row, to the last prompt there is when fewer remain, or to the active area
 * past the last one; nowhere new without prompt marks. Rows count from the top of the scrollback. The engine's
 * viewport is put back at the bottom, where the browser terminal keeps it between frames (ADR-031 decision 7).
 */
export function promptJump(exports: GhosttyExports, terminal: number, top: number, delta: number): number {
  scrollViewport(exports, terminal, GhosttyTerminalScrollViewportTag.ROW, top);
  try {
    scrollViewport(exports, terminal, GhosttyTerminalScrollViewportTag.DELTA_PROMPT, delta);
    return viewportTop(exports, terminal);
  } finally {
    scrollViewport(exports, terminal, GhosttyTerminalScrollViewportTag.BOTTOM, 0);
  }
}
