/**
 * A terminal's screen as a value (ADR-033 decision 2): plain, JSON-safe data that says what the terminal shows and what
 * its program asked for. The engine makes one when asked (`HeadlessTerminal.screen`); nothing here keeps up with it.
 *
 * A line is a list of spans, each one style over consecutive columns, so a reader that wants styled text takes the
 * spans, one that wants a grid takes {@link cellsOf}, and neither measures text: a span says which columns it covers.
 */

import type { HexColor } from "./color.ts";

/** A color a program chose: a palette index (0 to 15 are the theme's ANSI colors), or `#rrggbb`. */
export type TextColor = number | HexColor;

export type Underline = "single" | "double" | "curly" | "dotted" | "dashed";

/** How text looks. Only what differs from plain text is there: `{}` is plain, in the terminal's default colors. */
export interface TextStyle {
  readonly foreground?: TextColor;
  readonly background?: TextColor;
  readonly bold?: true;
  readonly faint?: true;
  readonly italic?: true;
  readonly underline?: Underline;
  /** The underline's own color; without it the underline takes the text's. */
  readonly underlineColor?: TextColor;
  readonly blink?: true;
  /** Foreground and background change places when drawn. */
  readonly inverse?: true;
  readonly invisible?: true;
  readonly strikethrough?: true;
  readonly overline?: true;
}

/** What cells have in common besides their text. Consecutive cells that agree on all of it make one span. */
export interface CellAttributes {
  readonly style: TextStyle;
  /** The OSC 8 link the text carries. */
  readonly link?: string;
  /** Text the shell marked with OSC 133: its prompt, or what the person typed at it. Absent for everything else. */
  readonly semantic?: "prompt" | "input";
}

/**
 * Text in one style, over columns `x` to `x + width - 1`.
 *
 * Every cell of a span is `cellWidth` columns wide. A span either has one codepoint in each cell, or is one cell that
 * holds a cluster of several codepoints (an emoji with a skin tone, a letter with a combining mark). {@link cellsOf}
 * takes it apart.
 */
export interface ScreenSpan extends CellAttributes {
  readonly x: number;
  readonly width: number;
  readonly cellWidth: 1 | 2;
  readonly text: string;
}

/** One row of the screen. */
export interface ScreenLine {
  /** The row's text. Blanks at its end are left out, unless the line wraps: joined to the next, it reads as written. */
  readonly text: string;
  /** Left to right. Blank cells between texts are spaces; plain blanks at the end of the row are left out. */
  readonly spans: readonly ScreenSpan[];
  /** The text goes on in the next line: the terminal broke it at the last column. */
  readonly wraps: boolean;
}

/** One cell of a line: what a grid draws at column `x`. A wide cell covers `x` and `x + 1`. */
export interface TextCell extends CellAttributes {
  readonly x: number;
  readonly width: 1 | 2;
  /** The cell's characters; a space when it has none. */
  readonly text: string;
}

export type CursorShape = "block" | "bar" | "underline" | "hollow";

export interface ScreenCursor {
  readonly x: number;
  /** The cursor's index in {@link Screen.lines}. */
  readonly y: number;
  /** False when the program hid it (DECTCEM). */
  readonly visible: boolean;
  readonly shape: CursorShape;
  readonly blinking: boolean;
  /** The shell waits for a command here, as its OSC 133 marks say. */
  readonly atPrompt: boolean;
}

/** What the program asked its terminal to send it. */
export interface ScreenModes {
  /** Mouse events go to the program (modes 9, 1000, 1002 and 1003), so a page leaves the pointer to it. */
  readonly mouseTracking: boolean;
  /** Focus changes go to the program (mode 1004). */
  readonly focusEvents: boolean;
  /** Pastes are bracketed (mode 2004). */
  readonly bracketedPaste: boolean;
}

/** What a terminal shows at one moment. */
export interface Screen {
  readonly columns: number;
  readonly rows: number;
  /** `alternate` while a full-screen program has the screen; it keeps no history. */
  readonly buffer: "primary" | "alternate";
  /**
   * The rows shown, top to bottom, after any history that was asked for. Without history, a line that says the same as
   * in the last screen is the same object, so `===` finds the ones that changed.
   */
  readonly lines: readonly ScreenLine[];
  /**
   * Where `lines[0]` is among all the rows the terminal holds, counted from the oldest. A `ScreenRange` counts rows
   * the same way, so row `y` of a range is `lines[y - top]`.
   */
  readonly top: number;
  /** Rows of history the terminal holds above its live screen. */
  readonly history: number;
  /** Null when it is on none of the `lines`, as when the view is scrolled back. */
  readonly cursor: ScreenCursor | null;
  /** The title the program set (OSC 0 and 2), "" for none. */
  readonly title: string;
  /** The raw directory report (OSC 7, 9;9 or 1337), commonly a file URI or path. Empty if unknown. */
  readonly workingDirectory: string;
  readonly modes: ScreenModes;
}

/** Text in the default colors with nothing to it. */
// Both objects are new. A consumer of only textOf or cellsOf can omit them
// without weakening the immutable default used by actual line builders.
export const PLAIN: CellAttributes = /* @__PURE__ */ Object.freeze({ style: /* @__PURE__ */ Object.freeze({}) });

const SPACE = 0x20;

const hasOneCodepoint = (text: string): boolean => text.length === 1 || (text.length === 2 && text.codePointAt(0)! > 0xffff);

