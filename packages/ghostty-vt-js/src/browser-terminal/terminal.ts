// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/terminal.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: consumer call sites kept upstream-shaped (Terminal.getCursor/getLine/etc.) wired to new API; typed implicit-any link/err callbacks.

/**
 * Terminal - Main terminal emulator class
 *
 * Provides an xterm.js-compatible API wrapping Ghostty's WASM terminal emulator.
 *
 * Usage:
 * ```typescript
 * import { init, Terminal } from '@gkoreli/ghostty-vt-js/browser-terminal';
 *
 * await init();
 * const term = new Terminal();
 * term.open(document.getElementById('container'));
 * term.write('Hello, World!\n');
 * term.onData(data => console.log('User typed:', data));
 * ```
 */

import { BufferNamespace } from './buffer.ts';
import { EventEmitter } from './event-emitter.ts';
import {
  decideSynchronizedOutputFrameHold,
} from './frame-hold.ts';
import type { Ghostty, GhosttyCell, GhosttyTerminal } from './ghostty.ts';
import { VtModes, type RGB } from './types.ts';
import { getGhostty } from './index.ts';
import { InputHandler, type InputSource, type MouseTrackingConfig, type PointerPosition } from './input-handler.ts';
import { runsOnMac } from './keyboard.ts';
import { accumulateScroll, alternateScrollKeys, wheelPixels, wheelRoute, type WheelRoute } from '../domain/wheel.ts';
import { pinchFontSize } from '../domain/touch.ts';
import { ligatureSequences, NO_LIGATURES, PROGRAMMING_LIGATURES, type LigatureSequences } from '../domain/ligatures.ts';

const DEFAULT_LIGATURES = ligatureSequences(PROGRAMMING_LIGATURES);

/** The sequences a `ligatures` option names (ADR-036). */
function ligaturesOf(option: boolean | readonly string[] | undefined): LigatureSequences {
  if (option === false) return NO_LIGATURES;
  if (option === undefined || option === true) return DEFAULT_LIGATURES;
  return ligatureSequences(option);
}
import { nextCommand, NO_COMMAND, type Command, type CommandState, type ShellStep } from '../domain/shell.ts';
import { cursorAtPrompt, promptJump } from '../wasm/prompts.ts';
import { selectOutput } from '../wasm/selection.ts';
import { scrollbarPartAt, scrollbarShape, scrolledRowsAfterDrag, scrolledRowsAtTrack, type ScrollbarShape } from '../domain/scrollbar.ts';
import { DEFAULT_RENDERER_PREFERENCE } from './interfaces.ts';
import type {
  ITheme,
  IBufferNamespace,
  IBufferRange,
  SearchResults,
  IDisposable,
  IEvent,
  IKeyEvent,
  ITerminalAddon,
  ITerminalCore,
  ITerminalOptions,
  IUnicodeVersionProvider,
  RendererFailure,
  TerminalRendererPreference,
} from './interfaces.ts';
import { LinkDetector } from './link-detector.ts';
import { linkOpens } from './link-policy.ts';
import { OSC8LinkProvider } from './providers/osc8-link-provider.ts';
import { UrlRegexProvider } from './providers/url-regex-provider.ts';
import { DEFAULT_THEME, DEFAULT_FONT_FAMILY } from './renderer.ts';
import type { ITerminalRenderer } from './renderer-interface.ts';
import { createTerminalRenderer } from './gpu/create-renderer.ts';
import { TerminalSelection } from './selection.ts';
import { TerminalTouch } from './touch.ts';
import { CompositionView } from './composition.ts';
import { codepointWidth } from '../wasm/unicode.ts';
import { DEFAULT_GRAPHEME_WIDTH_METHOD, keepScrollback, measureText } from '../wasm/terminal.ts';
import { pasteIsSafe, pasteText, type PasteRequest } from '../wasm/paste.ts';
import { TerminalSearch, type SearchDirection } from '../wasm/search.ts';
import type { ILink, ILinkProvider } from './types.ts';
import { ptyString } from './encoding.ts';
import {
  measureCellWithCanvas,
  readHostContentBox,
  TerminalGeometry,
  type CellRect,
  type GridSize,
} from './geometry.ts';
import { installEffects, type InstalledEffects } from './vt/effects.ts';
import { colorSchemeOf, type TerminalSizeReport } from './vt/reports.ts';
import { focusReportOf, watchFocus } from './focus.ts';
import { ProgressIndicator, type TerminalProgress } from './vt/progress.ts';
import { decideClipboardWrite, systemClipboard } from './clipboard.ts';
import { GHOSTTY_DA_FEATURE_ANSI_COLOR, GHOSTTY_DA_FEATURE_CLIPBOARD } from '../wasm/abi.ts';
import { ScrollbarOverlay } from './scrollbar-overlay.ts';
import { ViewportScroller } from './viewport-scroller.ts';
import { WriteBuffer } from './write-buffer.ts';

/**
 * What the hidden textarea tells an on-screen keyboard (ADR-034 decision 6): a terminal's input is no prose, so no
 * corrections, capitals, spelling marks, dictionary suggestions or writing suggestions. `autocomplete="off"` is what
 * Chromium on Android turns into `TYPE_TEXT_FLAG_NO_SUGGESTIONS` (`ImeUtils.java`), the flag Termux's char-based input
 * also sets; `autocorrect="off"` keeps `TYPE_TEXT_FLAG_AUTO_CORRECT` off. `writingsuggestions` turns off Chrome's and
 * Safari's inline suggestions.
 */
const KEYBOARD_ATTRIBUTES = {
  autocomplete: 'off',
  autocorrect: 'off',
  autocapitalize: 'off',
  spellcheck: 'false',
  writingsuggestions: 'false',
} as const;

/** The element the renderer paints, out of the layout flow (the layout-isolation design). */
function createPaintCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.style.display = 'block';
  canvas.style.position = 'absolute';
  canvas.style.left = '0';
  canvas.style.top = '0';
  canvas.style.cursor = 'text';
  return canvas;
}

// ============================================================================
// Terminal Class
// ============================================================================

export class Terminal implements ITerminalCore {
  // Public properties (xterm.js compatibility)
  public cols: number;
  public rows: number;
  public element?: HTMLElement;
  public textarea?: HTMLTextAreaElement;

  // Buffer API (xterm.js compatibility)
  public readonly buffer: IBufferNamespace;

  // Unicode API (xterm.js compatibility)
  public readonly unicode: IUnicodeVersionProvider = {
    get activeVersion(): string {
      return '15.1'; // Ghostty supports Unicode 15.1
    },
  };

  // Options (public for xterm.js compatibility)
  public readonly options!: Required<ITerminalOptions>;

  // Components (created on open())
  private ghostty?: Ghostty;
  public wasmTerm?: GhosttyTerminal; // Made public for link providers
  /**
   * The paint backend, behind the {@link ITerminalRenderer} seam. Constructed
   * from the requested preference; `auto` is GPU-first with Canvas fallback.
   */
  public renderer?: ITerminalRenderer;
  private inputHandler?: InputHandler;
  /** The engine's selection, as pointers make and copy it (selection.ts, ADR-031). */
  private selection?: TerminalSelection;
  /** Touch: pans, flings, taps, long presses and pinches (touch.ts, ADR-034). */
  private touch?: TerminalTouch;
  /** The input method's composition: the textarea at the cursor and the preedit over it (ADR-032 decision 3). */
  private composition?: CompositionView;
  /** The find bar's search, made on first use and freed before its engine terminal (wasm/search.ts). */
  private search?: TerminalSearch;
  /** Stops the focus watch that sends focus reports (DEC 1004). */
  private stopFocusWatch?: () => void;
  private canvas?: HTMLCanvasElement;
  /** Library-owned root inside the consumer's host; the only element we style. */
  private root?: HTMLDivElement;

  // Link detection system
  private linkDetector?: LinkDetector;
  private currentHoveredLink?: ILink;
  private mouseMoveThrottleTimeout?: number;
  private pendingMouseMove?: MouseEvent;

  // Event emitters
  private dataEmitter = new EventEmitter<string>();
  private resizeEmitter = new EventEmitter<{ cols: number; rows: number }>();
  /** Fires when the measured host box yields a new grid PROPOSAL (not a decision). */
  private proposalEmitter = new EventEmitter<GridSize>();
  private bellEmitter = new EventEmitter<void>();
  private selectionChangeEmitter = new EventEmitter<void>();
  private selectionEndEmitter = new EventEmitter<void>();
  private searchResultsEmitter = new EventEmitter<SearchResults>();
  private keyEmitter = new EventEmitter<IKeyEvent>();
  private titleChangeEmitter = new EventEmitter<string>();
  private pwdChangeEmitter = new EventEmitter<string>();
  private scrollEmitter = new EventEmitter<number>();
  private renderEmitter = new EventEmitter<{ start: number; end: number }>();
  private cursorMoveEmitter = new EventEmitter<void>();
  private rendererFailureEmitter = new EventEmitter<RendererFailure>();
  private progressEmitter = new EventEmitter<TerminalProgress>();
  private shellStepEmitter = new EventEmitter<ShellStep>();
  private commandEndEmitter = new EventEmitter<Command>();
  /** The command the shell reported running, from its OSC 133 steps (`domain/shell.ts`). */
  private commandState: CommandState = NO_COMMAND;
  /** OSC 9;4 progress from the program, and Ghostty's 15 s timeout (vt/progress.ts). */
  private readonly progressIndicator = new ProgressIndicator((progress) => this.progressEmitter.fire(progress));
  // Public event accessors (xterm.js compatibility)
  public readonly onData: IEvent<string> = this.dataEmitter.event;
  public readonly onResize: IEvent<{ cols: number; rows: number }> = this.resizeEmitter.event;
  /**
   * A new grid PROPOSAL from measuring the host box (host resized, font
   * changed). Send it to whoever owns geometry; do NOT apply it locally — the
   * authority answers with a decision (the geometry-authority design).
   */
  public readonly onProposal: IEvent<GridSize> = this.proposalEmitter.event;
  public readonly onBell: IEvent<void> = this.bellEmitter.event;
  public readonly onSelectionChange: IEvent<void> = this.selectionChangeEmitter.event;
  /**
   * A person finished making a selection: the button was released, or the finger lifted, and a selection is there.
   * {@link onSelectionChange} fires at every step of a drag; this fires once, at the release, where Ghostty's app
   * copies on select (`src/Surface.zig`, the left button's release). Selections the page makes ({@link select},
   * {@link selectAll}, {@link selectLines}) don't fire it.
   */
  public readonly onSelectionEnd: IEvent<void> = this.selectionEndEmitter.event;
  /** A search's count and selected index, after each {@link findNext}, {@link findPrevious} and {@link clearSearch}. */
  public readonly onSearchResults: IEvent<SearchResults> = this.searchResultsEmitter.event;
  public readonly onKey: IEvent<IKeyEvent> = this.keyEmitter.event;
  public readonly onTitleChange: IEvent<string> = this.titleChangeEmitter.event;
  public readonly onPwdChange: IEvent<string> = this.pwdChangeEmitter.event;
  public readonly onScroll: IEvent<number> = this.scrollEmitter.event;
  public readonly onRender: IEvent<{ start: number; end: number }> = this.renderEmitter.event;
  public readonly onCursorMove: IEvent<void> = this.cursorMoveEmitter.event;
  /** Fires when the active backend cannot recover and the host should remount. */
  public readonly onRendererFailure: IEvent<RendererFailure> = this.rendererFailureEmitter.event;
  /**
   * The progress to show changed: the program sent OSC 9;4 (cargo, winget, agent CLIs), or 15 seconds passed without
   * a report and the progress is removed, as the Ghostty app does. `state: 'remove'` means show nothing.
   */
  public readonly onProgress: IEvent<TerminalProgress> = this.progressEmitter.event;
  /**
   * A step of a command, as the shell reports it with OSC 133 (shell integration, ADR-035): a prompt starts, input
   * starts, the command's output starts (with its command line, when the shell sends it), the command ends (with its
   * exit code, when it sends one). The engine has marked the screen when this fires.
   */
  public readonly onShellStep: IEvent<ShellStep> = this.shellStepEmitter.event;
  /** A command the shell ran ended: its command line, exit code and times (`Date.now()`), from its OSC 133 steps. */
  public readonly onCommandEnd: IEvent<Command> = this.commandEndEmitter.event;

