/**
 * @module engine/vt/screen-lines
 *
 * The rows of a render-state update as the domain's lines (`domain/screen.ts`): each cell's text, its style as the
 * program chose it, its link and its OSC 133 mark.
 *
 * A row's packed cells come in one call (`GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW`, as the renderers read them,
 * `row-cells.ts`), and what they cannot say is asked per cell: a style once per style in the row, a cluster's
 * codepoints, a link. Cells that differ in their character alone, which is most text, are taken together. The renderers'
 * reader resolves colors to RGB for painting; this one keeps a palette color an
 * index, so a reader with its own theme can apply it.
 */
import * as GhosttyRenderStateData from "../../wasm/abi/GhosttyRenderStateData.ts";
import {
  GhosttyCellsViewLayout,
  GhosttyStyleLayout,
  GhosttyCellContentTag as ContentTag,
  GhosttyCellSemanticContent as SemanticContent,
  GhosttyRenderStateRowCellsData as CellsData,
  GhosttyRenderStateRowData as RowData,
  GhosttyRowData,
  GhosttySgrUnderline,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { allocZeroedBytes, freeBytes } from "../../wasm/alloc.ts";
import { GRAPHEME_BYTES, GraphemeBuffer } from "../../wasm/graphemes.ts";
import { createHandle } from "../../wasm/conventions.ts";
import { cellFields, readBits, type BitField } from "../../wasm/manifest.ts";
import { readU16, readU32, readU64, readU8, writeU32 } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { hexColor } from "../../domain/color.ts";
import { LineBuilder, PLAIN, type CellAttributes, type ScreenLine, type TextColor, type TextStyle, type Underline } from "../../domain/screen.ts";
import { cellWidth, StyleColorTag, type Style, type StyleColor } from "../types.ts";
import { readStyle } from "./style.ts";

const SPACE = 0x20;

/** Scratch: the cells view, a row or cell value, a slot for a handle, a style, and what each row starts with. */
const VIEW = 0;
const VALUE = 8;
const SLOT = 16;
const STYLE = 24;
const BATCH = STYLE + GhosttyStyleLayout.size;
/** A row's value and its cells, in one call: the keys, where each value goes, and how many were written. */
const ROW_KEYS = [[RowData.RAW, VALUE], [RowData.CELLS_RAW, VIEW]] as const;
const BATCH_VALUES = BATCH + ROW_KEYS.length * 4;
const BATCH_WRITTEN = BATCH_VALUES + ROW_KEYS.length * 4;
const GRAPHEMES = BATCH_WRITTEN + 4;
const SCRATCH_SIZE = GRAPHEMES + GRAPHEME_BYTES;

const underlines = new Map<number, Underline>(
  Object.entries(GhosttySgrUnderline).filter(([name]) => name !== "NONE").map(([name, value]) => [value, name.toLowerCase() as Underline]),
);

function textColor(color: StyleColor): TextColor | undefined {
  if (color.tag === StyleColorTag.PALETTE) return color.palette;
  if (color.tag === StyleColorTag.RGB) return hexColor(color.rgb);
  return undefined;
}

/** The engine's style with only what is set, as {@link TextStyle} has it. */
function textStyle(style: Style): TextStyle {
  // Build the sparse value directly on a cache miss. Palette index zero is a color.
  const result: { -readonly [K in keyof TextStyle]: TextStyle[K] } = {};
  const foreground = textColor(style.fgColor);
  const background = textColor(style.bgColor);
  const underline = underlines.get(style.underline);
  const underlineColor = textColor(style.underlineColor);
  if (foreground !== undefined) result.foreground = foreground;
  if (background !== undefined) result.background = background;
  if (style.bold) result.bold = true;
  if (style.faint) result.faint = true;
  if (style.italic) result.italic = true;
  if (underline !== undefined) result.underline = underline;
  if (underlineColor !== undefined) result.underlineColor = underlineColor;
  if (style.blink) result.blink = true;
  if (style.inverse) result.inverse = true;
  if (style.invisible) result.invisible = true;
  if (style.strikethrough) result.strikethrough = true;
  if (style.overline) result.overline = true;
  return result;
}

/** The bits of a packed value's low and high half that are not `field`'s. */
function otherBits({ lsb, width }: BitField): readonly [low: number, high: number] {
  const bits = ((1n << BigInt(width)) - 1n) << BigInt(lsb);
  return [Number(~bits & 0xffff_ffffn) | 0, Number((~bits >> 32n) & 0xffff_ffffn) | 0];
}

/**
 * A zero cell is a plain narrow blank regardless of the positions of its packed fields.
 * Check both words. A cell with no text can still carry a background, style, link or spacer.
 */
function rowLength(words: Uint32Array, cells: number, columns: number): number {
  let end = cells + 2 * columns;
  while (end > cells && (words[end - 2] | words[end - 1]) === 0) end -= 2;
  return (end - cells) / 2;
}

/** Cells side by side that differ in their character alone. Their text is `start` to `end` of the row's. */
interface Run {
  readonly x: number;
  readonly cellWidth: 1 | 2;
  readonly attributes: CellAttributes;
  readonly start: number;
  end: number;
  count: number;
}

/** Finds the URI of a linked cell by its column and its row's place among those the render state holds. */
export type LinkFinder = (x: number, line: number) => string | null;

export class ScreenLinesReader {
  private readonly exports: GhosttyExports;
  private readonly rows: number;
  private readonly cells: number;
  private readonly scratch: number;
  private readonly graphemes: GraphemeBuffer;
  private readonly fields;
  /** The bits two cells of one {@link Run} have in common. */
  private readonly rest: readonly [low: number, high: number];
  /** Styles read before, each at a hash of its bytes, where the next with that hash replaces it. */
  private readonly styles: { readonly bytes: readonly number[]; readonly style: TextStyle }[] = [];
  /** The text of the row being read, as UTF-16. */
  private units = new Uint16Array(256);
  private length = 0;

  constructor(exports: GhosttyExports) {
    this.exports = exports;
    this.fields = cellFields(exports);
    this.rest = otherBits(this.fields.codepoint);
    this.rows = createHandle(exports, "ghostty_render_state_row_iterator_new", (slot) => exports.ghostty_render_state_row_iterator_new(0, slot));
    try {
      this.cells = createHandle(exports, "ghostty_render_state_row_cells_new", slot => exports.ghostty_render_state_row_cells_new(0, slot));
      try {
        this.scratch = allocZeroedBytes(exports, SCRATCH_SIZE);
      } catch (error) {
        exports.ghostty_render_state_row_cells_free(this.cells);
        throw error;
      }
    } catch (error) {
      exports.ghostty_render_state_row_iterator_free(this.rows);
      throw error;
    }
    this.graphemes = new GraphemeBuffer(exports, this.scratch + GRAPHEMES);
    ROW_KEYS.forEach(([key, at], i) => {
      writeU32(exports.memory, this.scratch + BATCH + i * 4, key);
      writeU32(exports.memory, this.scratch + BATCH_VALUES + i * 4, this.scratch + at);
    });
  }

  /** Every row of `renderState`'s last update, overscan included, top to bottom. */
  read(renderState: number, linkAt: LinkFinder): ScreenLine[] {
    this.rewind(renderState);
    const lines: ScreenLine[] = [];
    while (this.exports.ghostty_render_state_row_iterator_next(this.rows)) lines.push(this.readLine(lines.length, linkAt));
    return lines;
  }

  /**
   * The same when only some rows changed: `lines` with those read again. `lines` are the rows as they were when the
   * render state's damage was last cleared, without overscan then or now.
   */
  readChanged(renderState: number, lines: readonly ScreenLine[], linkAt: LinkFinder): ScreenLine[] {
    this.rewind(renderState);
    const now = [...lines];
    const at = this.scratch + VALUE;
    while (this.exports.ghostty_render_state_row_iterator_next_dirty(this.rows, at)) {
      const y = readU16(this.exports.memory, at);
      now[y] = this.readLine(y, linkAt);
    }
    return now;
  }

  dispose(): void {
    this.graphemes.dispose();
    this.exports.ghostty_render_state_row_cells_free(this.cells);
    this.exports.ghostty_render_state_row_iterator_free(this.rows);
    freeBytes(this.exports, this.scratch, SCRATCH_SIZE);
  }

  /** `ROW_ITERATOR` fills the handle a slot names, and puts it before the first row. */
  private rewind(renderState: number): void {
    writeU32(this.exports.memory, this.scratch + SLOT, this.rows);
    check("ghostty_render_state_get(ROW_ITERATOR)", this.exports.ghostty_render_state_get(renderState, GhosttyRenderStateData.ROW_ITERATOR, this.scratch + SLOT));
  }

  /** The row the iterator is on, which is row `y` of the render state. */
  private readLine(y: number, linkAt: LinkFinder): ScreenLine {
    const { exports: ex, fields, scratch } = this;
    const [restLow, restHigh] = this.rest;
    check("ghostty_render_state_row_get_multi", ex.ghostty_render_state_row_get_multi(
      this.rows, ROW_KEYS.length, scratch + BATCH, scratch + BATCH_VALUES, scratch + BATCH_WRITTEN));
    check("ghostty_row_get(WRAP)", ex.ghostty_row_get(readU64(ex.memory, scratch + VALUE), GhosttyRowData.WRAP, scratch + VALUE));
    const wraps = readU8(ex.memory, scratch + VALUE) !== 0;
    // Each cell is a 64-bit value, so it is aligned: two words, the low one first.
    const cells = readU32(ex.memory, scratch + VIEW + GhosttyCellsViewLayout.offset.ptr) / 4;
    const columns = readU32(ex.memory, scratch + VIEW + GhosttyCellsViewLayout.offset.len);

    // A style id is a page's, and a row is on one page.
    let styles: Map<number, CellAttributes> | undefined;
    const runs: Run[] = [];
    this.length = 0;
    let bound = false;
    const select = (x: number): void => {
      if (!bound) {
        // CELLS fills the handle a slot names with this row.
        writeU32(ex.memory, scratch + SLOT, this.cells);
        check("ghostty_render_state_row_get(CELLS)", ex.ghostty_render_state_row_get(this.rows, RowData.CELLS, scratch + SLOT));
        bound = true;
      }
      check("ghostty_render_state_row_cells_select", ex.ghostty_render_state_row_cells_select(this.cells, x));
    };

    let filled = 0;
    let words = new Uint32Array(ex.memory.buffer);
    // Preserve the blanks before a soft wrap. A hard line omits unused trailing cells.
    const count = wraps ? columns : rowLength(words, cells, columns);
    for (let x = 0; x < count;) {
      const low = words[cells + x * 2]!;
      const high = words[cells + x * 2 + 1]!;
      const width = cellWidth(readBits(low, high, fields.wide));
      // The second half of a wide cell, or the last column where a wide cell did not fit and wrapped.
      if (width === 0) {
        x++;
        continue;
      }
      const tag = readBits(low, high, fields.contentTag);
      const styleId = readBits(low, high, fields.styleId);
      const semantic = readBits(low, high, fields.semantic);
      const linked = readBits(low, high, fields.hyperlink) !== 0;
      const hasText = tag === ContentTag.CODEPOINT || tag === ContentTag.CODEPOINT_GRAPHEME;
      const codepoint = hasText ? readBits(low, high, fields.codepoint) : 0;

      let attributes = styleId === 0 ? PLAIN : styles?.get(styleId);
      if (!attributes) {
        select(x);
        (styles ??= new Map()).set(styleId, attributes = { style: this.readStyle() });
      }
      if (!hasText) {
        const background = tag === ContentTag.BG_COLOR_PALETTE
          ? readBits(low, high, fields.palette)
          : hexColor({ r: readBits(low, high, fields.red), g: readBits(low, high, fields.green), b: readBits(low, high, fields.blue) });
        attributes = { style: { ...attributes.style, background } };
      }
      // A blank the shell never wrote on is no prompt or input, whatever its mark.
      const marked = semantic !== SemanticContent.OUTPUT;
      if (marked && codepoint !== 0) {
        attributes = { ...attributes, semantic: semantic === SemanticContent.PROMPT ? "prompt" : "input" };
      }
      const link = linked ? linkAt(x, y) : null;
      if (link !== null) attributes = { ...attributes, link };

      const run: Run = { x, cellWidth: width, attributes, start: this.length, end: 0, count: 1 };
      if (tag === ContentTag.CODEPOINT_GRAPHEME) {
        select(x);
        const length = this.graphemes.read(this.cells);
        if (words.buffer !== ex.memory.buffer) words = new Uint32Array(ex.memory.buffer);
        const start = this.graphemes.start;
        for (let i = 0; i < length; i++) this.push(words[start + i]);
      } else {
        this.push(codepoint || SPACE);
      }
      x += width;
      // The calls above can have grown the memory, which detaches the view.
      if (words.buffer !== ex.memory.buffer) words = new Uint32Array(ex.memory.buffer);
      if (tag === ContentTag.CODEPOINT && !linked) {
        for (; x < count; x += width, run.count++) {
          const nextLow = words[cells + x * 2]!;
          const nextHigh = words[cells + x * 2 + 1]!;
          if (((nextLow ^ low) & restLow) !== 0 || ((nextHigh ^ high) & restHigh) !== 0) break;
          const next = readBits(nextLow, nextHigh, fields.codepoint);
          if (marked && (next === 0) !== (codepoint === 0)) break;
          this.push(next || SPACE);
        }
      }
      run.end = this.length;
      runs.push(run);
      filled = x;
    }

    const text = this.text();
    const line = new LineBuilder();
    for (const run of runs) line.add(run.x, run.cellWidth, text.slice(run.start, run.end), run.attributes, run.count);
    return line.line(wraps, filled);
  }

  private push(codepoint: number): void {
    if (this.length + 2 > this.units.length) {
      const units = new Uint16Array(this.units.length * 2);
      units.set(this.units);
      this.units = units;
    }
    if (codepoint > 0xffff) {
      this.units[this.length++] = 0xd7c0 + (codepoint >>> 10);
      this.units[this.length++] = 0xdc00 + (codepoint & 0x3ff);
    } else {
      this.units[this.length++] = codepoint;
    }
  }

  /** What was pushed. */
  private text(): string {
    let text = "";
    // Each character is an argument, and a row can have more than a call takes.
    for (let at = 0; at < this.length; at += 4096) {
      text += String.fromCharCode.apply(null, this.units.subarray(at, Math.min(this.length, at + 4096)) as unknown as number[]);
    }
    return text;
  }

  /** The selected cell's style. */
  private readStyle(): TextStyle {
    const { memory, ghostty_render_state_row_cells_get } = this.exports;
    const at = this.scratch + STYLE;
    check("ghostty_render_state_row_cells_get(STYLE)", ghostty_render_state_row_cells_get(this.cells, CellsData.STYLE, at));
    const view = new DataView(memory.buffer, at, GhosttyStyleLayout.size);
    const bytes = [view.getUint32(0, true), view.getUint32(4, true), view.getUint32(8, true), view.getUint32(12, true)];
    let hash = 0;
    for (const word of bytes) hash = Math.imul(hash ^ word, 0x9e3779b1);
    const place = hash >>> 24;
    const kept = this.styles[place];
    if (kept?.bytes.every((word, i) => word === bytes[i])) return kept.style;
    const style = Object.freeze(textStyle(readStyle(memory, at)));
    this.styles[place] = { bytes, style };
    return style;
  }
}
