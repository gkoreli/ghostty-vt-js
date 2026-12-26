import type { ScreenCell, ScreenRange } from './screen-range.ts';

/**
 * Rendered evidence at command end. The text variant omits reason, so callers that read
 * output.reason before capture existed can still check it directly. Narrow by kind for text.
 */
export type CommandOutput =
  | { readonly kind: 'text'; readonly text: string; readonly complete: boolean; readonly reason?: never }
  | { readonly kind: 'unavailable'; readonly reason: 'not-captured' | 'redrawn' | 'interrupted' | 'capture-failed' };

/** Keep the tail, without leaving half a surrogate pair or exceeding the requested limit. */
export function outputTail(text: string, limit: number, complete: boolean): CommandOutput {
  if (text.length > limit) {
    let offset = text.length - limit;
    if (text.charCodeAt(offset) >= 0xdc00 && text.charCodeAt(offset) <= 0xdfff) offset++;
    // A sliced JS string can keep the entire formatter result alive. Retain only the chosen tail.
    const tail = text.slice(offset);
    text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(new TextEncoder().encode(tail));
    complete = false;
  }
  return Object.freeze({ kind: 'text', text, complete });
}

/** The only region that can be attributed to this command without a previous owner's text.
 * Always in screen coordinates, even if the reader is in history. */
export function outputArea(start: ScreenCell, columns: number, bottom: number): ScreenRange {
  return { start: { x: start.x, y: start.y }, end: { x: columns - 1, y: bottom }, rectangle: false };
}

type OutputPlan =
  | { kind: 'redrawn' }
  | { kind: 'range'; range: ScreenRange; complete: boolean };

/** Resolve two shell boundaries in screen coordinates, independent of the viewport and the renderer. */
export function planOutput(
  pin: ScreenCell | null, initialRow: number, cursor: ScreenCell & { wrap: boolean },
  columns: number, rows: number, limit: number, selected: ScreenRange | null, bottom: number,
): OutputPlan {
  const start = pin ?? { x: 0, y: 0 };
  if (cursor.y < start.y || (cursor.y === start.y && cursor.x < start.x)) return { kind: 'redrawn' };

  // With no history a scrolled-out pin can clamp to row zero. Err on the side of incomplete.
  const complete = !!pin && !(pin.y === 0 && (initialRow > 0 || cursor.y === rows - 1));
  // The cursor is an insertion point. A CR or a cursor move can leave rendered output beyond it.
  // Trust a semantic extent only when it belongs to the tracked start, never the preceding command.
  if (selected && (selected.start.y < start.y ||
      (selected.start.y === start.y && selected.start.x < start.x))) return { kind: 'redrawn' };
  // A semantic selection may skip leading blank lines. Include them from the actual boundary.
  // With C/D alone, read through the initially empty live area. Never infer an end from CR,
  // cursor-up or positioning. Bound history independently of the number of blank live rows.
  const end = selected?.end ?? { x: columns - 1, y: bottom };
  const first = Math.max(start.y, (selected ? end.y : cursor.y) - limit);
  const range = { start: first === start.y ? start : { x: 0, y: first }, end, rectangle: false };
  return { kind: 'range', range, complete: complete && first === start.y };
}
