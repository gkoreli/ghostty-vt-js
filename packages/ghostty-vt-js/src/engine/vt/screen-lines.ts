/**
 * @module engine/vt/screen-lines
 *
 * The rows of a render-state update as the domain's lines (`domain/screen.ts`): each cell's text, its style as the
 * program chose it, its link and its OSC 133 mark.
 *
 * A row's packed cells come in one call (`GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW`, as the renderers read them,
 * `row-cells.ts`), and what they cannot say is asked per cell: a style once per style in the row, a cluster's
 * codepoints, a link. The renderers' reader resolves colors to RGB for painting; this one keeps a palette color an
 * index, so a reader with its own theme can apply it.
 */
import {
  GhosttyCellContentTag as ContentTag,
  GhosttyCellSemanticContent as SemanticContent,
  GhosttyRenderStateData,
  GhosttyRenderStateRowCellsData as CellsData,
  GhosttyRenderStateRowData as RowData,
  GhosttyResult,
  GhosttyRowData,
  GhosttySgrUnderline,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { allocZeroedBytes, freeBytes } from "../../wasm/alloc.ts";
import { createHandle, withMemory } from "../../wasm/conventions.ts";
import { packedField, readBits } from "../../wasm/manifest.ts";
import { offsetOf, readU32, readU64, readU8, sizeOf } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { hexColor } from "../../domain/color.ts";
import { LineBuilder, type CellAttributes, type ScreenLine, type TextColor, type TextStyle, type Underline } from "../../domain/screen.ts";
import { StyleColorTag, type Style, type StyleColor } from "../types.ts";
import { cellFields, cellWidth } from "./row-cells.ts";
import { readStyle } from "./style.ts";

/** Scratch: the cells view, a row or cell value, the row-cells slot, a style. */
const VIEW = 0;
const VALUE = 8;
const SLOT = 16;
const STYLE = 24;
const SCRATCH_SIZE = STYLE + sizeOf("GhosttyStyle");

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
  const all = {
    foreground: textColor(style.fgColor),
    background: textColor(style.bgColor),
    bold: style.bold,
    faint: style.faint,
    italic: style.italic,
    underline: underlines.get(style.underline),
    underlineColor: textColor(style.underlineColor),
    blink: style.blink,
    inverse: style.inverse,
    invisible: style.invisible,
    strikethrough: style.strikethrough,
    overline: style.overline,
  } satisfies Record<keyof TextStyle, TextColor | Underline | boolean | undefined>;
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined && value !== false));
}

export class ScreenLinesReader {
  private readonly exports: GhosttyExports;
  private readonly rows: number;
  private readonly cells: number;
  private readonly scratch: number;
  private readonly fields;

  constructor(exports: GhosttyExports) {
    this.exports = exports;
    const content = (arm: string, field: string) => packedField(exports, "GhosttyCell", "content", arm, field);
    this.fields = {
      ...cellFields(exports),
      semantic: packedField(exports, "GhosttyCell", "semantic_content"),
      palette: content("BG_COLOR_PALETTE", "index"),
      red: content("BG_COLOR_RGB", "r"),
      green: content("BG_COLOR_RGB", "g"),
      blue: content("BG_COLOR_RGB", "b"),
    };
    this.rows = createHandle(exports, "ghostty_render_state_row_iterator_new", (slot) => exports.ghostty_render_state_row_iterator_new(0, slot));
    this.cells = createHandle(exports, "ghostty_render_state_row_cells_new", (slot) => exports.ghostty_render_state_row_cells_new(0, slot));
    this.scratch = allocZeroedBytes(exports, SCRATCH_SIZE);
  }

  /**
   * Every row of `renderState`'s last update, overscan included, top to bottom. `linkAt` finds the URI of a linked
   * cell by its column and its place in the result.
   */
  read(renderState: number, linkAt: (x: number, line: number) => string | null): ScreenLine[] {
    const ex = this.exports;
    this.writeSlot(this.rows);
    check("ghostty_render_state_get(ROW_ITERATOR)", ex.ghostty_render_state_get(renderState, GhosttyRenderStateData.ROW_ITERATOR, this.scratch + SLOT));
    const lines: ScreenLine[] = [];
    while (ex.ghostty_render_state_row_iterator_next(this.rows)) lines.push(this.readLine((x) => linkAt(x, lines.length)));
    return lines;
  }

  dispose(): void {
    this.exports.ghostty_render_state_row_cells_free(this.cells);
    this.exports.ghostty_render_state_row_iterator_free(this.rows);
    freeBytes(this.exports, this.scratch, SCRATCH_SIZE);
  }