  // Lifecycle state
  private isOpen = false;
  private isDisposed = false;
  private animationFrameId?: number;
  private synchronizedOutputHoldStartMs?: number;

  // Addons
  private addons: ITerminalAddon[] = [];

  // Phase 1: Custom event handlers
  private customKeyEventHandler?: (event: KeyboardEvent) => boolean;
  /** The delayed half of focus(), cancelled by blur() and dispose(). */
  private focusTimer?: ReturnType<typeof setTimeout>;

  // Title and pwd arrive via TITLE_CHANGED / PWD_CHANGED effect callbacks
  // (vt/effects.ts); these fields cache the last seen value so we emit only
  // on actual change.
  private currentTitle: string = '';
  private currentPwd: string = '';

  // Inbound write queue — ALL data entering the parser goes through this.
  // Owns the re-entrancy invariant: effect callbacks fire synchronously
  // inside `vt_write`, so a `write()` from any event handler must append,
  // never recurse into the parser. See write-buffer.ts for the full contract.
  // Restores and geometry decisions take their place between the writes they affect (ADR-027).
  private readonly writeBuffer = new WriteBuffer<string | Uint8Array | (() => void)>((data) =>
    typeof data === 'function' ? data() : this.writeInternal(data));

  /**
   * The geometry owner (the geometry-authority design) — sole source of cell metrics, the grid, and
   * the canvas box. Created in open(), once the host element exists.
   */
  private geometry?: TerminalGeometry;
  /** Observes the host box and emits geometry PROPOSALS (never decisions). */
  private hostObserver?: ResizeObserver;

  // Installed VT effect callbacks (WRITE_PTY/BELL/TITLE_CHANGED).
  // Set in open(), disposed in cleanupComponents() BEFORE wasmTerm.free()
  // — clearing registrations before the handle dies (vt/effects.ts contract).
  private effects?: InstalledEffects;

  // Phase 2: Viewport scrolling + scrollbar overlay (extracted modules —
  // see viewport-scroller.ts and scrollbar-overlay.ts for the semantics)
  private readonly scroller = new ViewportScroller({
    getScrollbackLength: () => this.getScrollbackLength(),
    getRows: () => this.rows,
    getSmoothScrollDuration: () => this.options.smoothScrollDuration ?? 100,
    onScroll: (y) => this.scrollEmitter.fire(y),
    showScrollbar: () => this.scrollbar.show(),
  });
  private readonly scrollbar = new ScrollbarOverlay({
    requestRender: (opacity) => {
      if (this.renderer && this.wasmTerm) {
        this.renderer.render(this.wasmTerm, false, this.viewportY, this, opacity);
      }
    },
  });
  private customWheelEventHandler?: (event: WheelEvent) => boolean;
  /** What wheel events bound for the program left under a cell, per axis (`accumulateScroll`). */
  private wheelPending = { x: 0, y: 0 };
  private lastCursorY: number = 0; // Track cursor position for onCursorMove

  // Scrollbar drag geometry (hit-testing needs canvas metrics, so it stays here)
  private scrollbarDragStart: number | null = null;
  private scrollbarDragStartViewportY: number = 0;

  constructor(options: ITerminalOptions = {}) {
    // Use provided Ghostty instance (for test isolation) or get module-level instance
    this.ghostty = options.ghostty ?? getGhostty();

    // Every option given, then the defaults (the engine instance is not an option to keep). Listing keys here dropped
    // any option the list forgot, as padding, lineHeight and macOptionIsMeta were.
    const { ghostty: _instance, ...given } = options;
    const baseOptions = {
      ...given,
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
      cursorBlink: options.cursorBlink ?? false,
      cursorStyle: options.cursorStyle ?? 'block',
      theme: options.theme ?? {},
      scrollback: options.scrollback ?? 10000,
      fontSize: options.fontSize ?? 15,
      fontFamily: options.fontFamily ?? DEFAULT_FONT_FAMILY,
      allowTransparency: options.allowTransparency ?? false,
      renderer: options.renderer ?? DEFAULT_RENDERER_PREFERENCE,
      rendererTiming: options.rendererTiming,
      convertEol: options.convertEol ?? false,
      disableStdin: options.disableStdin ?? false,
      smoothScrollDuration: options.smoothScrollDuration ?? 100, // Default: 100ms smooth scroll
      titleReport: options.titleReport ?? false,
      focusReport: options.focusReport ?? true,
      allowClipboardWrite: options.allowClipboardWrite,
      allowUnsafePaste: options.allowUnsafePaste,
      linkSchemes: options.linkSchemes,
    };

    // Wrap in Proxy to intercept runtime changes (xterm.js compatibility)
    (this.options as any) = new Proxy(baseOptions, {
      set: (target: any, prop: string, value: any) => {
        const oldValue = target[prop];
        target[prop] = value;

        // Apply runtime changes if terminal is open
        if (this.isOpen) {
          this.handleOptionChange(prop, value, oldValue);
        }

        return true;
      },
    });

    this.cols = this.options.cols;
    this.rows = this.options.rows;

    // Initialize buffer API
    this.buffer = new BufferNamespace(this);
  }

  // ==========================================================================
  // Option Change Handling (for mutable options)
  // ==========================================================================

  /**
   * Handle runtime option changes (called when options are modified after terminal is open)
   * This enables xterm.js compatibility where options can be changed at runtime
   */
  private handleOptionChange(key: string, newValue: any, oldValue: any): void {
    if (newValue === oldValue) return;

    switch (key) {
      case 'disableStdin':
        // Input handler already checks this.options.disableStdin dynamically
        // No action needed
        break;

      case 'cursorBlink':
      case 'cursorStyle':
        if (this.renderer) {
          this.renderer.setCursorStyle(this.options.cursorStyle);
          this.renderer.setCursorBlink(this.options.cursorBlink);
        }
        break;

      case 'theme':
        if (this.renderer) {
          console.warn('browser-terminal: theme changes after open() are not yet fully supported');
        }
        break;

      case 'fontSize':
        if (this.renderer) {
          this.renderer.setFontSize(this.options.fontSize);
          this.handleFontChange();
        }
        break;

      case 'fontFamily':
        if (this.renderer) {
          this.renderer.setFontFamily(this.options.fontFamily);
          this.handleFontChange();
        }
        break;

      case 'lineHeight':
        if (this.renderer) this.handleFontChange();
        break;

      case 'pinch':
        this.touch?.setPinch(this.options.pinch ?? 'font-size');
        break;

      case 'ligatures':
        this.renderer?.setLigatures(ligaturesOf(this.options.ligatures));
        break;

      case 'cols':
      case 'rows':
        // Redirect to resize method
        this.resize(this.options.cols, this.options.rows);
        break;
    }
  }

  /**
   * Handle font changes (fontSize or fontFamily)
   * Updates canvas size to match new font metrics and forces a full re-render
   */
  private handleFontChange(): void {
    // Metrics are owned by geometry; re-measure there and re-propose.
    if (this.geometry?.remeasure()) {
      this.proposalEmitter.fire(this.geometry.proposal);
    }
    if (!this.renderer || !this.wasmTerm || !this.canvas) return;

    // The cell changed size in pixels: the engine's size reports follow (mode 2048 hears it).
    this.wasmTerm.resize(this.cols, this.rows, this.cellPixels());


    // Resize the surface via the geometry owner. NOTHING else may touch
    // canvas.width/height: the grid×cell sizing that used to follow here was a
    // second authority — no dpr, no gutter fill — that overwrote the surface
    // with a blurry, grid-sized canvas whenever the font changed.
    this.renderer.resize(this.cols, this.rows);

    // Force full re-render with new font
    this.renderer.render(this.wasmTerm, true, this.viewportY, this);
  }

  /**
   * Parse a CSS color string to 0xRRGGBB format.
   * Returns 0 if the color is undefined or invalid.
   */
  private parseColorToHex(color?: string): number {
    if (!color) return 0;

    // Handle hex colors (#RGB, #RRGGBB)
    if (color.startsWith('#')) {
      let hex = color.slice(1);
      if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      }
      const value = Number.parseInt(hex, 16);
      return Number.isNaN(value) ? 0 : value;
    }

    // Handle rgb(r, g, b) format
    const match = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    if (match) {
      const r = Number.parseInt(match[1], 10);
      const g = Number.parseInt(match[2], 10);
      const b = Number.parseInt(match[3], 10);
      return (r << 16) | (g << 8) | b;
    }