function sameStyle(a: TextStyle, b: TextStyle): boolean {
  if (a === b) return true;
  // Adjacent runs often differ only in color. Reject those before enumerating keys.
  if (a.foreground !== b.foreground || a.background !== b.background) return false;
  const keys = Object.keys(a) as (keyof TextStyle)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function sameAttributes(a: CellAttributes, b: CellAttributes): boolean {
  return a === b || (a.link === b.link && a.semantic === b.semantic && sameStyle(a.style, b.style));
}

/** Whether two lines say the same: text, styles, links and marks, in the same columns. */
export function sameLine(a: ScreenLine, b: ScreenLine): boolean {
  return a === b || (a.text === b.text && a.wraps === b.wraps && a.spans.length === b.spans.length && a.spans.every((span, i) => {
    const other = b.spans[i]!;
    return span.x === other.x && span.width === other.width && span.cellWidth === other.cellWidth && span.text === other.text && sameAttributes(span, other);
  }));
}

/** Puts a row's cells into spans, left to right. A column nobody adds is a plain blank, so those need no call. */
export class LineBuilder {
  private readonly spans: { x: number; width: number; cellWidth: 1 | 2; text: string; joins: boolean; attributes: CellAttributes }[] = [];
  /** The first column after the last cell added. */
  private end = 0;

  /**
   * Add the cell at column `x`, `cellWidth` columns wide. `text` is what it holds, "" for nothing. With a `count`, add
   * that many side by side, each with one codepoint of `text`.
   */
  add(x: number, cellWidth: 1 | 2, text: string, attributes: CellAttributes, count = 1): void {
    text ||= " ";
    // One cell with several codepoints may start with a space, which is part of it.
    if ((count > 1 || text === " ") && sameAttributes(attributes, PLAIN)) {
      // The blanks around plain text: those before it are the gap to it, and those after it may be the row's last.
      let start = 0;
      let end = text.length;
      while (end > 0 && text.charCodeAt(end - 1) === SPACE) end--;
      if (end === 0) return;
      while (text.charCodeAt(start) === SPACE) start++;
      count -= text.length - (end - start);
      x += start * cellWidth;
      text = text.slice(start, end);
    }
    if (x > this.end) this.append(this.end, x - this.end, 1, " ".repeat(x - this.end), true, PLAIN);
    this.append(x, count * cellWidth, cellWidth, text, count > 1 || hasOneCodepoint(text), attributes);
  }

  /**
   * The line. One that wraps gives the columns its text fills in `filled`: the blanks at its end are spaces the
   * program wrote, and belong to the text that goes on in the next line.
   */
  line(wraps: boolean, filled = 0): ScreenLine {
    if (wraps && filled > this.end) this.append(this.end, filled - this.end, 1, " ".repeat(filled - this.end), true, PLAIN);
    let text = "";
    const spans: ScreenSpan[] = [];
    for (const run of this.spans) {
      text += run.text;
      const { x, width, cellWidth, attributes: { style, link, semantic } } = run;
      const span: { -readonly [Key in keyof ScreenSpan]: ScreenSpan[Key] } = { x, width, cellWidth, text: run.text, style };
      if (semantic !== undefined) span.semantic = semantic;
      if (link !== undefined) span.link = link;
      if (!Object.isFrozen(style)) span.style = Object.freeze({ ...style });
      spans.push(Object.freeze(span));
    }
    let end = text.length;
    if (!wraps) while (end > 0 && text.charCodeAt(end - 1) === SPACE) end--;
    return Object.freeze({ text: text.slice(0, end), spans: Object.freeze(spans), wraps });
  }

  private append(x: number, width: number, cellWidth: 1 | 2, text: string, joins: boolean, attributes: CellAttributes): void {
    const last = this.spans.at(-1);
    if (last && last.joins && joins && last.cellWidth === cellWidth && sameAttributes(last.attributes, attributes)) {
      last.text += text;
      last.width += width;
    } else {
      this.spans.push({ x, width, cellWidth, text, joins, attributes });
    }
    this.end = x + width;
  }
}

/** Rows and their spans are immutable. The surrounding containers belong to each observer. */
export function copyScreen(screen: Screen): Screen {
  return {
    ...screen,
    lines: screen.lines.slice(),
    cursor: screen.cursor && { ...screen.cursor },
    modes: { ...screen.modes },
  };
}

/** Logical text of this snapshot. Join soft wraps and preserve hard breaks, including blank rows. */
export function textOf(screen: Screen): string {
  let result = "";
  for (let i = 0; i < screen.lines.length; i++) {
    if (i && !screen.lines[i - 1].wraps) result += "\n";
    result += screen.lines[i].text;
  }
  return result;
}

/** A line's cells, left to right, for a reader that draws a grid. The plain blanks a line leaves out are not there. */
export function cellsOf(line: ScreenLine): TextCell[] {
  const cells: TextCell[] = [];
  for (const span of line.spans) {
    const { cellWidth: width, style, link, semantic } = span;
    let x = span.x;
    const append = (text: string) => {
      const cell: { -readonly [K in keyof TextCell]: TextCell[K] } = { x, width, text, style };
      if (link !== undefined) cell.link = link;
      if (semantic !== undefined) cell.semantic = semantic;
      cells.push(cell);
      x += width;
    };
    // A cluster occupies one cell. A longer run contains one Unicode scalar per cell.
    if (span.width === width) append(span.text);
    else for (const character of span.text) append(character);
  }
  return cells;
}
