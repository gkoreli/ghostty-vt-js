/**
 * Ghostty's terminal search (`search.h`, `guides/search.md`). A `GhosttySearch` finds a string in the active area and
 * scrollback of both screens. Its results stay in sync with the live screens: they survive alternate-screen switches,
 * resize, reflow, reset and scrollback pruning. Every match is a selection, read here as a {@link ScreenRange}.
 *
 * Matching is byte-exact, except ASCII letters, which compare case-insensitively.
 */

import { GhosttyResult, GhosttySearchData, GhosttySearchOption, GhosttySearchScroll, GhosttySearchStatus, type GhosttyExports } from "./abi.ts";
import { createHandle, ScratchBuffer, withMemory } from "./conventions.ts";
import { offsetOf, readU32, sizeOf, writeU32 } from "./memory.ts";
import { check } from "./result.ts";
import { sameRange, type ScreenRange } from "../domain/screen-range.ts";
import { readCell, readRange } from "./selection.ts";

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
    return this.select(direction);
  }

  /** Navigate the results already available, without running the remaining search. */
  select(direction: SearchDirection): SearchState {
    const result = direction === "older" ? this.exports.ghostty_search_select_next(this.handle) : this.exports.ghostty_search_select_prev(this.handle);
    if (result !== GhosttyResult.NO_VALUE) check("ghostty_search_select", result);
    return this.state();
  }

  /** Refresh the active screen and the pages at the terminal's current viewport. */
  feed(): void {
    check("ghostty_search_feed", this.exports.ghostty_search_feed(this.handle));
  }

  /** Give history at least one tick. The clock bounds a series of native calls, never an individual call. */
  advance(deadline: number): boolean {
    const ex = this.exports;
    return this.scratch.with(sizeOf("GhosttySearchStatus"), out => {
      do {
        check("ghostty_search_tick", ex.ghostty_search_tick(this.handle, out));
        const status = readU32(ex.memory, out);
        if (status === GhosttySearchStatus.COMPLETE) return true;
        if (status === GhosttySearchStatus.FEED_REQUIRED) this.feed();
      } while (performance.now() < deadline);
      return false;
    });
  }

  /** Some engine versions repeat or misorder page-boundary hits. Return distinct ranges
   * in reverse reading order, independently of the current viewport. */
  all(needle: string): ScreenRange[] {
    this.setNeedle(needle);
    if (!needle) return [];
    check("ghostty_search_run", this.exports.ghostty_search_run(this.handle));
    const matches = this.readMatches(GhosttySearchData.MATCHES, 0, Infinity);
    matches.sort((a, b) => b.start.y - a.start.y || b.start.x - a.start.x || b.end.y - a.end.y || b.end.x - a.end.x);
    return matches.filter((m, i) => i === 0 || !sameRange(m, matches[i - 1]));
  }

  /** Viewport pages can extend past either edge of the displayed grid. */
  viewportMatches(top: number, rows: number): ScreenRange[] {
    return this.readMatches(GhosttySearchData.VIEWPORT_MATCHES, top, rows);
  }

  /** Copy into screen coordinates before the next terminal mutation. */
  private readMatches(key: GhosttySearchData, top: number, rows: number): ScreenRange[] {
    const ex = this.exports;
    const field = "GhosttySelectionBuffer";
    const stride = sizeOf("GhosttySelection");
    return this.scratch.with(sizeOf(field), buffer => {
      const get = () => ex.ghostty_search_get(this.handle, key, buffer);
      const result = get();
      if (result !== GhosttyResult.OUT_OF_SPACE) check("ghostty_search_get(matches)", result);
      const count = readU32(ex.memory, buffer + offsetOf(field, "len"));
      if (!count) return [];
      return withMemory(ex, count * stride, ptr => {
        writeU32(ex.memory, buffer + offsetOf(field, "ptr"), ptr);
        writeU32(ex.memory, buffer + offsetOf(field, "cap"), count);
        check("ghostty_search_get(matches)", get());
        return this.copyMatches(ptr, count, top, rows);
      });
    });
  }

  private copyMatches(ptr: number, count: number, top: number, rows: number): ScreenRange[] {
    const ex = this.exports;
    const stride = sizeOf("GhosttySelection");
    // A page can hold tens of thousands of matches outside the view. Use page and
    // page-local row only as an identity (grid_ref.h). Ghostty resolves screen coordinates.
    const startOffset = offsetOf("GhosttySelection", "start"), endOffset = offsetOf("GhosttySelection", "end");
    const node = offsetOf("GhosttyGridRef", "node"), y = offsetOf("GhosttyGridRef", "y");
    return this.range.with(sizeOf("GhosttyPointCoordinate"), out => {
      const matches: ScreenRange[] = [];
      let lastPage = -1, lastRow = -1;
      let view = new DataView(ex.memory.buffer);
      for (let i = 0; i < count; i++) {
        const at = ptr + i * stride;
        const first = at + startOffset, last = at + endOffset;
        const page = view.getUint32(first + node, true), row = view.getUint16(first + y, true);
        const single = page === view.getUint32(last + node, true) && row === view.getUint16(last + y, true);
        if (single && lastPage === page && lastRow === row) continue;
        const start = readCell(ex, this.terminal, first, out);
        if (single && start && (start.y < top || start.y >= top + rows)) {
          lastPage = page;
          lastRow = row;
        } else if (start) {
          const stop = readCell(ex, this.terminal, last, out);
          if (stop && stop.y >= top && start.y < top + rows) matches.push({ start, end: stop, rectangle: false });
        }
        if (view.buffer !== ex.memory.buffer) view = new DataView(ex.memory.buffer);
      }
      return matches;
    });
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

  setNeedle(needle: string): void {
    if (needle === this.needle) return;
    // The search copies its input. Continue to run it on every step to pick up terminal changes.
    const set = (ptr: number) => check("ghostty_search_set", this.exports.ghostty_search_set(this.handle, GhosttySearchOption.NEEDLE, ptr));
    if (needle) this.scratch.withString(needle, set);
    else set(0);
    // Avoid keeping a second copy of an arbitrarily large paste.
    this.needle = needle.length <= 256 ? needle : undefined;
  }
}
