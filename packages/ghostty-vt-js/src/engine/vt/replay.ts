/**
 * A terminal written out as a sequence that rebuilds it (`HeadlessTerminal.replay`): on any terminal of the same size,
 * of any engine or version, where a snapshot restores only on its own. Ghostty's formatter writes the cells and the
 * state around them (`formatter.h`). replay-rows.ts preserves cell boundaries. This reader adds the cursor's shape,
 * the title and the sequence that the last write left unfinished.
 */
import {
  GHOSTTY_FORMATTER_EXTRAS_ALL,
  GHOSTTY_FORMATTER_EXTRA_PALETTE,
  GHOSTTY_MODE_INSERT,
  GHOSTTY_MODE_WRAPAROUND,
  GhosttyCursorStyle,
  GhosttyTerminalModeConfigLayout as Mode,
  GhosttyStringLayout,
  GhosttyFormatterFormat,
} from "../../wasm/abi.ts";
import * as Field from "../../wasm/abi/GhosttyTerminalData.ts";
import { readString } from "../../wasm/memory.ts";
import { withMemory } from "../../wasm/conventions.ts";
import { check } from "../../wasm/result.ts";
import { fitReplay, type ReplayOptions } from "../../domain/replay.ts";
import { historyDepth } from "../../domain/scrollback.ts";
import { joinBytes } from "../../domain/bytes.ts";
import { TerminalFormatter } from "../../wasm/formatter.ts";
import { continuationOf } from "../../wasm/snapshot.ts";
import type { NativeTerminal } from "../instance.ts";
import { replayRows } from "./replay-rows.ts";

/**
 * Every extra but the palette: the formatter writes all 256 entries, the defaults included, over the theme of whoever
 * replays it. The modes and tab stops come before the cells, so the alternate screen is entered before its cells are
 * drawn, and the rest after them (`TerminalFormatter.format`, `src/terminal/formatter.zig`).
 */
const EXTRAS = GHOSTTY_FORMATTER_EXTRAS_ALL & ~GHOSTTY_FORMATTER_EXTRA_PALETTE;

/** DECSCUSR's parameter for a steady cursor of each shape; a blinking one is one less. It has none for a hollow block. */
const DECSCUSR: ReadonlyMap<number, number> = new Map([[GhosttyCursorStyle.BLOCK, 2], [GhosttyCursorStyle.UNDERLINE, 4], [GhosttyCursorStyle.BAR, 6]]);

// An over-limit string (for example an image) must consume its remaining
// payload without printing it. An unknown OSC accepts either string terminator.
const DISCARD_STRING = "\x1b]x";

const encoder = new TextEncoder();

const TITLE = 0;
const HISTORY = TITLE + GhosttyStringLayout.size;
const WRAP = HISTORY + 4;
const INSERT = WRAP + Mode.size;
const GROUND = INSERT + Mode.size;
const KEYS = GROUND + 4;
const FIELDS = [
  [Field.TITLE, TITLE], [Field.SCROLLBACK_ROWS, HISTORY], [Field.MODE, WRAP],
  [Field.MODE, INSERT], [Field.VT_GROUND, GROUND],
] as const;
const VALUES = KEYS + 4 * FIELDS.length;
const SIZE = VALUES + 4 * FIELDS.length;

/** Ask once for the state that governs all history attempts. The native
 * VT_GROUND flag covers incomplete UTF-8 as well as control strings. */
function metadata(terminal: NativeTerminal) {
  const ex = terminal._ghostty.exports;
  return withMemory(ex, SIZE, base => {
    const slots = new DataView(ex.memory.buffer, base, SIZE);
    slots.setUint16(WRAP + Mode.offset.mode, GHOSTTY_MODE_WRAPAROUND, true);
    slots.setUint16(INSERT + Mode.offset.mode, GHOSTTY_MODE_INSERT, true);
    FIELDS.forEach(([key, offset], i) => {
      slots.setUint32(KEYS + i * 4, key, true);
      slots.setUint32(VALUES + i * 4, base + offset, true);
    });
    check("ghostty_terminal_get_multi", ex.ghostty_terminal_get_multi(
      terminal.handle, FIELDS.length, base + KEYS, base + VALUES, 0,
    ));
    const view = new DataView(ex.memory.buffer, base, SIZE);
    return {
      history: view.getUint32(HISTORY, true),
      ground: !!view.getUint8(GROUND),
      wrap: !!view.getUint8(WRAP + Mode.offset.value),
      insert: !!view.getUint8(INSERT + Mode.offset.value),
      title: readString(ex.memory, base + TITLE),
    };
  });
}

/** The formatter belongs to one engine terminal. A selection belongs to one read. */
export class ReplayReader {
  private readonly terminal: NativeTerminal;
  private formatter?: TerminalFormatter;

  constructor(terminal: NativeTerminal) {
    this.terminal = terminal;
  }

