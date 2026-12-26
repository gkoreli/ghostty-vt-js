import { rangeColumns, sameRange, type ScreenRange } from '../domain/screen-range.ts';
import type { NativeTerminal } from '../engine/instance.ts';
import { TerminalSearch } from '../wasm/search.ts';
import type { SearchDirection, SearchState } from '../domain/search.ts';
import type { SearchResults } from './interfaces.ts';

/** Only the visible grid. Equal rows retain their identity so both renderers can skip them. */
export type SearchRows = readonly (Uint8Array | undefined)[];

function highlights(previous: SearchRows, matches: readonly ScreenRange[], current: ScreenRange | null,
  top: number, rows: number, cols: number): SearchRows {
  const next: (Uint8Array | undefined)[] = [];
  function mark(range: ScreenRange, value: number): void {
    const end = Math.min(range.end.y, top + rows - 1);
    for (let y = Math.max(top, range.start.y); y <= end; y++) {
      const [left, right] = rangeColumns(range, y, cols)!;
      (next[y - top] ??= new Uint8Array(cols)).fill(value, left, right + 1);
    }
  }
  for (const match of matches) mark(match, 1);
  if (current) mark(current, 2);
  let changed = previous.length !== next.length;
  for (let y = 0; y < next.length; y++) {
    const a = previous[y], b = next[y];
    if (a === b) continue;
    if (a && b && a.length === b.length && a.every((v, x) => v === b[x])) next[y] = a;
    else changed = true;
  }
  return changed ? next : previous;
}

/** A live find bar. Ghostty finds the text. The shared index orders it. The browser owns the viewport and clock. */
export class BrowserSearch {
  private readonly search: TerminalSearch;
  private dirty = true;
  private top = -1;
  private current: ScreenRange | null = null;
  private last?: SearchResults;
  private complete = false;
  rows: SearchRows = [];

  constructor(search: TerminalSearch) { this.search = search; }

  start(needle: string): void {
    this.search.setNeedle(needle);
    this.last = undefined;
    this.invalidate();
  }

  invalidate(): void {
    this.search.invalidate();
    this.dirty = true;
    this.complete = false;
  }

  /** Passing a needle retains the synchronous, select-and-copy API. */
  move(direction: SearchDirection, needle?: string): SearchState {
    if (needle !== undefined) {
      const state = this.search.find(needle, direction);
      this.complete = true;
      this.dirty = true;
      return state;
    }
    if (this.dirty) this.search.feed();
    this.dirty = true;
    return this.search.select(direction);
  }

  /** Progress changes independently of the current match and of the rows being drawn. */
  report({ index, total }: SearchState, force = false): SearchResults | undefined {
    if (!force && this.last?.index === index && this.last.total === total && this.last.complete === this.complete) return;
    return this.last = { index, total, complete: this.complete };
  }

  get pending(): boolean { return !this.complete; }

  /** Advance once per display frame. Copy the ranges while Ghostty sees the same rows as the browser.
   * Restore the bottom before another reader, renderer or callback can observe the borrowed viewport. */
  frame(vt: NativeTerminal, top: number): SearchResults | undefined {
    const refresh = this.dirty || this.top !== top;
    if (!refresh && this.complete) return;
    const deadline = performance.now() + 3;
    const scroll = top < vt.getScrollbackLength();
    // Resolve the complete set at the live edge, even while the browser displays history.
    if (refresh || scroll) this.search.feed();
    if (!this.complete) this.complete = this.search.advance(deadline);
    const state = this.complete ? this.search.state() : this.search.progress();
    if (scroll) vt.scrollViewportRow(top);
    try {
      if (scroll) this.search.feed();
      if (refresh || !sameRange(this.current, state.match)) {
        this.rows = highlights(this.rows, this.search.viewportMatches(top, vt.rows), state.match, top, vt.rows, vt.cols);
      }
      this.current = state.match;
      this.top = top;
      this.dirty = false;
      return this.report(state);
    } finally {
      if (scroll) vt.scrollViewportBottom();
    }
  }

  free(): void { this.search.free(); }
}
