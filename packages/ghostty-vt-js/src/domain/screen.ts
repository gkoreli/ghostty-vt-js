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
  /** The rows shown, top to bottom, after any history that was asked for. */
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
  /** The working directory the shell reported (OSC 7), as the `file://` URI it sent, "" for none. */
  readonly workingDirectory: string;
  readonly modes: ScreenModes;
}

const PLAIN: CellAttributes = Object.freeze({ style: Object.freeze({}) });

const hasOneCodepoint = (text: string): boolean => text.length === 1 || (text.length === 2 && text.codePointAt(0)! > 0xffff);

function sameStyle(a: TextStyle, b: TextStyle): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof TextStyle)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function sameAttributes(a: CellAttributes, b: CellAttributes): boolean {
  return a === b || (a.link === b.link && a.semantic === b.semantic && sameStyle(a.style, b.style));
}

/** Puts a row's cells into spans, left to right. A column nobody adds is a plain blank, so those need no call. */
export class LineBuilder {
  private readonly spans: { x: number; width: number; cellWidth: 1 | 2; text: string; joins: boolean; attributes: CellAttributes }[] = [];
  /** The first column after the last cell added. */
  private end = 0;

  /** Add the cell at column `x`, `width` columns wide. `text` is what it holds, "" for nothing. */
  add(x: number, width: 1 | 2, text: string, attributes: CellAttributes): void {
    if ((text === "" || text === " ") && sameAttributes(attributes, PLAIN)) return;
    if (x > this.end) this.append(this.end, x - this.end, 1, " ".repeat(x - this.end), true, PLAIN);
    this.append(x, width, width, text || " ", text === "" || hasOneCodepoint(text), attributes);
  }

  /**
   * The line. One that wraps gives the columns its text fills in `filled`: the blanks at its end are spaces the
   * program wrote, and belong to the text that goes on in the next line.
   */
  line(wraps: boolean, filled = 0): ScreenLine {
    if (wraps && filled > this.end) this.append(this.end, filled - this.end, 1, " ".repeat(filled - this.end), true, PLAIN);
    const text = this.spans.map((span) => span.text).join("");
    return {
      text: wraps ? text : text.replace(/ +$/, ""),
      spans: this.spans.map(({ x, width, cellWidth, text, attributes }) => ({ x, width, cellWidth, text, ...attributes })),
      wraps,
    };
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

/** A line's cells, left to right, for a reader that draws a grid. The plain blanks a line leaves out are not there. */
export function cellsOf(line: ScreenLine): TextCell[] {
  return line.spans.flatMap(({ x, width, cellWidth, text, ...attributes }) =>
    (width === cellWidth ? [text] : [...text]).map((character, i) => ({ x: x + i * cellWidth, width: cellWidth, text: character, ...attributes })));
}
