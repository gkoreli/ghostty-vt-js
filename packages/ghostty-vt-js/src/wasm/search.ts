/**
 * Ghostty's terminal search (`search.h`, `guides/search.md`). A `GhosttySearch` finds a string in the active area and
 * scrollback of both screens. Its results stay in sync with the live screens: they survive alternate-screen switches,
 * resize, reflow, reset and scrollback pruning. Every match is a selection, read here as a {@link ScreenRange}.
 *
 * Matching is byte-exact, except ASCII letters, which compare case-insensitively.
 */

import {
  GhosttyGridRefLayout,
  GhosttyPointCoordinateLayout,
  GhosttySearchStatusLayout,
  GhosttySelectionBufferLayout,
  GhosttySelectionLayout,
  GhosttyResult,
  GhosttySearchData,
  GhosttySearchOption,
  GhosttySearchScroll,
  GhosttySearchStatus,
  type GhosttyExports,
} from "./abi.ts";
import { createHandle, ScratchBuffer, withMemory } from "./conventions.ts";
import { readU32, writeU32 } from "./memory.ts";
import { check } from "./result.ts";
import type { ScreenRange } from "../domain/screen-range.ts";
import { readCell } from "./selection.ts";

import { SearchIndex, type SearchDirection, type SearchState } from "../domain/search.ts";

const BUFFER = GhosttySelectionBufferLayout.size;
const STRIDE = GhosttySelectionLayout.size;
const HEADER = 20 + BUFFER * 2;
const DEFAULT_MATCHES = 8;

/** One search over one terminal. It never scrolls: the caller shows the match it selects. */
export class TerminalSearch {
  private readonly exports: GhosttyExports;
  private readonly terminal: number;
  private readonly handle: number;
  private readonly scratch: ScratchBuffer;
  private readonly range: ScratchBuffer;
  private needle?: string;
  private current: ScreenRange | null = null;
  private results?: SearchIndex;

  constructor(exports: GhosttyExports, terminal: number) {
    this.exports = exports;
    this.terminal = terminal;
    this.scratch = new ScratchBuffer(exports, HEADER + 2 * DEFAULT_MATCHES * STRIDE);
    this.range = new ScratchBuffer(exports);
    this.handle = createHandle(exports, "ghostty_search_new", (slot) => exports.ghostty_search_new(0, slot, terminal));
    // Our viewport is not the engine's (ADR-031 decision 7), so the engine must not scroll its own.
    withMemory(exports, 4, (scroll) => {
      writeU32(exports.memory, scroll, GhosttySearchScroll.NONE);
      check("ghostty_search_set", exports.ghostty_search_set(this.handle, GhosttySearchOption.SELECT_SCROLL, scroll));
    });
  }

  /** The native history and viewport scans overlap and can disagree at a page boundary in 1.1.0.
   * Keep both scans native. Resolve borrowed selections before the terminal can change. */
  matches(needle: string): readonly ScreenRange[] {
    this.setNeedle(needle);
    if (!needle) return Object.freeze([]);
    check("ghostty_search_run", this.exports.ghostty_search_run(this.handle));
    return this.readMatches().ranges();
  }

  find(needle: string, direction: SearchDirection): SearchState {
    this.setNeedle(needle);
    if (!needle) return { total: 0, index: null, match: null };
    check("ghostty_search_run", this.exports.ghostty_search_run(this.handle));
    this.results = this.readMatches();
    return this.select(direction);
  }

  select(direction: SearchDirection): SearchState {
    const state = (this.results ?? this.readMatches()).state(this.current, direction);
    this.current = state.match;
    return state;
  }

  state(): SearchState {
    return (this.results ?? this.readMatches()).state(this.current);
  }

  /** Intermediate totals are provisional. Never copy all of history on each tick. */
  progress(): SearchState {
    return this.scratch.with(4, out => {
      check("ghostty_search_get", this.exports.ghostty_search_get(this.handle, GhosttySearchData.TOTAL_MATCHES, out));
      return { total: readU32(this.exports.memory, out), index: null, match: this.current };
    });
  }

  invalidate(): void {
    this.results = undefined;
  }

  private readMatches(): SearchIndex {
    const ex = this.exports;
    const { memory } = ex;
    let full = DEFAULT_MATCHES, viewport = DEFAULT_MATCHES;
    // A short search fits the reusable scratch. Each undersized buffer reports its exact requirement.
    for (;;) {
      const matches = this.scratch.with(HEADER + (full + viewport) * STRIDE, p => {
        const all = p + 20, visible = all + BUFFER;
        const init = (buf: number, ptr: number, cap: number) => {
          writeU32(memory, buf + GhosttySelectionBufferLayout.offset.ptr, ptr);
          writeU32(memory, buf + GhosttySelectionBufferLayout.offset.cap, cap);
          writeU32(memory, buf + GhosttySelectionBufferLayout.offset.len, 0);
        };
        init(all, p + HEADER, full);
        init(visible, p + HEADER + full * STRIDE, viewport);
        // get_multi stops at the first short buffer. Size the smaller one first so a retry
        // never copies the entire history just to discover that the viewport needs space.
        new Uint32Array(memory.buffer, p, 5).set([GhosttySearchData.VIEWPORT_MATCHES, GhosttySearchData.MATCHES, visible, all, 0]);
        const result = ex.ghostty_search_get_multi(this.handle, 2, p, p + 8, p + 16);
        const count = (buf: number) => readU32(memory, buf + GhosttySelectionBufferLayout.offset.len);
        const a = count(all), b = count(visible);
        if (result === GhosttyResult.OUT_OF_SPACE && (a > full || b > viewport)) {
          full = Math.max(full, a);
          viewport = Math.max(viewport, b);
          return null;
        }
        check("ghostty_search_get_multi", result);
        if (a > full || b > viewport) throw new RangeError("Ghostty returned more matches than allocated");
        const index = new SearchIndex();
        this.range.with(GhosttyPointCoordinateLayout.size, out => {
          this.collect(index, p + HEADER, a, out);
          this.collect(index, p + HEADER + full * STRIDE, b, out);
        });
        return index.finish();
      });
      if (matches) return matches;
    }
  }

