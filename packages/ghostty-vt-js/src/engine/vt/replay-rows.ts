import { GHOSTTY_MODE_GRAPHEME_CLUSTER, GhosttyCellWide, GhosttyFormatterFormat } from "../../wasm/abi.ts";
import { formatTerminal } from "../../wasm/formatter.ts";
import type { NativeTerminal } from "../instance.ts";
import { PointTag, StyleColorTag, type Style, type StyleColor } from "../types.ts";
import { type GridReader, withGrid } from "./grid.ts";

const CRLF = "\r\n";
const RESET = "\x1b[0m";
const CLOSE = "\x1b]8;;\x1b\\";
// A wide space triggers a wrap even if the previous graphic was an incomplete emoji.
// Returning to column one lets an erase or the next wide character replace it.
const WRAP = "\u3000\r";
const ERASE = "\x1b[2X";

/**
 * Ghostty emits CRLF between physical rows. Its unwrap option can step over
 * erased blanks before the receiver has wrapped (PageFormatter, formatter.zig).
 * Repair only complete selections. Copy the spans between repairs unchanged.
 */
export function replayRows(
  formatted: string,
  terminal: NativeTerminal,
  first: number,
  total: number,
  wraparound: boolean,
): string {
  const { cols, rows } = terminal;
  const live = total - rows;
  return withGrid(terminal._ghostty.exports, terminal.handle, (grid) => {
    const boundary = first < live && cols > 1 ? erasedBoundary(grid, live, rows, cols) : "";
    const state = finishGrapheme(terminal, grid, formatted, first);
    const linkAt = formatterLinks(state);
    let text = "",
      from = 0,
      br = -2,
      row = first,
      screenStart = first;
    for (let y = first; y < total - 1; y++) {
      const margin = grid.margin(cols - 1, y);
      const boundaryHere = boundary && y + 1 === live;
      if (!margin && !boundaryHere) continue;

      const end = margin?.end;
      const wrap = margin?.wraps;
      const spacer = end?.wide === GhosttyCellWide.SPACER_HEAD;
      const full = end?.wide === GhosttyCellWide.SPACER_TAIL || end?.hasText;
      const decorated = end?.styled || end?.linked;
      // An inserted line can break a wrap but leave the styled blank behind.
      const detached = !wrap && !full && !spacer && decorated && rows > 1;
      if (!wrap && !detached && !boundaryHere) continue;
      if (!full && cols === 1) continue;

      let start = 0;
      while (row <= y) {
        start = br + CRLF.length;
        br = state.indexOf(CRLF, start);
        if (br < 0) return text + state.slice(from);
        row++;
      }
      if (end?.background && wrap) {
        // Ghostty used ECH and advanced over a background-only cell. Wrap
        // before it resets the pen. Clear any fill on the new row afterwards.
        const reset = br - RESET.length;
        if (reset < from || !state.startsWith(RESET, reset)) continue;
        text += state.slice(from, reset) + WRAP + ERASE + RESET + "\x1b[K";
        from = br + CRLF.length;
      } else {
        text += state.slice(from, br);
        from = br + CRLF.length;
        if (boundaryHere && (full || (!wrap && !decorated))) {
          text += wrap ? " " : CRLF;
        } else if (full) {
          // Movement or a second break would cancel a pending wrap.
          if (
            from === state.length ||
            state.charCodeAt(from) === 0x1b ||
            state.startsWith(CRLF, from) ||
            (end?.wide === GhosttyCellWide.SPACER_TAIL && state.slice(start, br).includes("\u200d"))
          )
            text += WRAP + ERASE;
        } else {
          text += "\x1b[" + cols + "G";
          const wide = spacer && !boundaryHere && grid.cell(0, y + 1).wide === GhosttyCellWide.WIDE;
          // A glyph on a cleared screen cannot supply the history row's
          // spacer. Otherwise it can supply its own pen unless it scrolls
          // in that pen or combines with the last grapheme on the row.
          if (wide && decorated && y - screenStart < rows - 1 && !state.slice(start, br).includes("\u200d")) continue;
          const prior = linkAt(br);
          if (decorated || prior) {
            text += styledMargin(terminal, y, spacer, prior);
            // IL severs both halves of the wrap on the still-empty next row.
            if (detached) text += "\x1b[L";
          } else if (!spacer) text += WRAP + ERASE;
          else if (!wide) text += WRAP + "\x1b[K";
          else if (state.charCodeAt(from) === 0x1b || state.slice(start, br).includes("\u200d")) text += WRAP;
        }
      }
      // Both a full row and a repaired spacer have now crossed the margin.
      // Move history out of reach before clearing the live continuation.
      if (boundaryHere) {
        text += boundary;
        screenStart = live;
      }
    }
    const result = from ? text + state.slice(from) : state;
    return wraparound ? result : result + emptyCursorCell(terminal, grid, total - 1);
  });
}

/** With autowrap off, a combining character at the right edge attaches
 * to the last cell if it holds text, otherwise to the glyph to its left.
 * A printed space is therefore wrong even when the background looks right.
 * At the bottom we cannot manufacture a wrap without scrolling. ECH can
 * reproduce a background alone. Leave every other attribute untouched. */
function emptyCursorCell(t: NativeTerminal, grid: GridReader, last: number): string {
  const x = t.cols - 1;
  const margin = grid.margin(x, last);
  if (
    !margin ||
    margin.wraps ||
    !margin.end.styled ||
    margin.end.hasText ||
    margin.end.linked ||
    margin.end.wide !== GhosttyCellWide.NARROW
  )
    return "";
  const cursor = t.outputCursor();
  if (cursor.x !== x || cursor.y !== last || cursor.wrap) return "";
  const ref = t.gridRef({ tag: PointTag.SCREEN, x, y: last });
  if (!ref) return "";
  try {
    const pen = ref.style();
    if (!pen) return "";
    const background = color(48, pen.bgColor);
    return background && rendition(pen) === background ? "\x1b7" + RESET + background + "\x1b[X\x1b8" : "";
  } finally {
    ref.dispose();
  }
}

