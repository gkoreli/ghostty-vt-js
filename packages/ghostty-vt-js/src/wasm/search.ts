/**
 * Ghostty's terminal search (`search.h`, `guides/search.md`). A `GhosttySearch` finds a string in the active area and
 * scrollback of both screens. Its results stay in sync with the live screens: they survive alternate-screen switches,
 * resize, reflow, reset and scrollback pruning. Every match is a selection, read here as a {@link ScreenRange}.
 *
 * Matching is byte-exact, except ASCII letters, which compare case-insensitively.
 */

import { GhosttyResult, GhosttySearchData, GhosttySearchOption, GhosttySearchScroll, type GhosttyExports } from "./abi.ts";
import { createHandle, ScratchBuffer, withMemory } from "./conventions.ts";
import { sizeOf, writeU32 } from "./memory.ts";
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
  private readonly scratch: ScratchBuffer;
  private readonly range: ScratchBuffer;
  private needle?: string;

  constructor(exports: GhosttyExports, terminal: number) {
    this.exports = exports;
    this.terminal = terminal;
    this.scratch = new ScratchBuffer(exports);
    this.range = new ScratchBuffer(exports);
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
    // wasm32: three enum keys, three output pointers, out_written, total, index, then the selection.
    // search.h stops at the first absent field. Read total first so a missing selection retains the count.
    const matchOffset = 9 * 4;
    return this.scratch.with(matchOffset + sizeOf("GhosttySelection"), (ptr) => {
      const match = ptr + matchOffset;
      const words = new Uint32Array(exports.memory.buffer, ptr, 9);
      words[0] = GhosttySearchData.TOTAL_MATCHES;
      words[1] = GhosttySearchData.SELECTED_INDEX;
      words[2] = GhosttySearchData.SELECTED_MATCH;
      words[3] = ptr + 7 * 4;
      words[4] = ptr + 8 * 4;
      words[5] = match;
      const result = exports.ghostty_search_get_multi(this.handle, 3, ptr, ptr + 3 * 4, ptr + 6 * 4);
      const [written, total, index] = new Uint32Array(exports.memory.buffer, ptr + 6 * 4, 3);
      if (result !== GhosttyResult.NO_VALUE || written === 0) check("ghostty_search_get_multi", result);
      return {
        total,
        index: written >= 2 ? index : null,
        match: written === 3 ? readRange(exports, this.terminal, match, this.range) : null,
      };
    });
  }

  /** Free the search. Its terminal stays. */
  free(): void {
    this.scratch.dispose();
    this.range.dispose();
    this.needle = undefined;
    this.exports.ghostty_search_free(this.handle);
  }

  private setNeedle(needle: string): void {
    if (needle === this.needle) return;
    // The search copies its input. Continue to run it on every step to pick up terminal changes.
    const set = (ptr: number) => check("ghostty_search_set", this.exports.ghostty_search_set(this.handle, GhosttySearchOption.NEEDLE, ptr));
    if (needle) this.scratch.withString(needle, set);
    else set(0);
    // Avoid keeping a second copy of an arbitrarily large paste.
    this.needle = needle.length <= 256 ? needle : undefined;
  }
}
