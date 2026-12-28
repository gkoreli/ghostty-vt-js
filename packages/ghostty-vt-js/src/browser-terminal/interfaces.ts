// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/interfaces.ts
// Substantially rewritten since; this file is ours and does not track that project.

/**
 * xterm.js-compatible interfaces
 */

import type { IEvent } from '../domain/event-emitter.ts';
import type { ITheme } from '../domain/theme.ts';
import type { AllowClipboardWrite } from './clipboard.ts';
import type { Ghostty } from '../engine/ghostty.ts';

export type { IDisposable, IEvent } from '../domain/event-emitter.ts';
export type { ITheme } from '../domain/theme.ts';

export type TerminalRendererPreference = 'canvas' | 'gpu' | 'auto';
export type TerminalRendererBackend = 'canvas' | 'webgl2' | 'webgpu';
export const DEFAULT_RENDERER_PREFERENCE = 'auto' as const satisfies TerminalRendererPreference;

export interface RendererFailure {
  backend: TerminalRendererBackend;
  /** The browser failed to restore a context or the renderer could not store a glyph after retrying. */
  reason: 'context-loss-timeout' | 'glyph-storage';
  message: string;
}

export interface RendererFrameTiming {
  /** Actual backend that painted the frame, after fallback selection. */
  backend: TerminalRendererBackend;
  /** CPU time spent in the scheduler's renderer path. */
  cpuMs: number;
  /** Optional backend detail; populated when GPU timer support lands. */
  drawMs?: number;
  uploadMs?: number;
}

/** Optional instrumentation around the scheduler-owned renderer call. */
export interface RendererTimingHooks {
  /** Runs inside the measured interval, immediately before render(). */
  beforeRender?: () => void;
  /** Runs after timing is captured, so reporting overhead is excluded. */
  onFrame: (sample: RendererFrameTiming) => void;
}

export interface ITerminalOptions {
  cols?: number; // Default: 80
  rows?: number; // Default: 24
  cursorBlink?: boolean; // Default: false
  cursorStyle?: 'block' | 'underline' | 'bar';
  /**
   * The colors. They can change at any time: `terminal.options.theme = …`. A background with transparency shows the page
   * behind the terminal ({@link ITheme.background}).
   */
  theme?: ITheme;
  /** Native page budget alongside scrollback. Live in write order. Infinity (default) lifts it, 0 discards history. */
  scrollbackBytes?: number;
  scrollback?: number; // Physical row target. Includes room for whole-page eviction. Actual depth varies. 0 disables history. Default 10000.
  fontSize?: number; // Default: 15
  fontFamily?: string; // Default: 'monospace'
  allowTransparency?: boolean; // xterm.js's. Not needed: a transparent background is enough.
  /**
   * Paint backend preference; default auto. Auto and gpu fall back to Canvas when WebGL2 is unavailable. Under auto a
   * WebGL context the browser takes later (Chromium drops the oldest past its limit) also falls back, at once; under
   * gpu the terminal waits for it to return and reports `onRendererFailure` when it does not.
   * A large alphabet can use multiple draws. If a single glyph cannot fit on one page or glyph storage
   * fails twice, auto switches to Canvas and gpu reports `glyph-storage` after the retry.
   */
  renderer?: TerminalRendererPreference;
  /**
   * Request a dedicated OffscreenCanvas for WebGL2 at mount time. Default false.
   * The same thread parses and draws. The page shows a canvas placeholder and
   * the renderer exposes the actual backing surface as `offscreenCanvas`.
   * Parsed output can submit a frame before the next window animation callback.
   * Ordinary WebGL2 and Canvas remain available if the browser cannot transfer.
   */
  offscreenCanvas?: boolean;
  /** Scheduler-owned per-frame renderer timing instrumentation. */
  rendererTiming?: RendererTimingHooks;

  /**
   * Answer CSI 21 t (report window title). Default false. A program can set the
   * title and read it back as pty input, which can inject commands, so enable
   * this only for programs you trust. Ghostty disables it by default
   * (vendor/ghostty@38e891e6c).
   */
  titleReport?: boolean;

  /** Leave query replies and size reports to the session host. User input, including paste, still fires onData. Default false. */
  deferQueries?: boolean;

  /**
   * Tell a program that asks (DEC mode 1004: vim, tmux) when the terminal gains and loses focus, as
   * `CSI I` and `CSI O` on its input. Default true, as in Ghostty and xterm.js. False sends no focus report at all;
   * the program can still set the mode, and hears nothing.
   */
  focusReport?: boolean;