    return 0;
  }

  /**
   * Apply this.options.theme to a freshly-created `wasmTerm`.
   *
   * In the upstream wrapper (ghostty-web) palette + default colors went into a
   * `GhosttyTerminalConfig` passed at construction. Our local ABI splits that
   * into separate setter calls (`setForegroundColor`, `setBackgroundColor`,
   * `setCursorColor`, `setPalette`) that map 1:1 to
   * `ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_*, ...)` from `terminal.h`.
   * This helper bridges the gap.
   */
  private applyThemeToWasm(): void {
    if (!this.wasmTerm) return;
    // The RESOLVED theme (user theme over DEFAULT_THEME), never the raw
    // option. The renderer resolves the same way, and both sides must hold the
    // same answer: the wasm terminal's built-in default background is black,
    // so skipping this push when no theme was passed left cells reporting
    // black while the renderer filled lines and gutter with the default
    // theme's #1e1e1e — a two-tone terminal (gray gutter, black grid).
    const theme: Required<ITheme> = { ...DEFAULT_THEME, ...this.options.theme };

    this.wasmTerm.setForegroundColor(this.parseColorToRgb(theme.foreground));
    this.wasmTerm.setBackgroundColor(this.parseColorToRgb(theme.background));
    this.wasmTerm.setCursorColor(this.parseColorToRgb(theme.cursor));

    // Build palette array — only set if at least one entry is defined.
    const themeKeys = [
      theme.black, theme.red, theme.green, theme.yellow,
      theme.blue, theme.magenta, theme.cyan, theme.white,
      theme.brightBlack, theme.brightRed, theme.brightGreen, theme.brightYellow,
      theme.brightBlue, theme.brightMagenta, theme.brightCyan, theme.brightWhite,
    ];
    if (themeKeys.some((c) => c !== undefined)) {
      const palette = new Array<RGB>(256);
      for (let i = 0; i < 256; i++) {
        const themeColor = i < 16 ? this.parseColorToRgb(themeKeys[i]) : null;
        palette[i] = themeColor ?? defaultIndexedColor(i);
      }
      this.wasmTerm.setPalette(palette);
    }
  }

  /**
   * Parse a CSS color string to `{r, g, b}` (0–255 channels). Returns `null` for
   * invalid input so callers can skip the corresponding setter.
   */
  private parseColorToRgb(color?: string): RGB | null {
    if (!color) return null;
    const hex = this.parseColorToHex(color);
    if (hex === 0 && !color.match(/^#0{3,6}$|^rgb\(0,\s*0,\s*0\)$/)) return null;
    return { r: (hex >> 16) & 0xff, g: (hex >> 8) & 0xff, b: hex & 0xff };
  }

  // ==========================================================================
  // Lifecycle Methods
  // ==========================================================================

  /**
   * Open terminal in a parent element
   *
   * Initializes all components and starts rendering.
   * Requires a pre-loaded Ghostty instance passed to the constructor.
   */
  open(parent: HTMLElement): void {
    if (this.isOpen) {
      throw new Error('Terminal is already open');
    }
    if (this.isDisposed) {
      throw new Error('Terminal has been disposed');
    }

    // Store parent element
    this.element = parent;
    this.isOpen = true;

    try {
      // Make parent focusable if it isn't already
      if (!parent.hasAttribute('tabindex')) {
        parent.setAttribute('tabindex', '0');
      }

      // Mark as contenteditable so browser extensions (Vimium, etc.) recognize
      // this as an input element and don't intercept keyboard events.
      parent.setAttribute('contenteditable', 'true');
      // Suppress the browser's native caret. `contenteditable` + focusable
      // makes engines paint a blinking caret inside the container — visible
      // noise, since the real cursor is drawn on the canvas by renderer.ts.
      // `caret-color` is the targeted fix: it kills the caret without
      // touching selection highlighting or extension compatibility.
      parent.style.caretColor = 'transparent';
      // Prevent actual content editing - we handle input ourselves
      parent.addEventListener('beforeinput', (e) => {
        if (e.target === parent) {
          e.preventDefault();
        }
      });

      // Add accessibility attributes for screen readers and extensions
      parent.setAttribute('role', 'textbox');
      parent.setAttribute('aria-label', 'Terminal input');
      parent.setAttribute('aria-multiline', 'true');

      // Create WASM terminal with current dimensions, then apply theme via setters.
      this.wasmTerm = this.ghostty!.createTerminal({
        cols: this.cols,
        rows: this.rows,
        maxScrollback: this.options.scrollback,
        graphemeWidthMethod: this.options.graphemeWidthMethod,
      });
      this.applyThemeToWasm();
      this.wasmTerm!.setTitleReport(this.options.titleReport);
      this.installTerminalEffects();

      // Build OUR subtree instead of styling the consumer's element (the
      // xterm.js pattern: the host is a read-only boundary; everything the
      // terminal needs styled is inside a root we create and own).
      //
      // INVARIANT (the layout-isolation design): the canvas is absolutely positioned inside the
      // root, OUT of the layout flow that the ResizeObserver measures. The
      // observer drives canvas sizing, so the canvas must never be able to
      // influence the measured size — an in-flow canvas turns any measurement
      // error (border arithmetic, stale styles, engine rounding) into a
      // self-sustaining feedback loop. Out of flow — and clipped by the
      // root's overflow — a mismeasured canvas is a one-frame cosmetic glitch
      // that cannot escape the host's bounds.
      //
      // The root fills the host's CONTENT box (in-flow, 100%×100%), has no
      // border or padding of its own, and is what the observer measures: the
      // border-vs-content arithmetic that plagued host measurement simply has
      // no inputs anymore.
      this.root = document.createElement('div');
      this.root.style.display = 'block';
      this.root.style.position = 'relative';
      this.root.style.width = '100%';
      this.root.style.height = '100%';
      this.root.style.overflow = 'hidden';
      parent.appendChild(this.root);

      this.canvas = createPaintCanvas();
      this.root.appendChild(this.canvas);

      // Create hidden textarea for keyboard input (must be inside parent for event bubbling)
      this.textarea = document.createElement('textarea');
      for (const [name, value] of Object.entries(KEYBOARD_ATTRIBUTES)) this.textarea.setAttribute(name, value);
      this.textarea.setAttribute('tabindex', '0'); // Allow focus for mobile keyboard
      this.textarea.setAttribute('aria-label', 'Terminal input');
      // Use clip-path to completely hide the textarea and its caret
      this.textarea.style.position = 'absolute';
      this.textarea.style.left = '0';
      this.textarea.style.top = '0';
      this.textarea.style.width = '1px';
      this.textarea.style.height = '1px';
      this.textarea.style.padding = '0';
      this.textarea.style.border = 'none';
      this.textarea.style.margin = '0';
      this.textarea.style.opacity = '0';
      this.textarea.style.clipPath = 'inset(50%)'; // Clip everything including caret
      this.textarea.style.overflow = 'hidden';
      this.textarea.style.whiteSpace = 'nowrap';
      this.textarea.style.resize = 'none';
      // Belt-and-braces: the clip-path above hides the textarea's caret in
      // Chromium, but some engines still paint a caret for a focused input
      // regardless of clipping.
      this.textarea.style.caretColor = 'transparent';
      this.root.appendChild(this.textarea);

      // Focus textarea on interaction - preventDefault before focus. Pointer listeners go on the root, not the canvas,
      // so a canvas replaced after a lost WebGL context (`fallBackToCanvas`) keeps them.
      const textarea = this.textarea;
      // A mouse press focuses the textarea; a finger's tap does in touch.ts (ADR-034 decision 3).
      this.root.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        textarea.focus();
      });

      // The geometry owner: measures the font, proposes a grid from the host
      // box, and computes the canvas box. Nothing else does any of the three.
      //
      // The measured element is OUR root (borderless, padding-free, fills the
      // host content box), and the value is a cached box PUSHED by the
      // ResizeObserver below — the observer's entry IS the content box, so
      // nothing re-derives it from getBoundingClientRect() arithmetic.
      // readHostContentBox() is used exactly once, for the initial
      // pre-observation read.
      const root = this.root;
      let hostBox = readHostContentBox(root)();
      if (hostBox.width === 0 || hostBox.height === 0) {
        // Not fatal — the ResizeObserver below will recover when the host
        // gains a size (dialog opening, tab becoming visible) — but a host
        // that STAYS 0×0 renders nothing, and the cause is always the same:
        // the consumer didn't size the element it handed to open().
        console.warn(
          '[ghostty-vt] Terminal host measures 0×0 — give the host element a size '
          + '(CSS height/width, flex, or grid track). The terminal fills its host; '
          + 'it does not invent a size.',
          { host: parent },
        );
      }
      this.geometry = new TerminalGeometry({
        // The font as it is at each measurement: fontSize, fontFamily and lineHeight may change after open(), by an
        // application or by a pinch, and the grid must be measured and proposed in the new one.
        measureCell: measureCellWithCanvas(() => ({
          fontSize: this.options.fontSize,
          fontFamily: this.options.fontFamily,
          lineHeight: this.options.lineHeight,
        })),
        readHostBox: () => hostBox,
        padding: this.options.padding,
      });
      // A standalone terminal is its own authority: adopt our proposal
      // explicitly. Hosted terminals (see ./react) overwrite this the moment
      // the server's decision arrives — `applyGeometry`.
      this.geometry.applyDecision({ cols: this.cols, rows: this.rows });
      // The engine keeps one cell's pixels for size reports (XTWINOPS, mode 2048).
      this.wasmTerm!.resize(this.cols, this.rows, this.cellPixels());

      // Create the requested backend behind the renderer seam. Auto is
      // GPU-first with synchronous Canvas fallback before the canvas is
      // claimed by WebGL2.
      this.renderer = this.createRenderer(this.canvas, this.options.renderer ?? DEFAULT_RENDERER_PREFERENCE);

      this.renderer.resize(this.cols, this.rows);

      // Observe the host and emit PROPOSALS. The terminal never resizes itself
      // from an observation — that is the authority's call (the geometry-authority design).
      //
      // Measurement source: the observer ENTRY. `contentBoxSize` is the exact
      // quantity the geometry needs (borders and padding excluded by the
      // browser), delivered with the notification — no getBoundingClientRect /
      // getComputedStyle re-derivation, so there is no arithmetic to get wrong.
      //
      // Scheduling: the reaction is deferred one animation frame. An observer
      // callback runs mid layout pass; writing canvas styles during delivery
      // makes the browser report "ResizeObserver loop completed with
      // undelivered notifications" even for converging one-shot changes (a
      // dialog animating open). Deferred, layout settles cleanly within each
      // observation cycle, and multiple observations per frame coalesce.
      //
      // Defense-in-depth: the canvas is out of the layout flow (see above), so
      // no reaction here can change the host's size. If a future regression
      // reintroduces a feedback path, the breaker below turns "the terminal
      // grows forever" into a loud one-time diagnostic.
      let hostResizeFrame: number | undefined;
      let growthStreak = 0;
      let breakerTripped = false;
      this.hostObserver = new ResizeObserver((entries) => {
        const box = entries[entries.length - 1]?.contentBoxSize?.[0];
        const next = box
          ? { width: box.inlineSize, height: box.blockSize }
          : readHostContentBox(root)(); // older-engine fallback

        // Divergence breaker: sustained monotonic growth across many
        // consecutive observations is the signature of a layout feedback
        // loop, not of a user resize (which settles). Should be dead code —
        // report it, stop reacting, keep the terminal usable at its size.
        growthStreak = next.height > hostBox.height ? growthStreak + 1 : 0;
        hostBox = next;
        if (growthStreak >= 20) {
          if (!breakerTripped) {
            breakerTripped = true;
            console.error(
              '[ghostty-vt] host resize feedback loop detected — suspending resize reactions.',
              { host: next, canvas: { w: this.canvas?.style.width, h: this.canvas?.style.height } },
            );
          }
          return;
        }
        breakerTripped = false;

        if (hostResizeFrame !== undefined) return;
        hostResizeFrame = requestAnimationFrame(() => {
          hostResizeFrame = undefined;
          if (!this.geometry || this.isDisposed) return;
          // The paint surface follows every host-box change even when the same
          // decided grid still fits. This does not adopt a local grid proposal;
          // it only lets the renderer reread canvasBox() from the authority.
          this.renderer?.resize(this.cols, this.rows);
          if (this.geometry.reproposal()) {
            this.proposalEmitter.fire(this.geometry.proposal);
          }
        });
      });
      this.hostObserver.observe(root);

      // Create mouse tracking configuration
      const mouseConfig: MouseTrackingConfig = {
        hasMouseTracking: () => this.wasmTerm?.hasMouseTracking() ?? false,
        // Live handle getter (not a captured reference): reset() recreates
        // the wasm terminal, and the encoder must sync against the current one.
        getTerminalHandle: () => this.wasmTerm?.handle,
        getCellDimensions: () => ({
          width: this.renderer!.charWidth,
          height: this.renderer!.charHeight,
        }),
        // The VT mouse protocol wants coordinates in GRID space (pixel
        // reporting is relative to cell (0,0), and screen size is the grid's
        // size). The canvas surface is larger than the grid — it covers the
        // whole pane with the grid inset within it — so both closures answer
        // from the geometry authority rather than the canvas rect alone. The
        // input handler stays a pipe: it never learns where the grid sits.
        gridPoint: (clientX, clientY) => {
          const point = this.surfacePoint(clientX, clientY);
          const box = this.geometry!.canvasBox();
          return { x: point.x - box.gridOriginX, y: point.y - box.gridOriginY };
        },
        getScreenSize: () => {
          const box = this.geometry!.canvasBox();
          return { width: box.gridCssWidth, height: box.gridCssHeight };
        },
      };

      // Create input handler
      const mac = runsOnMac(globalThis.navigator);
      this.inputHandler = new InputHandler(this.ghostty!, parent, {
        onData: (data: string, source: InputSource) => this.sendInput(data, source),
        terminal: () => this.wasmTerm ?? null,
        platform: () => ({ mac, macOptionIsMeta: this.options.macOptionIsMeta ?? false }),
        onKey: (keyEvent: IKeyEvent) => this.keyEmitter.fire(keyEvent),
        customKeyEventHandler: this.customKeyEventHandler,
        // Every paste the browser delivers goes through the engine (wasm/paste.ts).
        onPaste: (text: string) => this.pasteFrom(text, 'clipboard'),
        inputElement: this.textarea,
        mouse: mouseConfig,
        // Ghostty clears the selection when a preedit starts, changes or ends (`preeditCallback`, `src/Surface.zig`).
        onComposition: (text) => {
          if (text || this.composition?.composing) this.selection?.select(null);
          this.composition?.compose(text);
        },
        // Ghostty's jump_to_prompt keybinds, on the primary screen; on the alternate screen the key is the program's.
        onBoundAction: (bound) => {
          if (!this.wasmTerm || this.wasmTerm.isAlternateScreen()) return false;
          this.scrollToPrompt(bound.delta);
          return true;
        },
      });
      if (this.textarea) {
        this.composition = new CompositionView(this.root!, this.textarea, {
          cursorCell: () => {
            const term = this.wasmTerm;
            if (!term) return null;
            const cursor = term.getCursor();
            // Rows scrolled back push the screen down by whole rows (the renderers floor viewportY).
            const row = cursor.y + Math.floor(this.viewportY);
            return row < this.rows ? { x: Math.min(cursor.x, this.cols - 1), y: row } : null;
          },
          grid: () => {
            const box = this.geometry!.canvasBox();
            const { width, height } = this.geometry!.metrics;
            return { originX: box.gridOriginX, originY: box.gridOriginY, cellWidth: width, cellHeight: height, columns: this.cols };
          },
          font: () => ({ family: this.options.fontFamily ?? DEFAULT_FONT_FAMILY, size: this.options.fontSize ?? 15 }),
          colors: () => {
            const { foreground, background } = this.wasmTerm!.getColors();
            return { foreground: `rgb(${foreground.r} ${foreground.g} ${foreground.b})`, background: `rgb(${background.r} ${background.g} ${background.b})` };
          },
          codepointWidth: (codepoint) => codepointWidth(this.ghostty!.exports, codepoint),
        });
      }

      // The selection: pointers make it, the engine holds it, the renderer reads it each frame.
      this.selection = new TerminalSelection(
        {
          exports: this.ghostty!.exports,
          terminal: () => this.wasmTerm?.handle ?? null,
          layout: () => {
            const box = this.geometry!.canvasBox();
            const { width, height } = this.geometry!.metrics;
            return { originX: box.gridOriginX, originY: box.gridOriginY, cellWidth: width, cellHeight: height, columns: this.cols, rows: this.rows, topRow: this.topRow() };
          },
          programTracksMouse: () => this.wasmTerm?.hasMouseTracking() ?? false,
          surfacePoint: (clientX, clientY) => this.surfacePoint(clientX, clientY),
          claimedElsewhere: (cssX, cssY) => this.onScrollbar(cssX, cssY),
          scrollRows: (rows) => this.scroller.scrollLines(rows),
        },
        { surface: this.root, textarea: this.textarea, container: parent },
        { change: () => this.selectionChangeEmitter.fire(), end: () => this.selectionEndEmitter.fire() },
      );
      this.renderer.setSelectionSource(this.selection);

      // Touch: a finger scrolls, taps, selects and zooms by the platforms' gestures, on the wheel's routes (ADR-034).
      const noKeys = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
      this.touch = new TerminalTouch(this.root, {
        scrollRoute: () => this.scrollRoute() ?? 'viewport',
        scroll: (pixels, clientX, clientY) => this.scrollAsWheel(pixels * this.surfaceScale(), 0, { clientX, clientY, ...noKeys }, false),
        flingLimit: (route) => (route === 'viewport' ? Infinity : ((this.rows / 2) * this.geometry!.metrics.height) / this.surfaceScale()),
        tap: (clientX, clientY) => {
          this.selection?.select(null);
          if (this.wasmTerm?.hasMouseTracking()) this.inputHandler?.reportClick({ clientX, clientY, ...noKeys });
          this.textarea?.focus();
        },
        selection: this.selection,
        zoom: (steps) => {
          const size = this.options.fontSize ?? 15;
          const next = pinchFontSize(size, steps);
          if (next !== size) this.options.fontSize = next;
        },
      }, this.options.pinch ?? 'font-size');

      // Initialize link detection system
      this.linkDetector = new LinkDetector(this);

      // Register link providers
      // OSC8 first (explicit hyperlinks take precedence)
      this.linkDetector.registerProvider(new OSC8LinkProvider(this));
      // URL regex second (fallback for plain text URLs)
      this.linkDetector.registerProvider(new UrlRegexProvider(this));

      // Setup mouse event handling for links and scrollbar
      // Capture phase, so a scrollbar press is the scrollbar's
      parent.addEventListener('mousedown', this.handleMouseDown, { capture: true });
      parent.addEventListener('mousemove', this.handleMouseMove);
      parent.addEventListener('mouseleave', this.handleMouseLeave);
      parent.addEventListener('click', this.handleClick);

      // Setup document-level mouseup for scrollbar drag (so drag works even outside canvas)
      document.addEventListener('mouseup', this.handleMouseUp);

      // Setup wheel event handling for scrolling (Phase 2)
      // Use capture phase to ensure we get the event before browser scrolling
      parent.addEventListener('wheel', this.handleWheel, { passive: false, capture: true });

      // Render initial blank screen (force full redraw)
      this.renderer.render(this.wasmTerm, true, this.viewportY, this, this.scrollbar.opacity);

      // Start render loop
      this.startRenderLoop();

      // Focus reporting (DEC 1004): a program that asked hears when the
      // terminal gains or loses focus, as CSI I and CSI O on its input,
      // unless the page turned focus reports off (focus.ts, focusReportOf).
      this.stopFocusWatch = watchFocus(parent, (focused) => {
        const term = this.wasmTerm;
        if (!term) return;
        const report = focusReportOf((next) => term.focusReport(next), focused, this.options);
        if (report) this.dataEmitter.fire(report);
      });

      // The page decides where the keyboard focus goes; open() takes it only when asked (autoFocus: true).
      if (this.options.autoFocus === true) this.focus();
    } catch (error) {
      // Clean up on error
      this.isOpen = false;
      this.cleanupComponents();
      throw new Error(`Failed to open terminal: ${error}`);
    }
  }

  /**
   * Write data to terminal.
   *
   * Asynchronous by contract (xterm.js-compatible): the data is enqueued and
   * parsed from a scheduled task, and `callback` fires once *this chunk* has
   * been parsed. This queue is what makes calling `write()` from inside an
   * event handler (`onData`, `onBell`, ...) safe — handlers can fire while
   * the parser is mid-write (see vt/effects.ts), and a direct write would
   * re-enter it. Never bypass the buffer with `wasmTerm.write()` outside
   * `writeInternal`.
   */
  write(data: string | Uint8Array, callback?: () => void): void {
    this.assertOpen();

    // Handle convertEol option
    if (this.options.convertEol && typeof data === 'string') {
      data = data.replace(/\n/g, '\r\n');
    }

    this.writeBuffer.write(data, callback);
  }

  /**
   * Show the terminal a snapshot holds (`TerminalScreen.snapshot`, `attached.snapshot`): its screen, scrollback,
   * modes, cursor, saved cursor, character sets, colors and any escape sequence a write left unfinished, exactly
   * (ADR-032 decision 4). It takes effect in order with `write`: what was written before parses first and is
   * replaced, what is written after lands on the restored terminal. This terminal keeps its own size, scrollback
   * limit, theme and options.
   *
   * Only a snapshot from the same libghostty-vt version restores ({@link engineVersion}). One that does not decode
   * leaves the terminal as it was and is reported on the console.
   */
  restore(snapshot: Uint8Array, callback?: () => void): void {
    this.assertOpen();
    this.writeBuffer.write(() => this.restoreFrom(snapshot), callback);
  }

  /** @internal Show an attached session's replay or snapshot before the next live output can change it. */
  showAttachment(data: string | Uint8Array, onAttach?: () => void): void {
    this.assertOpen();
    const ready = () => {
      if (this.isDisposed) return;
      // The public buffer reads the last rendered frame. Paint this one just as open() paints its initial screen.
      this.renderer!.render(this.wasmTerm!, true, this.viewportY, this, this.scrollbar.opacity);
      onAttach?.();
    };
    if (typeof data === 'string') this.write(data, ready);
    else this.writeBuffer.write(() => {
      if (this.restoreFrom(data)) ready();
    });
  }

  /** The libghostty-vt version this terminal runs, such as `1.0.2`: the one whose snapshots it restores. */
  get engineVersion(): string {
    return (this.ghostty ?? getGhostty()).version;
  }

  /**
   * The paint backend for `canvas` (ADR-028). Under `auto`, a WebGL context the browser takes is replaced by Canvas at
   * once (`fallBackToCanvas`, ADR-032 decision 5); under `gpu` the renderer waits for it to come back and fails to the
   * page after `WEBGL2_CONTEXT_LOSS_TIMEOUT_MS` (`onRendererFailure`).
   */
  private createRenderer(canvas: HTMLCanvasElement, preference: TerminalRendererPreference): ITerminalRenderer {
    return createTerminalRenderer(canvas, {
      geometry: this.geometry!,
      fontSize: this.options.fontSize,
      fontFamily: this.options.fontFamily,
      cursorStyle: this.options.cursorStyle,
      cursorBlink: this.options.cursorBlink,
      theme: this.options.theme,
      onBackendFailure: (failure) => this.rendererFailureEmitter.fire(failure),
      onContextLost: preference === 'auto' ? () => this.fallBackToCanvas() : undefined,
      ligatures: ligaturesOf(this.options.ligatures),
    }, preference);
  }

  /**
   * Go on drawing with Canvas after the browser took the WebGL context, as Chromium does to the oldest contexts past
   * its limit (twenty terminals on a page lost four): the terminal stays visible, where waiting for a restoration left it blank and then asked the
   * page to remount it. A canvas that held a WebGL context cannot give a 2D one, so a new one takes its place; every
   * pointer listener is on the root, and the renderer is the only thing that held the old canvas.
   */
  private fallBackToCanvas(): void {
    if (this.isDisposed || !this.canvas || !this.renderer || this.renderer.backend === 'canvas') return;
    console.warn('[ghostty-vt] The browser took the WebGL2 context; this terminal goes on with the Canvas renderer.');
    const next = createPaintCanvas();
    next.style.cursor = this.canvas.style.cursor;
    this.renderer.dispose();
    this.canvas.replaceWith(next);
    this.canvas = next;
    this.renderer = this.createRenderer(next, 'canvas');
    if (this.selection) this.renderer.setSelectionSource(this.selection);
    this.renderer.resize(this.cols, this.rows);
    if (this.wasmTerm) this.renderer.render(this.wasmTerm, true, this.viewportY, this, this.scrollbar.opacity);
  }

  /** Replace the engine terminal from the write queue. A bad snapshot leaves the current screen in place. */
  private restoreFrom(snapshot: Uint8Array): boolean {
    let restored: GhosttyTerminal;
    try {
      // Decode first: a snapshot that does not decode leaves this terminal as it was.
      restored = this.ghostty!.restoreTerminal(snapshot).terminal;
    } catch (error) {
      console.error('browser-terminal: the snapshot did not restore', error);
      return false;
    }
    this.effects?.dispose();
    this.effects = undefined;
    this.selection?.detachTerminal();
    this.clearSearch();
    this.wasmTerm?.free();
    this.wasmTerm = restored;
    // The snapshot brings the limits, theme and options of the terminal that made it; this one keeps its own.
    keepScrollback(this.ghostty!.exports, restored.handle, this.options.scrollback ?? 10000);
    // This terminal's width method becomes the reset default; the mode itself stays as the program left it.
    const graphemes = restored.getMode(VtModes.GRAPHEME_CLUSTER);
    measureText(this.ghostty!.exports, restored.handle, this.options.graphemeWidthMethod ?? DEFAULT_GRAPHEME_WIDTH_METHOD);
    restored.setMode(VtModes.GRAPHEME_CLUSTER, graphemes);
    this.applyThemeToWasm();
    restored.setTitleReport(this.options.titleReport);
    restored.resize(this.cols, this.rows, this.cellPixels());
    this.installTerminalEffects();
    this.scroller.scrollToBottom();
    this.renderer!.clear();
    this.progressIndicator.clear();
    this.linkDetector?.invalidateCache();
    const title = restored.getTitle();
    if (title !== this.currentTitle) {
      this.currentTitle = title;
      this.titleChangeEmitter.fire(title);
    }
    return true;
  }

  /**
   * The geometry owner, for collaborators that need pixel→cell mapping
   * (selection, link hover). ONE authority for where cells sit on the surface;
   * nobody else may divide pixels by cell size.
   */
  get geometryAuthority(): TerminalGeometry {
    if (!this.geometry) {
      throw new Error('Terminal.geometryAuthority before open() — no geometry exists yet');
    }
    return this.geometry;
  }

  /**
   * Install VT effect callbacks on the current `wasmTerm` handle.
   *
   * Called from `open()` and re-called from `reset()` (which recreates the
   * WASM terminal — effects are bound to the handle, not the JS object).
   * Full callback contract: vt/effects.ts. The handlers below respect it:
   * each only fires an emitter or does a cheap getter read, and none can
   * re-enter the parser — writes issued by listeners land in the
   * WriteBuffer, not on this stack.
   */
  private installTerminalEffects(): void {
    this.commandState = NO_COMMAND;
    this.effects = installEffects(this.ghostty!.exports, this.wasmTerm!.handle, {
      // Query responses (DSR / DA / ...) → the PTY, through the same channel
      // as keystrokes. Mirrors xterm.js (`CoreService.triggerDataEvent`) and
      // Ghostty's own reference embedder (`example/c-vt-effects` forwards to
      // the pty fd). The consumer ships this to the process; whatever the
      // process prints returns later as ordinary input — the loop never
      // closes synchronously. Bytes are decoded latin1 (byte == charCode),
      // matching how xterm.js represents PTY-bound bytes in `onData` strings.
      onWritePty: (bytes) => {
        this.dataEmitter.fire(ptyString(bytes));
      },
      // Real BEL from the parser — replaces the old input byte-sniff, which
      // false-positived on 0x07 inside OSC payloads (BEL doubles as an OSC
      // terminator) and missed nothing else of value.
      onBell: () => {
        this.bellEmitter.fire();
      },
      // The engine doesn't pass the new title — read it via the official
      // getter (a read, not a parse: safe inside the callback; Ghostty's own
      // example does the same). The string is borrowed; getTitle() copies.
      onTitleChanged: () => {
        const title = this.wasmTerm!.getTitle();
        if (title !== this.currentTitle) {
          this.currentTitle = title;
          this.titleChangeEmitter.fire(title);
        }
      },
      // OSC 7 / 9;9 / 1337 pwd reports — same read-on-signal shape as title.
      // Fires with "" when the shell clears the pwd. Raw file:// URI.
      onPwdChanged: () => {
        const pwd = this.wasmTerm!.getPwd();
        if (pwd !== this.currentPwd) {
          this.currentPwd = pwd;
          this.pwdChangeEmitter.fire(pwd);
        }
      },
      // XTWINOPS size queries (CSI 14/16/18/19 t) and mode 2048's first report: the grid, and one cell in pixels.
      reportSize: (): TerminalSizeReport => {
        const cell = this.cellPixels();
        return { rows: this.rows, columns: this.cols, cellWidth: cell.width, cellHeight: cell.height };
      },
      // CSI ? 996 n: dark or light, from the background the theme resolves to.
      reportColorScheme: () =>
        colorSchemeOf(this.parseColorToRgb({ ...DEFAULT_THEME, ...this.options.theme }.background) ?? this.parseColorToRgb(DEFAULT_THEME.background)!),
      // OSC 9;4. The indicator decides what shows and tells onProgress when that changes.
      onProgressReport: (progress) => this.progressIndicator.report(progress),
      // OSC 52 / OSC 1337 Copy / OSC 5522: the page decides (ITerminalOptions.allowClipboardWrite, clipboard.ts).
      onClipboardWrite: (write) => decideClipboardWrite(write, this.options.allowClipboardWrite, systemClipboard()),
      // DA1 says the terminal has a clipboard (52) only while a write can be allowed; otherwise the engine's answer.
      reportDeviceFeatures: () =>
        this.options.allowClipboardWrite !== undefined && systemClipboard() ? [GHOSTTY_DA_FEATURE_ANSI_COLOR, GHOSTTY_DA_FEATURE_CLIPBOARD] : null,
      // OSC 133: the step, then the command it ended (domain/shell.ts).
      onShellStep: (step) => {
        this.shellStepEmitter.fire(step);
        const { state, ended } = nextCommand(this.commandState, step, Date.now());
        this.commandState = state;
        if (ended) this.commandEndEmitter.fire(ended);
      },
    });
  }

  /** One cell in device pixels, as the engine's size reports give it (0 before the cell is measured). */
  private cellPixels(): { width: number; height: number } {
    if (!this.geometry) return { width: 0, height: 0 };
    const { width, height } = this.geometry.metrics;
    const ratio = this.geometry.devicePixelRatio;
    return { width: Math.round(width * ratio), height: Math.round(height * ratio) };
  }

  /**
   * Parse one chunk. Runs only from the WriteBuffer drain loop — never on a
   * caller's stack. Effect callbacks (onData for query responses, onBell,
   * onTitleChange) fire synchronously from inside `wasmTerm.write()` below.
   */
  private writeInternal(data: string | Uint8Array): void {
    // Note: We intentionally do NOT clear selection on write - most modern terminals
    // preserve selection when new data arrives. Selection is cleared by user actions
    // like clicking or typing, not by incoming data.

    // Capture scrollback length before the write so we can preserve the user's
    // viewport position if they're reading history. See coder/ghostty-web#150 —
    // the upstream code unconditionally called `scrollToBottom()` on every write,
    // which yanked the viewport away from whatever the user was reading.
    const scrolledUp = this.scroller.scrolledUp;
    const savedScrollback = scrolledUp ? this.getScrollbackLength() : 0;

    // Write directly to WASM terminal (handles VT parsing internally).
    // Title, pwd, and bell all arrive as effect callbacks fired synchronously
    // from inside this call — see the installEffects() wiring in
    // installTerminalEffects(). Nothing is polled here anymore.
    this.wasmTerm!.write(data);

    // Invalidate link cache (content changed)
    this.linkDetector?.invalidateCache();

    // Anchor viewport to whatever the user is reading. If new lines pushed into
    // scrollback while we were scrolled up, shift `viewportY` by the same delta
    // so the on-screen content stays visually stable. If a smooth-scroll
    // animation is in flight, shift its target/start anchor too — otherwise the
    // animation would unwind the correction and snap back to the bottom.
    if (scrolledUp) {
      const delta = this.getScrollbackLength() - savedScrollback;
      this.scroller.shiftAnchor(delta);
    }

    // Per-chunk callbacks are fired by the WriteBuffer after this returns —
    // "parsed" is the contract (xterm.js semantics), not "painted". Rendering
    // happens on the next animation frame via the render loop's dirty tracking.
  }

  /**
   * Write data with newline
   */
  writeln(data: string | Uint8Array, callback?: () => void): void {
    if (typeof data === 'string') {
      this.write(data + '\r\n', callback);
    } else {
      // Append \r\n to Uint8Array
      const newData = new Uint8Array(data.length + 2);
      newData.set(data);
      newData[data.length] = 0x0d; // \r
      newData[data.length + 1] = 0x0a; // \n
      this.write(newData, callback);
    }
  }

  /**
   * Paste text, as the person's paste: the engine decides it from the terminal's modes (`ghostty_terminal_paste`,
   * wasm/paste.ts). Unsafe control bytes become spaces, mode 2004 brackets the text, and newlines become carriage
   * returns without it. Text that could run commands is pasted only when {@link ITerminalOptions.allowUnsafePaste}
   * allows it; {@link isPasteSafe} tells beforehand.
   */
  paste(data: string): void {
    this.assertOpen();
    this.pasteFrom(data, 'clipboard');
  }

  /**
   * Whether `data` is safe to paste whatever the terminal's modes (`ghostty_paste_is_safe`, `paste.h`): false when
   * it holds a newline or the bracket terminator `ESC[201~`.
   */
  isPasteSafe(data: string): boolean {
    return pasteIsSafe(this.ghostty!.exports, data);
  }

  /**
   * Input for the pty from the person: keys, text, mouse reports, the wheel's cursor keys. Nothing when stdin is
   * disabled. Typing clears the selection, as Ghostty's `selection-clear-on-typing` does by default; a mouse report
   * does not (`keyCallback` in Ghostty's `src/Surface.zig`).
   */
  private sendInput(data: string, source: InputSource): void {
    if (this.options.disableStdin) return;
    if (source === 'keyboard') this.selection?.select(null);
    this.dataEmitter.fire(data);
  }

  /** Every paste, from the API or the browser: through the engine, and to the page's consent when it is refused. */
  private pasteFrom(text: string, source: PasteRequest['source']): void {
    const term = this.wasmTerm;
    if (this.options.disableStdin || !this.ghostty || !term) return;
    const exports = this.ghostty.exports;
    if (pasteText(exports, term.handle, { text, source, allowUnsafe: false }) !== 'refused') return;
    const allow = this.options.allowUnsafePaste;
    if (allow === undefined) {
      console.warn('browser-terminal: paste refused, it could run commands; set allowUnsafePaste to ask the person');
      return;
    }
    const confirmed = (allowed: boolean): void => {
      // The person may answer after a reset or dispose: paste only into the terminal they were asked about.
      if (allowed && this.wasmTerm === term && !this.options.disableStdin) pasteText(exports, term.handle, { text, source, allowUnsafe: true });
    };
    const answer = allow(text);
    if (typeof answer === 'boolean') confirmed(answer);
    else answer.then(confirmed, () => confirmed(false));
  }

  /**
   * Input data into terminal (as if typed by user)
   *
   * @param data - Data to input
   * @param wasUserInput - If true, triggers onData event (default: false for compat with some apps)
   */
  input(data: string, wasUserInput: boolean = false): void {
    this.assertOpen();

    // Don't input if stdin is disabled
    if (this.options.disableStdin) {
      return;
    }

    if (wasUserInput) {
      // Trigger onData event as if user typed it
      this.dataEmitter.fire(data);
    } else {
      // Just write to terminal without triggering onData
      this.write(data);
    }
  }

  /**
   * Adopt an authoritative grid decided elsewhere (the session host). This is
   * the ONLY correct way for a hosted terminal to change size: it applies the
   * decision to the geometry owner, the WASM terminal, and the canvas in one
   * step. Local measurements are proposals and never take this path.
   */
  applyGeometry(decided: GridSize): void {
    this.resize(decided.cols, decided.rows);
  }

  /** The grid the measured host box can hold — a proposal, not the truth. */
  get proposal(): GridSize {
    if (!this.geometry) return { cols: this.cols, rows: this.rows };
    return this.geometry.proposal;
  }

  /** Unused host space (CSS px) below/right of the grid. Always sub-cell. */
  get remainder(): { width: number; height: number } {
    return this.geometry?.remainder() ?? { width: 0, height: 0 };
  }

  /** Resize immediately when idle, otherwise in order with writes, restores and earlier resizes. */
  resize(cols: number, rows: number): void {
    this.assertOpen();
    if (this.writeBuffer.idle) this.resizeInternal(cols, rows);
    else this.writeBuffer.write(() => this.resizeInternal(cols, rows));
  }

  private resizeInternal(cols: number, rows: number): void {
    // Compare only when the decision takes effect. An earlier queued resize can change the grid.
    if (cols === this.cols && rows === this.rows) {
      return; // No change
    }

    // Cancel render loop before resize to prevent accessing detached TypedArray
    // views while WASM reallocates buffers. We restart it after resize completes.
    // This avoids the background-tab regression of using an isResizing flag
    // cleared via requestAnimationFrame (rAF is throttled/paused in background tabs).
    this.cancelRenderLoop();

    try {
      // Update dimensions
      this.cols = cols;
      this.rows = rows;

      // Resize WASM terminal (may reallocate buffers, invalidating TypedArray views)
      // With one cell's pixels: the engine answers size queries from them, and sends a program that set mode 2048
      // the new size itself.
      this.wasmTerm!.resize(cols, rows, this.cellPixels());

      // Adopt the new grid in the geometry owner FIRST — the renderer reads the
      // canvas box from it. (Previously this method re-derived canvas.width
      // itself, without devicePixelRatio, fighting the renderer for ownership.)
      this.geometry!.applyDecision({ cols, rows });
      this.renderer!.resize(cols, rows);

      // Fire resize event
      this.resizeEmitter.fire({ cols, rows });

      // Force full render
      this.renderer!.render(this.wasmTerm!, true, this.viewportY, this);
    } catch (e) {
      console.error('Terminal resize failed:', e);
    }

    // Restart render loop (writes issued during resize sat in the WriteBuffer
    // and drain on their own schedule)
    this.startRenderLoop();
  }

  /**
   * Clear terminal screen
   */
  clear(): void {
    this.assertOpen();
    // Send ANSI clear screen and cursor home sequences
    this.wasmTerm!.write('\x1b[2J\x1b[H');
  }

  /**
   * Reset terminal state
   */
  reset(): void {
    this.assertOpen();

    // Free old WASM terminal and create new one. Effects are bound to the
    // handle: dispose FIRST (clears registrations + recycles table slots —
    // vt/effects.ts contract), then re-install on the new handle below.
    this.effects?.dispose();
    this.effects = undefined;
    // The selection's gesture and the search hold state in the old terminal.
    this.selection?.detachTerminal();
    this.clearSearch();
    if (this.wasmTerm) {
      this.wasmTerm.free();
    }
    this.wasmTerm = this.ghostty!.createTerminal({
      cols: this.cols,
      rows: this.rows,
      maxScrollback: this.options.scrollback,
      graphemeWidthMethod: this.options.graphemeWidthMethod,
    });
    this.applyThemeToWasm();
    this.wasmTerm!.setTitleReport(this.options.titleReport);
    this.wasmTerm!.resize(this.cols, this.rows, this.cellPixels());
    this.installTerminalEffects();

    // Clear renderer
    this.renderer!.clear();

    // Reset title
    this.currentTitle = '';

    // A new terminal shows no progress until its program reports some.
    this.progressIndicator.clear();
  }

  /**
   * Focus terminal input
   */
  focus(): void {
    if (this.isOpen && this.element) {
      // Focus immediately for immediate keyboard/wheel event handling
      this.element.focus();

      // Also schedule a delayed focus as backup to ensure it sticks
      // (some browsers may need this if DOM isn't fully settled). blur() cancels it.
      clearTimeout(this.focusTimer);
      this.focusTimer = setTimeout(() => {
        this.focusTimer = undefined;
        this.element?.focus();
      }, 0);
    }
  }

  /**
   * Give up the keyboard focus: whatever inside the terminal has it (the host element after `focus()`, the input
   * textarea after a press) loses it, and a `focus()` still pending is cancelled.
   */
  blur(): void {
    clearTimeout(this.focusTimer);
    this.focusTimer = undefined;
    const active = this.element?.ownerDocument.activeElement;
    if (this.isOpen && this.element && active instanceof HTMLElement && this.element.contains(active)) {
      active.blur();
    }
  }

  /**
   * Load an addon
   */
  loadAddon(addon: ITerminalAddon): void {
    addon.activate(this);
    this.addons.push(addon);
  }

  // ==========================================================================
  // Selection API (xterm.js compatible)
  // ==========================================================================

  /** The selected text, as the engine formats it: soft-wrapped rows joined, trailing blanks trimmed. */
  public getSelection(): string {
    return this.selection?.text() ?? '';
  }

  /** Whether anything is selected. */
  public hasSelection(): boolean {
    return (this.selection?.current() ?? null) !== null;
  }

  /** Clear the selection. */
  public clearSelection(): void {
    this.selection?.select(null);
  }

  /**
   * Copy the selection to the system clipboard, as plain text and HTML.
   * @returns whether there was a selection to copy
   */
  public copySelection(): boolean {
    return this.selection?.copy() ?? false;
  }

  /** Select everything, scrollback included. */
  public selectAll(): void {
    this.selection?.selectAll();
  }

  /**
   * Select `length` cells from `column` of buffer row `row` (0 the oldest scrollback row), going on to the rows below
   * as text does. A length below 1 clears the selection.
   */
  public select(column: number, row: number, length: number): void {
    if (length < 1) return this.clearSelection();
    const last = row * this.cols + column + length - 1;
    this.selection?.select({ start: { x: column, y: row }, end: { x: last % this.cols, y: Math.floor(last / this.cols) }, rectangle: false });
  }

  /**
   * Select the output of the command buffer row `row` shows (0 the oldest scrollback row), from the shell's OSC 133
   * marks (`ghostty_terminal_select_output`). False when the row is no command's output.
   */
  public selectOutput(row: number): boolean {
    const term = this.wasmTerm;
    if (!term || !this.ghostty) return false;
    const range = selectOutput(this.ghostty.exports, term.handle, { x: 0, y: row });
    if (!range) return false;
    this.selection?.select(range);
    return true;
  }

  /**
   * Whether the cursor is at the shell's prompt or its input, from OSC 133 marks: false while a command runs, on the
   * alternate screen, or without shell integration. Ghostty closes a terminal without a confirmation when it is true.
   */
  public isAtPrompt(): boolean {
    return this.wasmTerm && this.ghostty ? cursorAtPrompt(this.ghostty.exports, this.wasmTerm.handle) : false;
  }

  /**
   * Scroll by `delta` shell prompts, back (negative) or forward, putting the prompt at the top, as Ghostty's
   * `jump_to_prompt` does; past the last prompt, to the newest output. Bound to Ctrl+Shift+Up and Down (on macOS,
   * Cmd+Shift+Up and Down and Cmd+Up and Down) on the primary screen. Nothing moves without OSC 133 prompt marks.
   */
  public scrollToPrompt(delta: number): void {
    const term = this.wasmTerm;
    if (!term || !this.ghostty || delta === 0) return;
    const scrollback = term.getScrollbackLength();
    const top = promptJump(this.ghostty.exports, term.handle, scrollback - Math.floor(this.viewportY), Math.trunc(delta));
    this.scroller.cancelAnimation();
    this.scroller.scrollToLine(scrollback - top);
  }

  /** Select whole buffer rows `start` to `end`, both included. */
  public selectLines(start: number, end: number): void {
    this.selection?.select({ start: { x: 0, y: Math.min(start, end) }, end: { x: this.cols - 1, y: Math.max(start, end) }, rectangle: false });
  }

  /** The selection's first and last cells, both included, in buffer coordinates; undefined without a selection. */
  public getSelectionPosition(): IBufferRange | undefined {
    const range = this.selection?.current();
    return range ? { start: { ...range.start }, end: { ...range.end } } : undefined;
  }

  /**
   * Where a cell is on screen, in client CSS pixels (as `getBoundingClientRect()` reports boxes), whatever transform
   * the page draws the terminal under. `column` and `row` are buffer coordinates, as {@link getSelectionPosition} and
   * {@link select} count them. Use it to place something beside a cell, such as a bar beside a selection's last cell.
   * Undefined before the terminal is open and for a cell the viewport doesn't show.
   */
  public cellClientRect(column: number, row: number): CellRect | undefined {
    if (!this.geometry || !this.canvas || !this.wasmTerm) return undefined;
    return this.geometry.cellClientRect(this.canvas.getBoundingClientRect(), column, row - this.topRow());
  }

  /**
   * Get the current viewport Y position.
   *
   * This is the number of lines scrolled back from the bottom of the
   * scrollback buffer. It may be fractional during smooth scrolling.
   */
  public getViewportY(): number {
    return this.viewportY;
  }

  // ==========================================================================
  // Search (the engine's: wasm/search.ts, ADR-031)
  // ==========================================================================

  /**
   * Find `needle` in the screen and scrollback and select the next match up into history, scrolled into view, as
   * Ghostty's "next" goes. The same needle again steps on. ASCII letters match either case; an empty needle ends the
   * search. `onSearchResults` reports the count and the index.
   * @returns whether a match is selected
   */
  public findNext(needle: string): boolean {
    return this.find(needle, 'older');
  }

  /** As {@link findNext}, stepping back down toward the newest match. */
  public findPrevious(needle: string): boolean {
    return this.find(needle, 'newer');
  }

  /** End the search. The match it selected stays selected. */
  public clearSearch(): void {
    if (!this.search) return;
    this.search.free();
    this.search = undefined;
    this.searchResultsEmitter.fire({ index: null, total: 0 });
  }

  private find(needle: string, direction: SearchDirection): boolean {
    this.assertOpen();
    if (needle === '') {
      this.clearSearch();
      return false;
    }
    this.search ??= new TerminalSearch(this.ghostty!.exports, this.wasmTerm!.handle);
    const { total, index, match } = this.search.find(needle, direction);
    if (match) {
      this.selection?.select(match);
      this.showRow(match.start.y);
    }
    this.searchResultsEmitter.fire({ index, total });
    return match !== null;
  }

  /** Scroll as little as shows buffer row `row`. */
  private showRow(row: number): void {
    const scrollback = this.wasmTerm!.getScrollbackLength();
    const top = scrollback - Math.floor(this.viewportY);
    if (row < top) this.scroller.scrollToLine(scrollback - row);
    else if (row > top + this.rows - 1) this.scroller.scrollToLine(scrollback - (row - this.rows + 1));
  }

  // ==========================================================================
  // Phase 1: Custom Event Handlers
  // ==========================================================================

  /**
   * Attach a custom keyboard event handler. It sees each keydown first; return true to take the key: the terminal
   * then sends the program nothing and cancels the key's default action. A page can name a key that leaves the
   * terminal this way, since Tab and Escape belong to the program:
   *
   * ```ts
   * term.attachCustomKeyEventHandler((event) => {
   *   if (!(event.key === 'F6' && event.shiftKey)) return false;
   *   term.blur();
   *   next.focus();
   *   return true;
   * });
   * ```
   */
  public attachCustomKeyEventHandler(
    customKeyEventHandler: (event: KeyboardEvent) => boolean
  ): void {
    this.customKeyEventHandler = customKeyEventHandler;
    // Update input handler if already created
    if (this.inputHandler) {
      this.inputHandler.setCustomKeyEventHandler(customKeyEventHandler);
    }
  }

  /**
   * Attach a custom wheel event handler (Phase 2)
   * Returns true to prevent default handling
   */
  public attachCustomWheelEventHandler(
    customWheelEventHandler?: (event: WheelEvent) => boolean
  ): void {
    this.customWheelEventHandler = customWheelEventHandler;
  }

  // ==========================================================================
  // Link Detection Methods
  // ==========================================================================

  /**
   * Register a custom link provider
   * Multiple providers can be registered to detect different types of links
   *
   * @example
   * ```typescript
   * term.registerLinkProvider({
   *   provideLinks(y, callback) {
   *     // Detect URLs, file paths, etc.
   *     callback(detectedLinks);
   *   }
   * });
   * ```
   */
  public registerLinkProvider(provider: ILinkProvider): void {
    if (!this.linkDetector) {
      throw new Error('Terminal must be opened before registering link providers');
    }
    this.linkDetector.registerProvider(provider);
  }

  // ==========================================================================
  // Phase 2: Scrolling Methods
  // ==========================================================================

  /**
   * Top line of viewport in scrollback buffer (0 = at bottom, can be
   * fractional during smooth scroll). Owned by {@link ViewportScroller};
   * exposed as a readonly accessor for xterm.js API compatibility
   * (`ITerminalCore.viewportY`) — mutate via the scroll methods.
   */
  public get viewportY(): number {
    return this.scroller.y;
  }

  /**
   * Scroll viewport by a number of lines
   * @param amount Number of lines to scroll (positive = down, negative = up)
   */
  public scrollLines(amount: number): void {
    if (!this.wasmTerm) {
      throw new Error('Terminal not open');
    }
    this.scroller.scrollLines(amount);
  }

  /**
   * Scroll viewport by a number of pages
   * @param amount Number of pages to scroll (positive = down, negative = up)
   */
  public scrollPages(amount: number): void {
    this.scroller.scrollPages(amount);
  }

  /**
   * Scroll viewport to the top of the scrollback buffer
   */
  public scrollToTop(): void {
    this.scroller.scrollToTop();
  }

  /**
   * Scroll viewport to the bottom (current output)
   */
  public scrollToBottom(): void {
    this.scroller.scrollToBottom();
  }

  /**
   * Scroll so that buffer row `line` is at the top of the viewport, as xterm.js's `scrollToLine` does: 0 is the oldest
   * row of the scrollback, and a row on the live screen scrolls to the bottom. Rows count as {@link getSelectionPosition}
   * and {@link select} count them.
   */
  public scrollToLine(line: number): void {
    this.scroller.scrollToLine((this.wasmTerm?.getScrollbackLength() ?? 0) - line);
  }

  // ==========================================================================
  // Lifecycle
  // ==========================================================================

  /**
   * Dispose terminal and clean up resources
   */
  dispose(): void {
    if (this.isDisposed) {
      return;
    }

    this.isDisposed = true;
    clearTimeout(this.focusTimer);
    this.isOpen = false;

    // Stop render loop and drop unparsed writes
    this.cancelRenderLoop();
    this.writeBuffer.dispose();

    // Stop smooth scroll animation + scrollbar timers/fades
    this.scroller.cancelAnimation();
    this.scrollbar.dispose();

    // Clear mouse move throttle timeout
    if (this.mouseMoveThrottleTimeout) {
      clearTimeout(this.mouseMoveThrottleTimeout);
      this.mouseMoveThrottleTimeout = undefined;
    }
    this.pendingMouseMove = undefined;

    // Dispose addons
    for (const addon of this.addons) {
      addon.dispose();
    }
    this.addons = [];

    // Clean up components
    this.cleanupComponents();

    // Dispose event emitters
    this.hostObserver?.disconnect();
    this.hostObserver = undefined;
    this.dataEmitter.dispose();
    this.resizeEmitter.dispose();
    this.proposalEmitter.dispose();
    this.bellEmitter.dispose();
    this.selectionChangeEmitter.dispose();
    this.selectionEndEmitter.dispose();
    this.searchResultsEmitter.dispose();
    this.keyEmitter.dispose();
    this.titleChangeEmitter.dispose();
    this.pwdChangeEmitter.dispose();
    this.scrollEmitter.dispose();
    this.renderEmitter.dispose();
    this.cursorMoveEmitter.dispose();
    this.rendererFailureEmitter.dispose();
    this.progressIndicator.dispose();
    this.progressEmitter.dispose();
    this.shellStepEmitter.dispose();
    this.commandEndEmitter.dispose();
  }

  // ==========================================================================
  // Private Methods
  // ==========================================================================

  /**
   * Cancel the render loop
   */
  private cancelRenderLoop(): void {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = undefined;
    }
  }

  /**
   * Start the render loop
   */
  private startRenderLoop(): void {
    if (this.animationFrameId) return; // already running
    const loop = (nowMs: number = performance.now()) => {
      if (!this.isDisposed && this.isOpen) {
        const hold = decideSynchronizedOutputFrameHold(
          this.wasmTerm!.getMode(VtModes.SYNC_OUTPUT),
          this.synchronizedOutputHoldStartMs,
          nowMs,
        );
        this.synchronizedOutputHoldStartMs = hold.holdStartMs;

        // Holding is a scheduler decision: return before render() calls
        // beginFrame() or consumes dirty state. The eventual paint therefore
        // sees every row dirtied during the synchronized update.
        if (hold.action === 'skip') {
          this.animationFrameId = requestAnimationFrame(loop);
          return;
        }

        // Render using WASM's native dirty tracking. render() snapshots the
        // state with beginFrame() and consumes dirty flags with endFrame().
        // Timing belongs here in the scheduler so every backend is measured
        // uniformly and reporting overhead stays outside the sample.
        const renderStartMs = performance.now();
        this.options.rendererTiming?.beforeRender?.();
        this.renderer!.render(this.wasmTerm!, false, this.viewportY, this, this.scrollbar.opacity);
        const cpuMs = performance.now() - renderStartMs;
        this.options.rendererTiming?.onFrame({ backend: this.renderer!.backend, cpuMs });

        // Check for cursor movement (Phase 2: onCursorMove event)
        // Note: getCursor() reads from already-updated render state (from render() above)
        const cursor = this.wasmTerm!.getCursor();
        if (cursor.y !== this.lastCursorY) {
          this.lastCursorY = cursor.y;
          this.cursorMoveEmitter.fire();
        }
        // The textarea, and a preedit, stay on the cursor's cell.
        this.composition?.follow();

        // Note: onRender event is intentionally not fired in the render loop
        // to avoid performance issues. For now, consumers can use requestAnimationFrame
        // if they need frame-by-frame updates.

        this.animationFrameId = requestAnimationFrame(loop);
      }
    };
    loop();
  }

  /**
   * Get a line from native WASM scrollback buffer
   * Implements IScrollbackProvider
   */
  public getScrollbackLine(offset: number): GhosttyCell[] | null {
    if (!this.wasmTerm) return null;
    return this.wasmTerm.getScrollbackLine(offset);
  }

  /**
   * Get scrollback length from native WASM
   * Implements IScrollbackProvider
   */
  public getScrollbackLength(): number {
    if (!this.wasmTerm) return 0;
    return this.wasmTerm.getScrollbackLength();
  }

  /**
   * Clean up components (called on dispose or error)
   */
  private cleanupComponents(): void {
    // First, so that taking our elements out of the page sends the program no focus report.
    this.stopFocusWatch?.();
    this.stopFocusWatch = undefined;

    // The selection's gesture and the search hold state in the engine terminal, freed below.
    this.touch?.dispose();
    this.touch = undefined;
    this.selection?.dispose();
    this.selection = undefined;
    this.search?.free();
    this.search = undefined;

    // Dispose input handler
    if (this.inputHandler) {
      this.inputHandler.dispose();
      this.inputHandler = undefined;
      this.composition?.dispose();
      this.composition = undefined;
    }

    // Dispose renderer
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = undefined;
    }

    // Remove canvas from DOM
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
      this.canvas = undefined;
    }

    // Remove textarea from DOM
    if (this.textarea && this.textarea.parentNode) {
      this.textarea.parentNode.removeChild(this.textarea);
      this.textarea = undefined;
    }

    // Remove our root subtree — leaves the consumer's host exactly as found.
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
      this.root = undefined;
    }

    // Remove event listeners
    if (this.element) {
      this.element.removeEventListener('wheel', this.handleWheel);
      this.element.removeEventListener('mousedown', this.handleMouseDown, { capture: true });
      this.element.removeEventListener('mousemove', this.handleMouseMove);
      this.element.removeEventListener('mouseleave', this.handleMouseLeave);
      this.element.removeEventListener('click', this.handleClick);

      // Remove contenteditable and accessibility attributes added in open()
      this.element.removeAttribute('contenteditable');
      this.element.removeAttribute('role');
      this.element.removeAttribute('aria-label');
      this.element.removeAttribute('aria-multiline');
      // Restore the native caret we suppressed in open()
      this.element.style.caretColor = '';
    }

    // Remove document-level listeners (only if opened)
    if (this.isOpen && typeof document !== 'undefined') {
      document.removeEventListener('mouseup', this.handleMouseUp);
    }

    // Dispose link detector
    if (this.linkDetector) {
      this.linkDetector.dispose();
      this.linkDetector = undefined;
    }

    // Free WASM terminal — effects first: registrations must be cleared and
    // table slots recycled while the handle is still alive (vt/effects.ts).
    if (this.effects) {
      this.effects.dispose();
      this.effects = undefined;
    }
    if (this.wasmTerm) {
      this.wasmTerm.free();
      this.wasmTerm = undefined;
    }

    // Clear references
    this.ghostty = undefined;
    this.element = undefined;
    this.textarea = undefined;
  }

  /**
   * Assert terminal is open (throw if not)
   */
  private assertOpen(): void {
    if (this.isDisposed) {
      throw new Error('Terminal has been disposed');
    }
    if (!this.isOpen) {
      throw new Error('Terminal must be opened before use. Call terminal.open(parent) first.');
    }
  }

  /**
   * Handle mouse move for link hover detection and scrollbar dragging
   * Throttled to avoid blocking scroll events (except when dragging scrollbar)
   */
  private handleMouseMove = (e: MouseEvent): void => {
    if (!this.canvas || !this.renderer || !this.wasmTerm) return;

    // If dragging scrollbar, handle immediately without throttling
    if (this.scrollbar.dragging) {
      this.processScrollbarDrag(e);
      return;
    }

    if (!this.linkDetector) return;

    // Throttle to ~60fps (16ms) to avoid blocking scroll/other events
    if (this.mouseMoveThrottleTimeout) {
      this.pendingMouseMove = e;
      return;
    }

    this.processMouseMove(e);

    this.mouseMoveThrottleTimeout = window.setTimeout(() => {
      this.mouseMoveThrottleTimeout = undefined;
      if (this.pendingMouseMove) {
        const pending = this.pendingMouseMove;
        this.pendingMouseMove = undefined;
        this.processMouseMove(pending);
      }
    }, 16);
  };

  /**
   * Process mouse move for link detection (internal, called by throttled handler)
   */
  private processMouseMove(e: MouseEvent): void {
    if (!this.canvas || !this.renderer || !this.linkDetector || !this.wasmTerm) return;

    // Convert mouse coordinates to terminal cell position
    // Pixel→cell goes through the geometry authority: the mouse has event
    // coordinates and needs a cell — where the grid sits on the surface
    // (padding, coalesced slack) is the grid model's business, nobody else's.
    const point = this.surfacePoint(e.clientX, e.clientY);
    const { col: x, row: y } = this.geometry!.cellAt(point.x, point.y);

    // Get hyperlink_id directly from the cell at this position
    // Must account for viewportY (scrollback position)
    const viewportRow = y; // Row in the viewport (0 to rows-1)
    let hyperlinkId = 0;

    // When scrolled, fetch from scrollback or screen based on position
    // NOTE: viewportY may be fractional during smooth scrolling. The renderer
    // uses Math.floor(viewportY) when mapping viewport rows to scrollback vs
    // screen; we mirror that logic here so link hit-testing matches what the
    // user sees on screen.
    let line: GhosttyCell[] | null = null;
    const rawViewportY = this.getViewportY();
    const viewportY = Math.max(0, Math.floor(rawViewportY));
    if (viewportY > 0) {
      const scrollbackLength = this.wasmTerm.getScrollbackLength();
      if (viewportRow < viewportY) {
        // Mouse is over scrollback content
        const scrollbackOffset = scrollbackLength - viewportY + viewportRow;
        line = this.wasmTerm.getScrollbackLine(scrollbackOffset);
      } else {
        // Mouse is over screen content (bottom part of viewport)
        const screenRow = viewportRow - viewportY;
        line = this.wasmTerm.getLine(screenRow);
      }
    } else {
      // At bottom - just use screen buffer
      line = this.wasmTerm.getLine(viewportRow);
    }

    if (line && x >= 0 && x < line.length) {
      hyperlinkId = line[x].hyperlink_id;
    }

    // Update renderer for underline rendering
    const previousHyperlinkId = (this.renderer as any).hoveredHyperlinkId || 0;
    if (hyperlinkId !== previousHyperlinkId) {
      this.renderer.setHoveredHyperlinkId(hyperlinkId);

      // The 60fps render loop will pick up the change automatically
      // No need to force a render - this keeps performance smooth
    }

    // Check if there's a link at this position (for click handling and cursor)
    // Buffer API expects absolute buffer coordinates (including scrollback)
    // When scrolled, we need to adjust the buffer row based on viewportY
    const scrollbackLength = this.wasmTerm.getScrollbackLength();
    let bufferRow: number;

    // Use floored viewportY for buffer mapping (must match renderer & selection)
    const rawViewportYForBuffer = this.getViewportY();
    const viewportYForBuffer = Math.max(0, Math.floor(rawViewportYForBuffer));

    if (viewportYForBuffer > 0) {
      // When scrolled, the buffer row depends on where in the viewport we are
      if (viewportRow < viewportYForBuffer) {
        // Mouse is over scrollback content
        bufferRow = scrollbackLength - viewportYForBuffer + viewportRow;
      } else {
        // Mouse is over screen content (bottom part of viewport)
        const screenRow = viewportRow - viewportYForBuffer;
        bufferRow = scrollbackLength + screenRow;
      }
    } else {
      // At bottom - buffer row is scrollback + screen row
      bufferRow = scrollbackLength + viewportRow;
    }

    // Make async call non-blocking - don't await
    this.linkDetector
      .getLinkAt(x, bufferRow)
      .then((link: ILink | undefined) => {
        // Update hover state for cursor changes and click handling
        if (link !== this.currentHoveredLink) {
          // Notify old link we're leaving
          this.currentHoveredLink?.hover?.(false);

          // Update current link
          this.currentHoveredLink = link;

          // Notify new link we're entering
          link?.hover?.(true);

          // Update cursor style on both container and canvas
          const cursorStyle = link ? 'pointer' : 'text';
          if (this.element) {
            this.element.style.cursor = cursorStyle;
          }
          if (this.canvas) {
            this.canvas.style.cursor = cursorStyle;
          }

          // Update renderer for underline (for regex URLs without hyperlink_id)
          if (this.renderer) {
            if (link) {
              // Convert buffer coordinates to viewport coordinates
              const scrollbackLength = this.wasmTerm?.getScrollbackLength() || 0;

              // Calculate viewport Y for start and end positions
              // Use floored viewportY so overlay rows match renderer & selection
              const rawViewportYForLinks = this.getViewportY();
              const viewportYForLinks = Math.max(0, Math.floor(rawViewportYForLinks));
              const startViewportY = link.range.start.y - scrollbackLength + viewportYForLinks;
              const endViewportY = link.range.end.y - scrollbackLength + viewportYForLinks;

              // Only show underline if link is visible in viewport
              if (startViewportY < this.rows && endViewportY >= 0) {
                this.renderer.setHoveredLinkRange({
                  startX: link.range.start.x,
                  startY: Math.max(0, startViewportY),
                  endX: link.range.end.x,
                  endY: Math.min(this.rows - 1, endViewportY),
                });
              } else {
                this.renderer.setHoveredLinkRange(null);
              }
            } else {
              this.renderer.setHoveredLinkRange(null);
            }
          }
        }
      })
      .catch((err: unknown) => {
        console.warn('Link detection error:', err);
      });
  }

  /**
   * Handle mouse leave to clear link hover
   */
  private handleMouseLeave = (): void => {
    // Clear hyperlink underline
    if (this.renderer && this.wasmTerm) {
      const previousHyperlinkId = (this.renderer as any).hoveredHyperlinkId || 0;
      if (previousHyperlinkId > 0) {
        this.renderer.setHoveredHyperlinkId(0);

        // The 60fps render loop will pick up the change automatically
      }
      // Clear regex link underline
      this.renderer.setHoveredLinkRange(null);
    }

    if (this.currentHoveredLink) {
      // Notify link we're leaving
      this.currentHoveredLink.hover?.(false);

      // Clear hovered link
      this.currentHoveredLink = undefined;

      // Reset cursor
      if (this.element) {
        this.element.style.cursor = 'text';
        if (this.canvas) {
          this.canvas.style.cursor = 'text';
        }
      }
    }
  };

  /**
   * Handle mouse click for link activation
   */
  private handleClick = async (e: MouseEvent): Promise<void> => {
    // A finger's click opens a link only after a tap, not after a long press or a pan (touch.ts).
    if (this.touch && !this.touch.clickFromTap(e)) return;
    // For more reliable clicking, detect the link at click time
    // rather than relying on cached hover state (avoids async races)
    if (!this.canvas || !this.renderer || !this.linkDetector || !this.wasmTerm) return;

    // Get click position
    const point = this.surfacePoint(e.clientX, e.clientY);
    const { col: x, row: y } = this.geometry!.cellAt(point.x, point.y);

    // Calculate buffer row (same logic as processMouseMove)
    const viewportRow = y;
    const scrollbackLength = this.wasmTerm.getScrollbackLength();
    let bufferRow: number;

    // Use floored viewportY for buffer mapping (must match renderer & selection)
    const rawViewportYForClick = this.getViewportY();
    const viewportYForClick = Math.max(0, Math.floor(rawViewportYForClick));

    if (viewportYForClick > 0) {
      if (viewportRow < viewportYForClick) {
        bufferRow = scrollbackLength - viewportYForClick + viewportRow;
      } else {
        const screenRow = viewportRow - viewportYForClick;
        bufferRow = scrollbackLength + screenRow;
      }
    } else {
      bufferRow = scrollbackLength + viewportRow;
    }

    // Get the link at this position
    const link = await this.linkDetector.getLinkAt(x, bufferRow);

    // Only a link whose scheme the options allow opens (ITerminalOptions.linkSchemes).
    if (link && linkOpens(link.text, this.options.linkSchemes)) {
      // Activate link
      link.activate(e);

      // Prevent default action if modifier key held
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    }
  };

  /**
   * The wheel, by Ghostty's rules (`domain/wheel.ts`, ADR-032 decision 2): cursor keys or mouse reports for the
   * program, one for each row it moved, or the viewport, which scrolls smoothly by the pixel (ADR-026). The page never
   * scrolls under the terminal.
   */
  private handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (this.customWheelEventHandler?.(e)) return;
    if (!this.geometry) return;
    const cell = this.geometry.metrics;
    this.scrollAsWheel(wheelPixels(e.deltaY, e.deltaMode, cell.height, this.rows), wheelPixels(e.deltaX, e.deltaMode, cell.width, this.cols), e, true);
  };

  /** Where a wheel's or a finger's scroll goes now (`wheelRoute`), or null before the terminal opened. */
  private scrollRoute(): WheelRoute | null {
    const term = this.wasmTerm;
    if (!term) return null;
    return wheelRoute({ alternateScreen: term.isAlternateScreen(), mouseTracking: term.hasMouseTracking(), alternateScroll: term.getMode(VtModes.ALTERNATE_SCROLL) });
  }

  /**
   * Scroll by surface pixels as a precise wheel does, positive toward the newest output: cursor keys or mouse reports
   * for the program, one for each whole row, the rest kept for the next scroll; or the viewport by the pixel, eased for
   * a wheel (ADR-026) and at once for a finger, so the content stays under it (ADR-034 decision 2). False when the
   * viewport could not move.
   */
  private scrollAsWheel(dy: number, dx: number, at: PointerPosition, ease: boolean): boolean {
    const term = this.wasmTerm;
    const route = this.scrollRoute();
    if (!term || !route || !this.geometry) return false;
    const cell = this.geometry.metrics;

    if (route === 'viewport') {
      // dy > 0 scrolls down, toward the newest output, where viewportY is 0.
      const rows = dy / cell.height;
      if (rows === 0) return true;
      if (ease) {
        this.scroller.smoothScrollTo(this.scroller.currentTarget - rows);
        return true;
      }
      const before = this.scroller.y;
      this.scroller.cancelAnimation();
      this.scroller.scrollLines(rows);
      return this.scroller.y !== before;
    }

    const y = accumulateScroll(this.wheelPending.y, dy, cell.height);
    const x = accumulateScroll(this.wheelPending.x, dx, cell.width);
    this.wheelPending = { x: x.pending, y: y.pending };
    if (y.cells === 0 && x.cells === 0) return true;

    // The scroll goes to the program, and Ghostty clears the selection when it does.
    this.selection?.select(null);
    if (route === 'cursor-keys') {
      // Alternate scroll is vertical only.
      if (y.cells !== 0) this.sendInput(alternateScrollKeys(y.cells, term.getMode(VtModes.DECCKM)), 'mouse');
      return true;
    }
    this.inputHandler?.reportWheel(at, y.cells, x.cells);
    return true;
  }

  /** The buffer row at the top of the viewport. The renderers draw whole rows, so a fractional scroll is floored. */
  private topRow(): number {
    return this.wasmTerm!.getScrollbackLength() - Math.floor(this.viewportY);
  }

  /** Surface pixels per pixel on screen, vertically: 1 unless the page draws the terminal under a scale. */
  private surfaceScale(): number {
    return this.surfacePoint(0, 1).y - this.surfacePoint(0, 0).y;
  }

  /**
   * Where a pointer is on the surface, in its own CSS pixels, whatever transform the page draws the terminal under
   * (`TerminalGeometry.surfacePoint`). Every pointer position goes through here: selection, links, the scrollbar and
   * mouse reports.
   */
  private surfacePoint(clientX: number, clientY: number): { x: number; y: number } {
    return this.geometry!.surfacePoint(this.canvas!.getBoundingClientRect(), clientX, clientY);
  }

  /** The overlay scrollbar as the renderers draw it now (`src/domain/scrollbar.ts`), or null with no history. */
  private scrollbarShape(): ScrollbarShape | null {
    if (!this.geometry || !this.wasmTerm) return null;
    const box = this.geometry.canvasBox();
    return scrollbarShape(
      { width: box.cssWidth, height: box.cssHeight },
      { rows: this.rows, scrollback: this.wasmTerm.getScrollbackLength(), scrolledRows: this.viewportY },
    );
  }

  /** Whether a press at (`cssX`, `cssY`), in the surface's CSS pixels (`surfacePoint`), is on the scrollbar. */
  private onScrollbar(cssX: number, cssY: number): boolean {
    const shape = this.scrollbarShape();
    return shape !== null && scrollbarPartAt(shape, cssX, cssY) !== null;
  }

  /**
   * A press on the scrollbar: on the thumb it starts a drag, elsewhere in its column it scrolls to that place.
   */
  private handleMouseDown = (e: MouseEvent): void => {
    if (!this.canvas || !this.renderer || !this.wasmTerm) return;
    const shape = this.scrollbarShape();
    if (!shape) return;
    const { x, y } = this.surfacePoint(e.clientX, e.clientY);
    const part = scrollbarPartAt(shape, x, y);
    if (!part) return;

    // The press is the scrollbar's: no text selection, no mouse report to the program.
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (part === 'thumb') {
      // Start dragging the thumb (suppresses the scrollbar's auto-hide)
      this.scrollbar.beginDrag();
      this.scrollbarDragStart = y;
      this.scrollbarDragStartViewportY = this.viewportY;
      this.canvas.style.userSelect = 'none';
      this.canvas.style.webkitUserSelect = 'none';
    } else {
      this.scroller.scrollToLine(scrolledRowsAtTrack(shape, y));
    }
  };

  /**
   * Handle mouse up for scrollbar drag
   */
  private handleMouseUp = (): void => {
    if (this.scrollbar.dragging) {
      this.scrollbarDragStart = null;

      // Restore text selection
      if (this.canvas) {
        this.canvas.style.userSelect = '';
        this.canvas.style.webkitUserSelect = '';
      }

      // End drag: re-arms the scrollbar auto-hide timer
      this.scrollbar.endDrag();
    }
  };

  /**
   * Process scrollbar drag movement
   */
  private processScrollbarDrag(e: MouseEvent): void {
    if (!this.canvas || !this.renderer || this.scrollbarDragStart === null) return;
    const shape = this.scrollbarShape();
    if (!shape) return;
    // The pointer's travel in the surface's own CSS pixels (surfacePoint), from where the drag began.
    const { y } = this.surfacePoint(e.clientX, e.clientY);
    this.scroller.scrollToLine(scrolledRowsAfterDrag(shape, this.scrollbarDragStartViewportY, y - this.scrollbarDragStart));
  }

  // ============================================================================
  // Terminal Modes
  // ============================================================================

  /**
   * Query terminal mode state
   *
   * @param mode Mode number (e.g., 2004 for bracketed paste)
   * @param isAnsi True for ANSI modes, false for DEC modes (default: false)
   * @returns true if mode is enabled
   */
  public getMode(mode: number, isAnsi: boolean = false): boolean {
    this.assertOpen();
    return this.wasmTerm!.getMode(mode, isAnsi);
  }

  /**
   * Check if bracketed paste mode is enabled
   */
  public hasBracketedPaste(): boolean {
    this.assertOpen();
    return this.wasmTerm!.hasBracketedPaste();
  }

  /**
   * Check if focus event reporting is enabled
   */
  public hasFocusEvents(): boolean {
    this.assertOpen();
    return this.wasmTerm!.hasFocusEvents();
  }

  /**
   * Check if mouse tracking is enabled
   */
  public hasMouseTracking(): boolean {
    this.assertOpen();
    return this.wasmTerm!.hasMouseTracking();
  }
}

/**
 * Standard xterm 256-color fallback for palette slots not supplied by a theme.
 * Themes normally define only ANSI 0-15; indexed SGR still needs 16-255.
 */
export function defaultIndexedColor(index: number): RGB {
  if (index < 16) return { r: 0, g: 0, b: 0 };
  if (index < 232) {
    const cube = [0, 95, 135, 175, 215, 255];
    const offset = index - 16;
    return {
      r: cube[Math.floor(offset / 36)],
      g: cube[Math.floor(offset / 6) % 6],
      b: cube[offset % 6],
    };
  }
  const channel = 8 + (index - 232) * 10;
  return { r: channel, g: channel, b: channel };
}