/** At an attach inside an emoji, the next cell may still contain an older
 * emoji. Printing them together would join them. Append the unfinished joiner
 * after the formatter restores the cursor, just before the next write. */
function finishGrapheme(t: NativeTerminal, grid: GridReader, state: string, first: number): string {
  const joiner = "\u200d";
  if (!state.includes(joiner) || !t.getMode(GHOSTTY_MODE_GRAPHEME_CLUSTER)) return state;
  const { x, y, wrap } = t.outputCursor();
  if (!x || wrap || !grid.cell(x, y).hasText) return state;
  const prefix = formatTerminal(t._ghostty.exports, t.handle, {
    format: GhosttyFormatterFormat.PLAIN,
    trim: false,
    unwrap: false,
    range: { start: { x: 0, y }, end: { x: x - 1, y }, rectangle: false },
  });
  if (!prefix.endsWith(joiner)) return state;
  // The same sequence can occur earlier on the row, including inside a URL.
  // Count only joiners in the native text leading up to the cursor.
  let remaining = prefix.split(joiner).length - 1;
  let start = 0;
  for (let row = first; row < y; row++) {
    const br = state.indexOf(CRLF, start);
    if (br < 0) return state;
    start = br + CRLF.length;
  }
  const br = state.indexOf(CRLF, start);
  const line = state.slice(start, br < 0 ? undefined : br);
  // Scan the formatter's OSC strings and joiners together in one pass.
  // eslint-disable-next-line no-control-regex -- Ghostty terminates formatted OSC strings with ST.
  for (const match of line.matchAll(/\x1b\][^\x1b]*\x1b\\|\u200d/g)) {
    if (match[0] !== joiner || --remaining !== 0) continue;
    const at = start + match.index;
    return state.slice(0, at) + state.slice(at + 1) + joiner;
  }
  return state;
}

/** ED can leave the last history row wrapped without a live continuation,
 * or a live row continuing a line erased above it. Both flags affect reflow.
 * Advance the selected history out of reach before clearing the live area.
 * ED above the cursor preserves the continuation of its own row. */
function erasedBoundary(grid: GridReader, live: number, rows: number, columns: number): string {
  const wrapped = grid.wraps(live - 1);
  if (wrapped && grid.continues(live)) return "";
  let continuation = 0;
  for (let y = live + 1; y < live + rows; y++) {
    if (grid.continues(y) && !grid.wraps(y - 1)) {
      continuation = y - live;
      break;
    }
  }
  if (!wrapped && !continuation) return "";
  const advance = CRLF.repeat(rows - 1) + "\x1b[2J\x1b[H";
  return continuation ? advance + "\x1b[" + continuation + ";" + columns + "H  \r\x1b[1J\x1b[H" : advance;
}

/** The formatter closes SGR before a hard break but can keep an OSC 8 link
 * open. Inspect each span of its output at most once, only for blank margins. */
function formatterLinks(state: string) {
  let link = "",
    checked = 0;
  return (end: number) => {
    const part = state.slice(checked, end);
    checked = end;
    const start = part.lastIndexOf("\x1b]8;");
    if (start >= 0) {
      link = part.slice(start, part.indexOf("\x1b\\", start) + 2);
      if (link === CLOSE) link = "";
    }
    return link;
  };
}

/** An erased wide glyph can leave a spacer with a style or link of its own.
 * EL keeps that spacer. Overwriting the glyph before EL converts its spacer
 * to a regular empty column with the original attributes. */
function styledMargin(t: NativeTerminal, y: number, spacer: boolean, prior: string): string {
  const ref = t.gridRef({ tag: PointTag.SCREEN, x: t.cols - 1, y });
  if (!ref) throw new Error("Replay margin is unavailable");
  try {
    const pen = ref.style();
    if (!pen) throw new Error("Replay margin style is unavailable");
    const link = ref.hyperlinkUri();
    const target = link ? "\x1b]8;;" + link + "\x1b\\" : "";
    // Keep one complete link transition even when both sides agree. Otherwise
    // adding a row that opens this link can make a longer history cost less.
    const open = prior === target ? "" : target || CLOSE;
    const restore = prior === target ? prior && CLOSE + prior : prior || CLOSE;
    return rendition(pen) + open + WRAP + restore + RESET + (spacer ? "" : " \r") + "\x1b[K";
  } finally {
    ref.dispose();
  }
}

/** Only the omitted margin needs a pen. The native formatter still owns all text. */
function rendition(pen: Style): string {
  const attrs = [
    pen.bold && 1,
    pen.faint && 2,
    pen.italic && 3,
    pen.underline && "4:" + pen.underline,
    pen.blink && 5,
    pen.inverse && 7,
    pen.invisible && 8,
    pen.strikethrough && 9,
    pen.overline && 53,
  ].filter(Boolean);
  return (
    (attrs.length ? "\x1b[" + attrs.join(";") + "m" : "") +
    color(38, pen.fgColor) +
    color(48, pen.bgColor) +
    color(58, pen.underlineColor)
  );
}

function color(code: number, c: StyleColor): string {
  if (c.tag === StyleColorTag.PALETTE) return "\x1b[" + code + ";5;" + c.palette + "m";
  if (c.tag === StyleColorTag.RGB) return "\x1b[" + code + ";2;" + c.rgb.r + ";" + c.rgb.g + ";" + c.rgb.b + "m";
  return "";
}