  /**
   * Which Option keys are Alt on macOS, as Ghostty's `macos-option-as-alt` (and, as a boolean, xterm.js's option of
   * this name). Default false: Option types the characters macOS gives it (Option+B is ∫), as in Ghostty, Terminal.app
   * and xterm.js. True makes both Alt, so Option+B sends ESC b (readline's back-word); `'left'` or `'right'` makes
   * that one Alt and leaves the other typing characters. Other platforms ignore it: Alt is always Alt there.
   */
  macOptionIsMeta?: boolean | 'left' | 'right';

  /**
   * Which character sequences are drawn together so the font can show its ligatures (ADR-036). Default true: the 60
   * sequences VS Code and xterm.js join (`PROGRAMMING_LIGATURES`: `->`, `=>`, `!=`, `===`, `<!--` and their kin).
   * An array: those sequences instead. False: one glyph per cell. A ligature appears only where the font has one;
   * none forms across a change of color or style, a selection edge, or the cursor.
   */
  ligatures?: boolean | readonly string[];

  /**
   * Whether `open()` takes the keyboard focus. Default false: the focus stays where it is, so a terminal that opens
   * while the person types elsewhere does not take their keys; call `focus()` when the terminal is to be used, as
   * xterm.js's `open()` leaves it to the page and HTML's `autofocus` is opt-in. True focuses the terminal on open.
   */
  autoFocus?: boolean;

  /**
   * What a two-finger pinch on the terminal does (ADR-034 decision 5). Default `'font-size'`: it changes the font size,
   * one pixel per 10% of the fingers' distance, and the terminal measures its cells again and proposes the grid that
   * fits (`onProposal`). `'page'` leaves the pinch to the page: the terminal does nothing with it, and its
   * `touch-action` becomes `pinch-zoom`, so the browser may zoom the page under two fingers while one finger still
   * scrolls the terminal. A page with its own zoom gets the fingers' pointer events as before.
   */
  pinch?: 'font-size' | 'page';

  /**
   * How text is measured, as Ghostty's `grapheme-width-method`. Default `'unicode'`, Ghostty's: grapheme clusters
   * (mode 2027), so an emoji ZWJ sequence, a flag or a skin-tone emoji takes two cells. `'legacy'` measures each
   * codepoint on its own, as `wcswidth` does; a shell that measures with `wcswidth` then puts its cursor where the
   * terminal does after such text. A program can still switch mode 2027 itself until the next reset. A session host's
   * mirror should use the same (`TerminalSessionHostOptions.graphemeWidthMethod`).
   */
  graphemeWidthMethod?: 'unicode' | 'legacy';

  /**
   * Decide whether a program may write the clipboard (OSC 52, iTerm2's OSC 1337 Copy, kitty's OSC 5522). Default:
   * none, and no write happens. Return true to write now, false to refuse, or a promise to ask the person first: the
   * value is written when it resolves true, and a click that resolves it is the user activation Firefox and Safari
   * require. While this is set and the page has `navigator.clipboard`, DA1 reports the clipboard feature (52).
   * A program can set the clipboard to text the person later pastes, so allow it only for programs you trust.
   */
  allowClipboardWrite?: AllowClipboardWrite;

  /**
   * Decide whether to paste text that could run commands: a newline when the program has not asked for bracketed
   * paste, or the bracket terminator `ESC[201~` when it has (`ghostty_terminal_paste`, `paste.h`). Default: none, and
   * such a paste is refused with a console warning. Return true to paste it, false to drop it, or a promise to ask the
   * person first, as Ghostty's `clipboard-paste-protection` does.
   */
  allowUnsafePaste?: (text: string) => boolean | Promise<boolean>;

  // Phase 1 additions
  convertEol?: boolean; // Start and reset in ANSI new line mode (20) for line-oriented output. Default false.
  disableStdin?: boolean; // Disable keyboard input (default: false)
  /**
   * The URI schemes a link opens with, without the colon (`['https']`). A link of any other scheme, or one the URL
   * parser rejects, does not open. Default: every link the providers find opens, as before.
   */
  linkSchemes?: readonly string[];

  // Scrolling options
  /**
   * Breathing room between the host's edges and the first/last cell, in CSS px
   * per side. Default 4. Subtracted before the cell division and combined with
   * the sub-cell leftover, so the grid ends up centred — do NOT use CSS padding
   * on the host for this (it can silently cost a row).
   */
  padding?: number;
  /**
   * Cell height as a multiple of the font's ascent+descent. Default 1.2.
   * Replaces the old hardcoded `+2px` per row (the geometry ownership design).
   */
  lineHeight?: number;
  smoothScrollDuration?: number; // Duration in ms for smooth scroll animation (default: 100, 0 = instant)

  // Internal: Ghostty WASM instance (optional, for test isolation)
  // If not provided, uses the module-level instance from init()
  ghostty?: Ghostty;
}

export interface ITerminalAddon {
  activate(terminal: ITerminalCore): void;
  dispose(): void;
}

