import type { ScreenCell, ScreenRange } from "./screen-range.ts";

export type SearchDirection = "older" | "newer";

export interface SearchState {
  readonly total: number;
  readonly index: number | null;
  readonly match: ScreenRange | null;
}

// A screen coordinate fits exactly in 48 bits (row u32, column u16).
const ROW = 65536;
const key = ({ x, y }: ScreenCell) => y * ROW + x;
const cell = (value: number) => Object.freeze({ x: value % ROW, y: Math.floor(value / ROW) });

/** Consecutive single-cell hits share a run. A wider or wrapped match occupies a run alone. */
interface Run {
  low: number;
  high: number;
  width: number;
  offset: number;
}

/** One result set in reverse reading order. A common literal can have hundreds of thousands
 * of hits. Keep one run per contiguous group and materialize only the ranges a caller reads. */
export class SearchIndex {
  private readonly runs: Run[] = [];
  private count = 0;

  add(x: number, y: number, endX: number, endY: number): void {
    const start = y * ROW + x;
    const width = endY * ROW + endX - start;
    const last = this.runs[this.runs.length - 1];
    if (!width && last && !last.width) {
      if (start === last.high + 1) { last.high = start; return; }
      if (start === last.low - 1) { last.low = start; return; }
    }
    this.runs.push({ low: start, high: start, width, offset: 0 });
  }

  /** Full and viewport buffers overlap. Their runs can start and end at different columns. */
  finish(): this {
    this.runs.sort((a, b) => b.high - a.high || b.width - a.width);
    let kept = 0;
    for (const run of this.runs) {
      const prev = this.runs[kept - 1];
      if (prev && !prev.width && !run.width && run.high >= prev.low - 1) {
        prev.low = Math.min(prev.low, run.low);
      } else if (!prev || prev.high !== run.high || prev.width !== run.width) {
        this.runs[kept++] = run;
      }
    }
    this.runs.length = kept;
    this.count = 0;
    for (const run of this.runs) {
      run.offset = this.count;
      this.count += run.high - run.low + 1;
    }
    return this;
  }

  private range(run: Run, start: number): ScreenRange {
    return Object.freeze({ start: cell(start), end: cell(start + run.width), rectangle: false });
  }

  ranges(): readonly ScreenRange[] {
    const ranges: ScreenRange[] = [];
    for (const run of this.runs) {
      for (let point = run.high; point >= run.low; point--) ranges.push(this.range(run, point));
    }
    return Object.freeze(ranges);
  }

  /** Last run satisfying a monotonic predicate, in reverse screen order. */
  private find(before: (run: Run) => boolean): Run | undefined {
    let low = 0, high = this.runs.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (before(this.runs[mid])) low = mid + 1;
      else high = mid;
    }
    return this.runs[low - 1];
  }

  /** Relocate a previous selection by value after a refresh. */
  state(current: ScreenRange | null, direction?: SearchDirection): SearchState {
    const total = this.count;
    let index = -1;
    if (current) {
      const start = key(current.start), width = key(current.end) - start;
      const run = this.find(r => r.high > start || (r.high === start && r.width >= width));
      if (run && run.low <= start && run.width === width) index = run.offset + run.high - start;
    }
    if (total && direction) {
      index = direction === "older" ? (index + 1) % total : (Math.max(index, 0) + total - 1) % total;
    }
    const run = this.find(r => r.offset <= index);
    return run ? { total, index, match: this.range(run, run.high - (index - run.offset)) }
      : { total, index: null, match: null };
  }
}