  /** Resolve the screen row once per run of page-local cells. A wrapped match can end
   * on another page. Page identities are valid only during this synchronous read. */
  private collect(index: SearchIndex, ptr: number, count: number, out: number, top = 0, bottom = Infinity): void {
    const ex = this.exports;
    const first = GhosttySelectionLayout.offset.start, last = GhosttySelectionLayout.offset.end;
    const node = GhosttyGridRefLayout.offset.node, y = GhosttyGridRefLayout.offset.y, x = GhosttyGridRefLayout.offset.x;
    let view = new DataView(ex.memory.buffer);
    let page = -1, row = -1, screen = -1;
    for (let i = 0; i < count; i++, ptr += STRIDE) {
      const start = ptr + first, end = ptr + last;
      const p = view.getUint32(start + node, true), r = view.getUint16(start + y, true);
      if (p !== page || r !== row) {
        page = p;
        row = r;
        screen = readCell(ex, this.terminal, start, out)?.y ?? -1;
        if (view.buffer !== ex.memory.buffer) view = new DataView(ex.memory.buffer);
      }
      if (screen < 0 || screen >= bottom) continue;
      const column = view.getUint16(start + x, true);
      if (page === view.getUint32(end + node, true) && row === view.getUint16(end + y, true)) {
        if (screen >= top) index.add(column, screen, view.getUint16(end + x, true), screen);
      } else {
        const stop = readCell(ex, this.terminal, end, out);
        if (stop && stop.y >= top) index.add(column, screen, stop.x, stop.y);
        if (view.buffer !== ex.memory.buffer) view = new DataView(ex.memory.buffer);
      }
    }
  }

  /** Refresh the active screen and the pages at the terminal's current viewport. */
  feed(): void {
    check("ghostty_search_feed", this.exports.ghostty_search_feed(this.handle));
  }

  /** Give history at least one tick. The clock bounds a series of native calls, never an individual call. */
  advance(deadline: number): boolean {
    const ex = this.exports;
    return this.scratch.with(GhosttySearchStatusLayout.size, out => {
      do {
        check("ghostty_search_tick", ex.ghostty_search_tick(this.handle, out));
        const status = readU32(ex.memory, out);
        if (status === GhosttySearchStatus.COMPLETE) {
          this.results = this.readMatches();
          this.current = this.results.state(this.current).match;
          return true;
        }
        if (status === GhosttySearchStatus.FEED_REQUIRED) this.feed();
      } while (performance.now() < deadline);
      return false;
    });
  }

  /** Viewport pages can extend past either edge of the displayed grid. */
  viewportMatches(top: number, rows: number): readonly ScreenRange[] {
    const ex = this.exports;
    const field = GhosttySelectionBufferLayout;
    return this.scratch.with(BUFFER, buffer => {
      const get = () => ex.ghostty_search_get(this.handle, GhosttySearchData.VIEWPORT_MATCHES, buffer);
      const result = get();
      if (result !== GhosttyResult.OUT_OF_SPACE) check("ghostty_search_get(matches)", result);
      const count = readU32(ex.memory, buffer + field.offset.len);
      if (!count) return [];
      return withMemory(ex, count * STRIDE, ptr => {
        writeU32(ex.memory, buffer + field.offset.ptr, ptr);
        writeU32(ex.memory, buffer + field.offset.cap, count);
        check("ghostty_search_get(matches)", get());
        const index = new SearchIndex();
        this.range.with(GhosttyPointCoordinateLayout.size, out => this.collect(index, ptr, count, out, top, top + rows));
        return index.finish().ranges();
      });
    });
  }

  /** Free the search. Its terminal stays. */
  free(): void {
    this.scratch.dispose();
    this.range.dispose();
    this.needle = undefined;
    this.invalidate();
    this.exports.ghostty_search_free(this.handle);
  }

  setNeedle(needle: string): void {
    if (needle === this.needle) return;
    const fold = (text: string) => text.replace(/[A-Z]/g, c => c.toLowerCase());
    if (this.needle === undefined || fold(needle) !== fold(this.needle)) this.current = null;
    this.invalidate();
    // The search copies its input. Continue to run it on every step to pick up terminal changes.
    const set = (ptr: number) => check("ghostty_search_set", this.exports.ghostty_search_set(this.handle, GhosttySearchOption.NEEDLE, ptr));
    if (needle) this.scratch.withString(needle, set);
    else set(0);
    this.needle = needle;
  }
}
