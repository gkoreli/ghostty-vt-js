/**
 * A terminal written out as a sequence that rebuilds it (`HeadlessTerminal.replay`): on any terminal of the same size,
 * of any engine or version, where a snapshot restores only on its own. Ghostty's formatter writes the cells and the
 * state around them (`formatter.h`); this module adds what it does not know: the cursor's shape, the title, and the
 * sequence that the last write left unfinished.
 */
import {
  GHOSTTY_FORMATTER_EXTRAS_ALL,
  GHOSTTY_FORMATTER_EXTRA_PALETTE,
  GHOSTTY_MODE_INSERT,
  GHOSTTY_MODE_WRAPAROUND,
  GhosttyCellContentTag,
  GhosttyCellWide,
  GhosttyCursorStyle,
  GhosttyFormatterFormat,
  GhosttyRowData,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { withMemory } from "../../wasm/conventions.ts";
import { formatTerminal } from "../../wasm/formatter.ts";
import { readBits } from "../../wasm/manifest.ts";
import { offsetOf, readU32, readU64, readU8, sizeOf, writeU16, writeU32 } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { continuationOf } from "../../wasm/snapshot.ts";
import type { Terminal } from "../ghostty.ts";
import { PointTag } from "../types.ts";
import { cellFields } from "./row-cells.ts";

export interface ReplayOptions {
  /** How many rows of history to bring along, at most. Default all of them. */
  readonly scrollback?: number;
  /**
   * How large the replay may be, in UTF-8 bytes. History gives way, oldest first. The screen is never cut: when it
   * alone is larger, the replay is the screen alone. Default no limit.
   */
  readonly maxBytes?: number;
}

/**
 * Every extra but the palette: the formatter writes all 256 entries, the defaults included, over the theme of whoever
 * replays it. The modes and tab stops come before the cells, so the alternate screen is entered before its cells are
 * drawn, and the rest after them (`TerminalFormatter.format`, `src/terminal/formatter.zig`).
 */
const EXTRAS = GHOSTTY_FORMATTER_EXTRAS_ALL & ~GHOSTTY_FORMATTER_EXTRA_PALETTE;

/** DECSCUSR's parameter for a steady cursor of each shape; a blinking one is one less. It has none for a hollow block. */
const DECSCUSR: ReadonlyMap<number, number> = new Map([[GhosttyCursorStyle.BLOCK, 2], [GhosttyCursorStyle.UNDERLINE, 4], [GhosttyCursorStyle.BAR, 6]]);

export function replayOf(exports: GhosttyExports, terminal: Terminal, { scrollback = Infinity, maxBytes = Infinity }: ReplayOptions = {}): string {
  const history = terminal.scrollbackRows();
  const total = history + terminal.rows;
  // The formatter sets every mode before the cells. These two decide how text is written, so they wait until it is.
  const noWrap = terminal.getMode(GHOSTTY_MODE_WRAPAROUND) ? "" : "\x1b[?7l";
  const insert = terminal.getMode(GHOSTTY_MODE_INSERT) ? "\x1b[4h" : "";
  const end = cursorShape(terminal) + title(terminal) + noWrap + insert + unfinished(exports, terminal);
  let kept = Math.min(history, Math.max(0, Math.floor(scrollback)));
  const joints = jointsOf(exports, terminal, history - kept, total);

  const replay = (above: number): string => {
    const first = history - above;
    const state = formatTerminal(exports, terminal.handle, {
      // Not trimmed, so the blank rows at the end are there and a history above them scrolls as far as it did.
      format: GhosttyFormatterFormat.VT, unwrap: false, trim: false, extras: EXTRAS,
      range: above < history ? { start: { x: 0, y: first }, end: { x: terminal.cols - 1, y: total - 1 }, rectangle: false } : undefined,
    });
    return "\x1bc" + joinRows(state.replace(noWrap, "").replace(insert, ""), terminal.cols, (row) => joints.get(first + row)) + end;
  };
  const fits = (text: string) => maxBytes === Infinity || new TextEncoder().encode(text).length <= maxBytes;

  let text = replay(kept);
  if (kept > 0 && !fits(text)) {
    let tooMany = kept;
    kept = 0;
    text = replay(0);
    while (tooMany - kept > 1) {
      const middle = (kept + tooMany) >>> 1;
      const attempt = replay(middle);
      if (fits(attempt)) [kept, text] = [middle, attempt];
      else tooMany = middle;
    }
  }
  return text;
}

/** How a row runs into the next: its text fills it, or its last column is empty for a wide character that follows. */
type Joint = "full" | "wide";

/**
 * Break the line without a line feed after each row that runs into the next, so the receiver can join them again when
 * it is resized. The formatter puts exactly one line feed between two rows, with no style or link open.
 *
 * It can also join them itself (`unwrap`), but then goes wrong where a program changed one half of a broken line, as a
 * shell does while a long command is edited: it steps over blanks at the start of a row without the wrap that would get
 * it there (`PageFormatter`, `src/terminal/formatter.zig`).
 */
function joinRows(state: string, columns: number, jointAfter: (row: number) => Joint | undefined): string {
  const rows = state.split("\r\n");
  let text = rows[0]!;
  for (let y = 1; y < rows.length; y++) {
    const row = rows[y]!;
    const joint = jointAfter(y - 1);
    if (!joint) text += "\r\n";
    // The wide character is written at the last column, where it does not fit, whatever blanks come before it.
    if (joint === "wide") text += `\x1b[${columns}G`;
    // Plain text wraps by itself, which is nearly every row. A row that starts otherwise needs a character to wrap and
    // make way. A wide one, so that it does not fit either, and in no style, since a new row at the bottom takes the
    // background. Erasing it would fill the last column again, so there the wide character takes its place.
    if (joint && !/^[^\x1b]/.test(row)) text += joint === "wide" ? "\u3000\r" : "\u3000\r\x1b[2X";
    text += row;
  }
  return text;
}

/**
 * How each row from `first` to `last`, counted from the top of the history, runs into the next. A row can be marked as
 * wrapped when it no longer does, after either was erased or scrolled away: then it is left out.
 */
function jointsOf(exports: GhosttyExports, terminal: Terminal, first: number, last: number): ReadonlyMap<number, Joint> {
  const joints = new Map<number, Joint>();
  const fields = cellFields(exports);
  const { memory } = exports;
  const coordinate = offsetOf("GhosttyPoint", "value");
  const ref = sizeOf("GhosttyPoint");
  const value = ref + sizeOf("GhosttyGridRef");
  withMemory(exports, value + 8, (point) => {
    writeU32(memory, point + offsetOf("GhosttyPoint", "tag"), PointTag.SCREEN);
    const seek = (x: number, y: number): void => {
      writeU16(memory, point + coordinate + offsetOf("GhosttyPointCoordinate", "x"), x);
      writeU32(memory, point + coordinate + offsetOf("GhosttyPointCoordinate", "y"), y);
      check("ghostty_terminal_grid_ref", exports.ghostty_terminal_grid_ref(terminal.handle, point, point + ref));
    };
    const cell = (x: number, y: number) => {
      seek(x, y);
      check("ghostty_grid_ref_cell", exports.ghostty_grid_ref_cell(point + ref, point + value));
      const [low, high] = [readU32(memory, point + value), readU32(memory, point + value + 4)];
      const tag = readBits(low, high, fields.contentTag);
      const isText = tag === GhosttyCellContentTag.CODEPOINT || tag === GhosttyCellContentTag.CODEPOINT_GRAPHEME;
      return { wide: readBits(low, high, fields.wide), hasText: isText && readBits(low, high, fields.codepoint) !== 0 };
    };
    for (let y = first; y < last - 1; y++) {
      seek(0, y);
      check("ghostty_grid_ref_row", exports.ghostty_grid_ref_row(point + ref, point + value));
      check("ghostty_row_get(WRAP)", exports.ghostty_row_get(readU64(memory, point + value), GhosttyRowData.WRAP, point + value));
      if (readU8(memory, point + value) === 0) continue;
      const end = cell(terminal.cols - 1, y);
      if (end.wide === GhosttyCellWide.SPACER_TAIL || end.hasText) joints.set(y, "full");
      else if (end.wide === GhosttyCellWide.SPACER_HEAD && cell(0, y + 1).wide === GhosttyCellWide.WIDE) joints.set(y, "wide");
    }
  });
  return joints;
}

/**
 * The start of a sequence whose end is still to come, so that the end is not taken for text. One too long to be kept can
 * only be a string, such as an image's data. Its end is the same for any string, so an operating system command that
 * means nothing takes the rest of it in. Half a character cannot be written as text, so it is left out.
 */
function unfinished(exports: GhosttyExports, terminal: Terminal): string {
  const bytes = continuationOf(exports, terminal.handle);
  return bytes === null ? "\x1b]x" : new TextDecoder().decode(bytes, { stream: true });
}

/** Nothing for the steady block a reset leaves, so a receiver with a default of its own keeps it. */
function cursorShape(terminal: Terminal): string {
  terminal.updateRenderState();
  const { visualStyle, blinking } = terminal.renderState.cursor;
  const steady = DECSCUSR.get(visualStyle);
  if (steady === undefined || (steady === 2 && !blinking)) return "";
  return `\x1b[${blinking ? steady - 1 : steady} q`;
}

/** The title as OSC 2, which a control character would end early. */
function title(terminal: Terminal): string {
  const text = terminal.getTitle().replace(/[\x00-\x1f\x7f-\x9f]/g, "");
  return text && `\x1b]2;${text}\x1b\\`;
}
