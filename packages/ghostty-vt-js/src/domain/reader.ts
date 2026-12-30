import type { TerminalColors } from "./color.ts";
import type { WaitCondition, WaitResult } from "./conditions.ts";
import type { IDisposable } from "./event-emitter.ts";
import type { TerminalMemory } from "./memory.ts";
import type { Screen } from "./screen.ts";
import type { ScreenRange } from "./screen-range.ts";

/** Inspect an existing terminal without taking ownership of input, geometry or the process. */
export type TerminalReader = {
  /** Copy the current view, optionally with rows of history. */
  screen(options?: ScreenOptions): Screen;
  /** Read the view or a specific range as text, HTML or ANSI. */
  format(options?: FormatOptions): string;
  /** Read the same selection as owned UTF-8 bytes. */
  formatBytes(options?: FormatOptions): Uint8Array;
  /** Find literal matches in the active buffer, newest first. */
  search(needle: string): readonly ScreenRange[];
  /** The current foreground, background, cursor and palette. */
  colors(): TerminalColors;
  /** Sample the native storage used by both screens. */
  memoryUsage(): TerminalMemory;
};

/** A read-only terminal that can also follow the view and wait for a fact. */
export interface ObservableTerminal extends TerminalReader {
  /** Read the current revision, then the latest revision whenever the terminal advances. */
  observe(options?: ObserveOptions): TerminalObservation;
  /** Match the first qualifying event or state, including events between two passive reads. */
  until<C extends WaitCondition>(condition: C, options?: WaitOptions): Promise<WaitResult<C>>;
}

/**
 * A local observation of one terminal at one point in its stream. Read
 * `current` on the original object after an asynchronous decision. An
 * identical redraw or restoration still retires the earlier revision.
 */
export interface TerminalRevision {
  /** Once false, never true again. This says nothing about unobserved PTY or external state. */
  readonly current: boolean;
}

export interface ObserveOptions {
  /** Aborting finishes the iteration, including a pending next(). */
  readonly signal?: AbortSignal;
}

/** A reason to read the live terminal. Equal screen text can have different revisions. */
export interface TerminalChange {
  /** Local to one uninterrupted stream. Skipped revisions were coalesced. */
  readonly revision: number;
  /** Program exit has been reported. Trailing output may still change the view. */
  readonly programEnded: boolean;
  /** The producer finished delivering output. This can happen before or after program exit. */
  readonly outputDrained: boolean;
}

/** An independent cursor. Breaking a for-await loop or disposing it stops observation. */
export interface TerminalObservation extends AsyncIterableIterator<TerminalChange, void>, IDisposable {
  return(): Promise<IteratorResult<TerminalChange, void>>;
}

export interface WaitOptions {
  /** Milliseconds. Default 30 seconds. */
  readonly timeout?: number;
  readonly signal?: AbortSignal;
}

export interface ScreenOptions {
  /** Also read up to this many rows of history above the view, at most 65,535. Default 0. */
  readonly scrollback?: number;
}

export interface FormatOptions extends ScreenOptions {
  /**
   * `text`, `html` with its styles and colors, or `ansi`: the text with its escape sequences for styles. Default `text`.
   */
  readonly format?: "text" | "html" | "ansi";
  /** Only this range, in the rows {@link Screen.top} counts. It replaces `scrollback`. */
  readonly range?: ScreenRange;
  /** Join the lines the terminal broke at its last column. Default false: one line for each row. */
  readonly unwrap?: boolean;
  /** Drop the blanks at the end of each line. Default true. */
  readonly trim?: boolean;
  /**
   * HTML names palette colors as CSS variables, `--vt-palette-0` to `--vt-palette-255`. This puts a `<style>` before it
   * that defines them, as {@link TerminalReader.colors} has them. False leaves that to the page. Default true.
   */
  readonly palette?: boolean;
}