export interface ITerminalCore {
  cols: number;
  rows: number;
  element?: HTMLElement;
  textarea?: HTMLTextAreaElement;
  readonly onRendererFailure: IEvent<RendererFailure>;
}

/**
 * Buffer range for selection coordinates
 */
export interface IBufferRange {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

/** Where a search stands: `total` matches, the selected one at `index` (0 the newest), null when none is selected. */
export interface SearchResults {
  /** True when history has caught up with the last output. New output can change it again. */
  readonly complete: boolean;
  readonly index: number | null;
  readonly total: number;
}

/**
 * Keyboard event with key and DOM event
 */
export interface IKeyEvent {
  key: string;
  domEvent: KeyboardEvent;
}

/**
 * Unicode version provider (xterm.js compatibility)
 */
export interface IUnicodeVersionProvider {
  readonly activeVersion: string;
}

// ============================================================================
// Buffer API Interfaces (xterm.js compatibility)
// ============================================================================

/**
 * Top-level buffer API namespace
 * Provides access to active, normal, and alternate screen buffers
 */
export interface IBufferNamespace {
  /** The currently active buffer (normal or alternate) */
  readonly active: IBuffer;
  /** The normal buffer (primary screen) */
  readonly normal: IBuffer;
  /** The alternate buffer (used by full-screen apps like vim) */
  readonly alternate: IBuffer;

  /** Event fired when buffer changes (normal ↔ alternate) */
  readonly onBufferChange: IEvent<IBuffer>;
}

/**
 * A terminal buffer (normal or alternate screen)
 */
export interface IBuffer {
  /** Buffer type: 'normal' or 'alternate' */
  readonly type: 'normal' | 'alternate';
  /** Cursor X position (0-indexed) */
  readonly cursorX: number;
  /** Cursor Y position (0-indexed, relative to viewport) */
  readonly cursorY: number;
  /** First visible buffer row, counted from the oldest retained row. Equals baseY at the live screen. */
  readonly viewportY: number;
  /** First live buffer row, equal to the retained history depth. Zero on the alternate screen. */
  readonly baseY: number;
  /** Total buffer length (rows + scrollback for normal, just rows for alternate) */
  readonly length: number;

  /**
   * Get a line from the buffer
   * @param y Line index (0 = top of scrollback for normal buffer)
   * @returns Line object or undefined if out of bounds
   */
  getLine(y: number): IBufferLine | undefined;

  /**
   * Get the null cell (used for empty/uninitialized cells)
   */
  getNullCell(): IBufferCell;
}

/**
 * A single line in the buffer
 */
export interface IBufferLine {
  /** Length of the line (in columns) */
  readonly length: number;
  /** Whether this line wraps to the next line */
  readonly isWrapped: boolean;
  /** Whether this line continues a soft wrap from the previous row. Both flags can be true. */
  readonly isWrapContinuation: boolean;

  /**
   * Get a cell from this line
   * @param x Column index (0-indexed)
   * @returns Cell object or undefined if out of bounds
   */
  getCell(x: number): IBufferCell | undefined;

  /**
   * Translate the line to a string
   * @param trimRight Whether to trim trailing whitespace (default: false)
   * @param startColumn Start column (default: 0)
   * @param endColumn End column (default: length)
   * @returns String representation of the line
   */
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}

/**
 * A single cell in the buffer
 */
export interface IBufferCell {
  /** Character(s) in this cell (may be empty, single char, or emoji) */
  getChars(): string;
  /** Unicode codepoint (0 for null cell) */
  getCode(): number;
  /** Character width (1 = normal, 2 = wide/emoji, 0 = combining) */
  getWidth(): number;

  /** Foreground color index (for palette colors) or -1 for RGB */
  getFgColorMode(): number;
  /** Background color index (for palette colors) or -1 for RGB */
  getBgColorMode(): number;
  /** Foreground RGB color (or 0 for default) */
  getFgColor(): number;
  /** Background RGB color (or 0 for default) */
  getBgColor(): number;

  /** Whether cell has bold style */
  isBold(): number;
  /** Whether cell has italic style */
  isItalic(): number;
  /** Whether cell has underline style */
  isUnderline(): number;
  /** Whether cell has strikethrough style */
  isStrikethrough(): number;
  /** Whether cell has blink style */
  isBlink(): number;
  /** Whether cell has inverse video style */
  isInverse(): number;
  /** Whether cell has invisible style */
  isInvisible(): number;
  /** Whether cell has faint/dim style */
  isFaint(): number;

  // Link detection support
  /** Get hyperlink ID for this cell (0 = no link) */
  getHyperlinkId(): number;
  /** Get the Unicode codepoint for this cell */
  getCodepoint(): number;
  /** Whether cell has dim/faint attribute (boolean version) */
  isDim(): boolean;
}
