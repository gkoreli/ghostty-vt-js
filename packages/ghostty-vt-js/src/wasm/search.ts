/**
 * Ghostty's terminal search (`search.h`, `guides/search.md`). A `GhosttySearch` finds a string in the active area and
 * scrollback of both screens. Its results stay in sync with the live screens: they survive alternate-screen switches,
 * resize, reflow, reset and scrollback pruning. Every match is a selection, read here as a {@link ScreenRange}.
 *
 * Matching is byte-exact, except ASCII letters, which compare case-insensitively.
 */

import { GhosttyResult, GhosttySearchData, GhosttySearchOption, GhosttySearchScroll, type GhosttyExports } from "./abi.ts";
import { createHandle, withMemory } from "./conventions.ts";
import { offsetOf, readU32, sizeOf, writeU32 } from "./memory.ts";
import { check } from "./result.ts";
import type { ScreenRange } from "../domain/screen-range.ts";
import { readRange } from "./selection.ts";

/** Where a search stands: how many matches, which one is selected (0 the newest), and its range. */
export interface SearchState {
  readonly total: number;
  readonly index: number | null;
  readonly match: ScreenRange | null;
}

/** Which way to step: `older` from the bottom up into history, as Ghostty's "next" goes; `newer` back down. */
export type SearchDirection = "older" | "newer";

/** One search over one terminal. It never scrolls: the caller shows the match it selects. */
export class TerminalSearch {
  private readonly exports: GhosttyExports;
  private readonly terminal: number;
  private readonly handle: number;

  constructor(exports: GhosttyExports, terminal: number) {
    this.exports = exports;
    this.terminal = terminal;
    this.handle = createHandle(exports, "ghostty_search_new", (slot) => exports.ghostty_search_new(0, slot, terminal));
    // Our viewport is not the engine's (ADR-031 decision 7), so the engine must not scroll its own.
    withMemory(exports, 4, (scroll) => {
      writeU32(exports.memory, scroll, GhosttySearchScroll.NONE);
      check("ghostty_search_set", exports.ghostty_search_set(this.handle, GhosttySearchOption.SELECT_SCROLL, scroll));
    });
  }

  /**
   * Look for `needle` and select the next match `direction` from the selected one. The same needle again keeps the
   * results, so a find bar can resubmit on every Enter. An empty needle clears the search.
   */
  find(needle: string, direction: SearchDirection): SearchState {
    this.setNeedle(needle);
    if (needle === "") return { total: 0, index: null, match: null };
    check("ghostty_search_run", this.exports.ghostty_search_run(this.handle));
    const result = direction === "older" ? this.exports.ghostty_search_select_next(this.handle) : this.exports.ghostty_search_select_prev(this.handle);
    if (result !== GhosttyResult.NO_VALUE) check("ghostty_search_select", result);
    return this.state();
  }

  /** The count, the selected index and the selected match, as of the last step. */
  state(): SearchState {
    const exports = this.exports;
    const size = (data: number) =>
      withMemory(exports, 4, (out) => (exports.ghostty_search_get(this.handle, data, out) === GhosttyResult.SUCCESS ? readU32(exports.memory, out) : null));
    const match = withMemory(exports, sizeOf("GhosttySelection"), (out) =>
      exports.ghostty_search_get(this.handle, GhosttySearchData.SELECTED_MATCH, out) === GhosttyResult.SUCCESS ? readRange(exports, this.terminal, out) : null,
    );
    return { total: size(GhosttySearchData.TOTAL_MATCHES) ?? 0, index: size(GhosttySearchData.SELECTED_INDEX), match };
  }

  /** Free the search. Its terminal stays. */
  free(): void {
    this.exports.ghostty_search_free(this.handle);
  }

  private setNeedle(needle: string): void {
    const exports = this.exports;
    const bytes = new TextEncoder().encode(needle);
    withMemory(exports, bytes.length + sizeOf("GhosttyString"), (pointer) => {
      const text = pointer + sizeOf("GhosttyString");
      new Uint8Array(exports.memory.buffer, text, bytes.length).set(bytes);
      writeU32(exports.memory, pointer + offsetOf("GhosttyString", "ptr"), text);
      writeU32(exports.memory, pointer + offsetOf("GhosttyString", "len"), bytes.length);
      check("ghostty_search_set", exports.ghostty_search_set(this.handle, GhosttySearchOption.NEEDLE, bytes.length > 0 ? pointer : 0));
    });
  }
}