  read(binary: boolean, { scrollback = Infinity, maxBytes = Infinity }: ReplayOptions = {}, previous?: Replay): Replay {
    if (previous?.matches(binary, scrollback, maxBytes)) return previous;
    const t = this.terminal;
    const info = metadata(t);
    const prefix = info.ground ? undefined : continuationOf(t._ghostty.exports, t.handle);
    const tail = binary && prefix?.length ? prefix : undefined;
    const suffix = prefix === null ? DISCARD_STRING : tail ??
      (prefix?.length ? new TextDecoder().decode(prefix, { stream: true }) : "");
    // Keep blank rows so the replay scrolls as far as the original.
    this.formatter ??= new TerminalFormatter(t._ghostty.exports, t.handle, {
      format: GhosttyFormatterFormat.VT, unwrap: false, trim: false, extras: EXTRAS,
    });
    try {
      const text = replayText(this.formatter, t, info, suffix, scrollback, maxBytes);
      return new Replay(binary, scrollback, maxBytes, text, tail);
    } catch (error) {
      // Even clearing a borrowed selection can fail. Never carry that range
      // into the next read or across another mutation of its cells.
      this.dispose();
      throw error;
    }
  }

  dispose(): void {
    this.formatter?.dispose();
    this.formatter = undefined;
  }
}

/** A reconstruction belongs to one read of the stream. Only its immutable text is shared.
 * An unfinished UTF-8 code point can be kept verbatim only for a byte recipient. */
export class Replay {
  private readonly binary: boolean;
  private readonly scrollback: number;
  private readonly maxBytes: number;
  readonly text: string;
  private readonly tail?: Uint8Array;

  constructor(binary: boolean, scrollback: number, maxBytes: number, text: string, tail?: Uint8Array) {
    this.binary = binary;
    this.scrollback = scrollback;
    this.maxBytes = maxBytes;
    this.text = text;
    this.tail = tail;
  }

  matches(binary: boolean, scrollback: number, maxBytes: number): boolean {
    return this.binary === binary && this.scrollback === scrollback && this.maxBytes === maxBytes;
  }

  /** Keep at most 128 Ki UTF-16 units plus the engine's bounded continuation. */
  get reusable(): boolean { return this.text.length <= 128 * 1024; }

  /** Each recipient gets an independent, transferable array. */
  bytes(): Uint8Array {
    const body = encoder.encode(this.text);
    return this.tail ? joinBytes([body, this.tail]) : body;
  }
}

function replayText(
  formatter: TerminalFormatter,
  terminal: NativeTerminal,
  info: ReturnType<typeof metadata>,
  suffix: string | Uint8Array,
  scrollback: number,
  maxBytes: number,
): string {
  const { history } = info;
  const total = history + terminal.rows;
  // The formatter sets every mode before the cells. These two decide how text is written, so they wait until it is.
  const noWrap = info.wrap ? "" : "\x1b[?7l";
  const insert = info.insert ? "\x1b[4h" : "";
  const end = cursorShape(terminal) + title(info.title) + noWrap + insert + (typeof suffix === "string" ? suffix : "");
  const reserved = typeof suffix === "string" ? 0 : suffix.length;
  const kept = historyDepth(scrollback, history);

  const limit = maxBytes - reserved;
  // The reset alone needs two bytes. Even then, always send the complete screen.
  return fitReplay(limit >= 2 ? kept : 0, above => {
    const first = history - above;
    // A join removes at most one CRLF. The two postponed modes come back
    // in the suffix. Only refuse a stream that cannot fit even after joining.
    const allowance = above ? limit + 2 * (total - first - 1) : Infinity;
    const range = above < history
      ? { start: { x: 0, y: first }, end: { x: terminal.cols - 1, y: total - 1 }, rectangle: false }
      : undefined;
    let state = "", received = 0;
    const complete = formatter.stream(range, allowance, (chunk, length) => {
      state += chunk;
      received += length;
    });
    if (complete === undefined) throw new Error("Replay range is unavailable");
    if (!complete) {
      // Only the number of line breaks in the prefix is useful. Never return its text.
      let breaks = 0;
      for (let at = state.indexOf("\n"); at >= 0; at = state.indexOf("\n", at + 1)) breaks++;
      return { estimate: received ? Math.ceil(breaks * limit / received) + 1 - terminal.rows : 0 };
    }
    const layout = noWrap ? state.replace(noWrap, "") : state;
    const cells = insert ? layout.replace(insert, "") : layout;
    const text = "\x1bc" + replayRows(cells, terminal, first, total, info.wrap) + end;
    // A UTF-16 code unit needs at most three UTF-8 bytes. Measure ambiguous cases exactly.
    if (above === 0 || text.length * 3 <= limit) return text;
    const size = text.length > limit ? text.length : encoder.encode(text).length;
    if (size <= limit) return text;
    return { estimate: Math.floor((above + terminal.rows) * limit / size) - terminal.rows };
  });
}

/** Nothing for the steady block a reset leaves, so a receiver with a default of its own keeps it. */
function cursorShape(terminal: NativeTerminal): string {
  terminal.updateRenderState();
  const { visualStyle, blinking } = terminal.renderState.cursor;
  const steady = DECSCUSR.get(visualStyle);
  if (steady === undefined || (steady === 2 && !blinking)) return "";
  return `\x1b[${blinking ? steady - 1 : steady} q`;
}

/** The title as OSC 2, which a control character would end early. */
function title(reported: string): string {
  // eslint-disable-next-line no-control-regex -- Strip C0, DEL and C1 controls before replaying a title.
  const text = reported.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
  return text && `\x1b]2;${text}\x1b\\`;
}
