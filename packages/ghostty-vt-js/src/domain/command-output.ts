import type { ScreenCell, ScreenRange } from "./screen-range.ts";

/**
 * Rendered evidence at command end. The text variant omits reason, so callers that read
 * output.reason before capture existed can still check it directly. Narrow by kind for text.
 */
export type CommandOutput =
  | { readonly kind: "text"; readonly text: string; readonly complete: boolean; readonly reason?: never }
  | { readonly kind: "unavailable"; readonly reason: "not-captured" | "redrawn" | "interrupted" | "capture-failed" };

/**
 * The formatter can emit a long history in chunks. Hold trailing line feeds as a
 * count until more text proves they are internal. Compact at twice the limit so
 * a long capture copies at most a linear amount of text. No chunk is a PTY record.
 */
export class CommandOutputTail {
  private readonly limit: number;
  private kept = "";
  private newlines = 0;
  private clipped = false;

  /** The command index has validated this positive UTF-16 length. */
  constructor(limit: number) {
    this.limit = limit;
  }

  /**
   * Try the last rows first. A plain, unwrapped selection carries only pending
   * blanks and line breaks forward across rows. Moving the start back can
   * prepend text but cannot change a suffix that already exceeds the budget.
   * For sparse output, expand geometrically up to the entire attributed range.
   */
  static read(
    plan: OutputRange,
    read: (range: ScreenRange, append: (text: string) => void) => boolean,
  ): CommandOutputTail | undefined {
    const { range, limit, tailRow, columns } = plan;
    // Aim for twice the budget in cells. Always include the cursor row and
    // anything below it, since a program can move back over its own output.
    let rows = Math.max(2, Math.ceil((2 * limit) / columns));
    for (;;) {
      const sample = tailRow - range.start.y >= rows * 2 ? { ...range, start: { x: 0, y: tailRow - rows } } : range;
      const tail = new CommandOutputTail(limit);
      if (!read(sample, (chunk) => tail.append(chunk))) return;
      if (sample === range || tail.clipped || tail.kept.length > limit) return tail;
      rows *= 4;
    }
  }

  append(chunk: string): void {
    let end = chunk.length;
    while (end > 0 && chunk.charCodeAt(end - 1) === 10) end--;
    if (end) {
      if (this.newlines > this.limit) this.clipped = true;
      this.kept += "\n".repeat(Math.min(this.newlines, this.limit)) + chunk.slice(0, end);
      this.newlines = 0;
      if (this.kept.length > 2 * this.limit) this.compact();
    }
    this.newlines += chunk.length - end;
  }

  get empty(): boolean {
    return !this.kept && !this.clipped;
  }

  finish(complete: boolean): CommandOutput {
    if (this.kept.length > this.limit) this.compact();
    return Object.freeze({ kind: "text", text: this.kept, complete: complete && !this.clipped });
  }

  private compact(): void {
    let start = this.kept.length - this.limit;
    if ((this.kept.charCodeAt(start) & 0xfc00) === 0xdc00) start++;
    // A substring can retain the entire backing store. Copy only the wanted tail.
    const bytes = new TextEncoder().encode(this.kept.slice(start));
    this.kept = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    this.clipped = true;
  }
}

/** The only region that can be attributed to this command without a previous owner's text.
 * Always in screen coordinates, even if the reader is in history. */
export function outputArea(start: ScreenCell, columns: number, bottom: number): ScreenRange {
  return { start: { x: start.x, y: start.y }, end: { x: columns - 1, y: bottom }, rectangle: false };
}

interface OutputRange {
  readonly kind: "range";
  readonly range: ScreenRange;
  readonly complete: boolean;
  readonly limit: number;
  readonly columns: number;
  /** A shorter read must still include this row and all subsequent rows. */
  readonly tailRow: number;
}

type OutputPlan = { kind: "redrawn" } | OutputRange;

/** Resolve two shell boundaries in screen coordinates, independent of the viewport and the renderer. */
export function planOutput(
  pin: ScreenCell | null,
  initialRow: number,
  cursor: ScreenCell & { wrap: boolean },
  columns: number,
  rows: number,
  limit: number,
  selected: ScreenRange | null,
  bottom: number,
): OutputPlan {
  const start = pin ?? { x: 0, y: 0 };
  if (cursor.y < start.y || (cursor.y === start.y && cursor.x < start.x)) return { kind: "redrawn" };

  // With no history a scrolled-out pin can clamp to row zero. Err on the side of incomplete.
  const complete = !!pin && !(pin.y === 0 && (initialRow > 0 || cursor.y === rows - 1));
  // The cursor is an insertion point. A CR or a cursor move can leave rendered output beyond it.
  // Trust a semantic extent only when it belongs to the tracked start, never the preceding command.
  if (selected && (selected.start.y < start.y || (selected.start.y === start.y && selected.start.x < start.x)))
    return { kind: "redrawn" };
  // A semantic selection may skip leading blank lines. Include them from the actual boundary.
  // With C/D alone, read through the initially empty live area. Never infer an end from CR,
  // cursor-up or positioning. Bound history independently of the number of blank live rows.
  const end = selected?.end ?? { x: columns - 1, y: bottom };
  const first = Math.max(start.y, (selected ? end.y : cursor.y) - limit);
  const range = { start: first === start.y ? start : { x: 0, y: first }, end, rectangle: false };
  return {
    kind: "range",
    range,
    complete: complete && first === start.y,
    limit,
    columns,
    tailRow: Math.min(cursor.y, end.y),
  };
}