  private readLine(linkAt: (x: number) => string | null): ScreenLine {
    const { exports: ex, fields, scratch } = this;
    check("ghostty_render_state_row_get(RAW)", ex.ghostty_render_state_row_get(this.rows, RowData.RAW, scratch + VALUE));
    check("ghostty_row_get(WRAP)", ex.ghostty_row_get(readU64(ex.memory, scratch + VALUE), GhosttyRowData.WRAP, scratch + VALUE));
    const wraps = readU8(ex.memory, scratch + VALUE) !== 0;
    this.writeSlot(this.cells);
    check("ghostty_render_state_row_get(CELLS)", ex.ghostty_render_state_row_get(this.rows, RowData.CELLS, scratch + SLOT));
    check("ghostty_render_state_row_get(CELLS_RAW)", ex.ghostty_render_state_row_get(this.rows, RowData.CELLS_RAW, scratch + VIEW));
    const cells = readU32(ex.memory, scratch + VIEW + offsetOf("GhosttyCellsView", "ptr"));
    const count = readU32(ex.memory, scratch + VIEW + offsetOf("GhosttyCellsView", "len"));

    const line = new LineBuilder();
    // A style id is a page's, and a row is on one page. Cells that share a style share its object.
    const styles = new Map<number, CellAttributes>();
    let filled = 0;
    let view = new DataView(ex.memory.buffer);
    for (let x = 0; x < count; x++) {
      // Reading a style, a cluster or a link can grow the memory, which detaches the view.
      if (view.buffer !== ex.memory.buffer) view = new DataView(ex.memory.buffer);
      const low = view.getUint32(cells + x * 8, true);
      const high = view.getUint32(cells + x * 8 + 4, true);
      const width = cellWidth(readBits(low, high, fields.wide));
      // The second half of a wide cell, or the last column where a wide cell did not fit and wrapped.
      if (width === 0) continue;
      filled = x + width;
      const tag = readBits(low, high, fields.contentTag);
      const styleId = readBits(low, high, fields.styleId);
      const semantic = readBits(low, high, fields.semantic);
      const linked = readBits(low, high, fields.hyperlink) !== 0;
      const hasText = tag === ContentTag.CODEPOINT || tag === ContentTag.CODEPOINT_GRAPHEME;
      const codepoint = hasText ? readBits(low, high, fields.codepoint) : 0;

      let attributes = styles.get(styleId);
      if (!attributes) styles.set(styleId, attributes = { style: styleId === 0 ? {} : this.readStyle(x) });
      if (!hasText) {
        const background = tag === ContentTag.BG_COLOR_PALETTE
          ? readBits(low, high, fields.palette)
          : hexColor({ r: readBits(low, high, fields.red), g: readBits(low, high, fields.green), b: readBits(low, high, fields.blue) });
        attributes = { style: { ...attributes.style, background } };
      }
      // A blank the shell never wrote on is no prompt or input, whatever its mark.
      if (semantic !== SemanticContent.OUTPUT && codepoint !== 0) {
        attributes = { ...attributes, semantic: semantic === SemanticContent.PROMPT ? "prompt" : "input" };
      }
      const link = linked ? linkAt(x) : null;
      if (link !== null) attributes = { ...attributes, link };
      const text = tag === ContentTag.CODEPOINT_GRAPHEME ? this.readCluster(x) : codepoint === 0 ? "" : String.fromCodePoint(codepoint);
      line.add(x, width as 1 | 2, text, attributes);
    }
    return line.line(wraps, filled);
  }

  private readStyle(x: number): TextStyle {
    const ex = this.exports;
    check("ghostty_render_state_row_cells_select", ex.ghostty_render_state_row_cells_select(this.cells, x));
    check("ghostty_render_state_row_cells_get(STYLE)", ex.ghostty_render_state_row_cells_get(this.cells, CellsData.STYLE, this.scratch + STYLE));
    return textStyle(readStyle(ex.memory, this.scratch + STYLE));
  }

  private readCluster(x: number): string {
    const ex = this.exports;
    check("ghostty_render_state_row_cells_select", ex.ghostty_render_state_row_cells_select(this.cells, x));
    let capacity = 64;
    for (;;) {
      const text = withMemory(ex, sizeOf("GhosttyBuffer") + capacity, (buffer) => {
        const bytes = buffer + sizeOf("GhosttyBuffer");
        const view = new DataView(ex.memory.buffer);
        view.setUint32(buffer + offsetOf("GhosttyBuffer", "ptr"), bytes, true);
        view.setUint32(buffer + offsetOf("GhosttyBuffer", "cap"), capacity, true);
        const result = ex.ghostty_render_state_row_cells_get(this.cells, CellsData.GRAPHEMES_UTF8, buffer);
        const length = readU32(ex.memory, buffer + offsetOf("GhosttyBuffer", "len"));
        if (result === GhosttyResult.OUT_OF_SPACE && length > capacity) {
          capacity = length;
          return null;
        }
        check("ghostty_render_state_row_cells_get(GRAPHEMES_UTF8)", result);
        return new TextDecoder().decode(new Uint8Array(ex.memory.buffer, bytes, length));
      });
      if (text !== null) return text;
    }
  }

  /** `ROW_ITERATOR` and `CELLS` fill the handle a slot names. */
  private writeSlot(handle: number): void {
    new DataView(this.exports.memory.buffer).setUint32(this.scratch + SLOT, handle, true);
  }
}
