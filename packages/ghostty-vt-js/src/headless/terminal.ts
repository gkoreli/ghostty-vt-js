import { ProgramStatuses, type ProgramStatus } from "../domain/program.ts";
import { TerminalAnchors } from "../engine/vt/anchors.ts";
import { SelectionOwner } from "../engine/vt/selection.ts";
import { CommandTracker } from "../engine/vt/command-tracker.ts";
import type { CommandHistory, CommandIndexOptions } from "../domain/command-index.ts";
import type { ClipboardWrite, ClipboardWriteResult } from "../domain/clipboard.ts";
import { hexColor, type TerminalColors } from "../domain/color.ts";
import { isTerminalSize } from "../domain/size.ts";
import { EventEmitter, type IEvent } from "../domain/event-emitter.ts";
import type { TerminalEvent } from "../domain/events.ts";
import type { MouseButtonName, MouseInput, TerminalInput, WheelInput } from "../domain/input.ts";
import { alternateScrollKeys, checkWheelTravel } from "../domain/wheel.ts";
import { copyScreen, sameLine, type CursorShape, type Screen, type ScreenLine } from "../domain/screen.ts";
import { readTerminalMemory } from "../wasm/terminal-memory.ts";
import { TerminalSearch } from "../wasm/search.ts";
import type { ScreenRange } from "../domain/screen-range.ts";
import { NO_COMMAND, nextCommand, type CommandState } from "../domain/shell.ts";
import { themeScheme, type ITheme } from "../domain/theme.ts";
import type { Ghostty, KeyEncoder, Terminal as EngineTerminal } from "../engine/ghostty.ts";
import { keyEvent, modBits } from "../engine/keys.ts";
import { PointTag, RenderStateDirty, VtModes } from "../engine/types.ts";
import { applyTheme } from "../engine/vt/colors.ts";
import { installEffects, type InstalledEffects } from "../engine/vt/effects.ts";
import { MouseAction, MouseButton, type MouseEncoder, wheelRouteFor } from "../engine/vt/mouse.ts";
import { replayOf, type ReplayOptions } from "../engine/vt/replay.ts";
import { ScreenLinesReader } from "../engine/vt/screen-lines.ts";
import {
  GHOSTTY_DA_FEATURE_ANSI_COLOR,
  GHOSTTY_DA_FEATURE_CLIPBOARD,
  GHOSTTY_FORMATTER_EXTRA_PALETTE,
  GHOSTTY_MODE_LINEFEED,
  GhosttyCursorStyle,
  GhosttyFormatterFormat,
} from "../wasm/abi.ts";
import { formatTerminal } from "../wasm/formatter.ts";
import { pasteText } from "../wasm/paste.ts";
import { cursorAtPrompt, viewportTop } from "../wasm/prompts.ts";
import { encodeSnapshot, trackContinuation } from "../wasm/snapshot.ts";
import { DEFAULT_GRAPHEME_WIDTH_METHOD, measureText, setModeDefault, type GraphemeWidthMethod } from "../wasm/terminal.ts";

/** @internal Only mutations and ordered events can wake a wait. */
export type TerminalActivity = TerminalEvent | "write" | "view" | "end";

/** One cell in device pixels. */
export interface CellPixels {
  readonly width: number;
  readonly height: number;
}

export interface HeadlessTerminalOptions {
  /** Default 80. */
  readonly columns?: number;
  /** Default 24. */
  readonly rows?: number;
  /** Rows of history to keep, about: the engine drops whole pages. Default 10,000; 0 keeps none. */
  readonly scrollback?: number;
  /** Additional native page budget in bytes. Infinity (default) lifts it, 0 disables history. The screen always fits. */
  readonly scrollbackBytes?: number;
  /** How text is measured, as Ghostty's `grapheme-width-method`. Default `unicode`. */
  readonly graphemeWidthMethod?: GraphemeWidthMethod;
  /** A line feed also returns to the first column, for output that never went through a tty. Default false. */
  readonly convertEol?: boolean;
  /**
   * The colors programs hear when they ask (OSC 4, 10, 11 and 12, and `CSI ? 996 n` for dark or light). Give the ones
   * the terminal is drawn with. Without it those queries get no answer. {@link HeadlessTerminal.setTheme} changes it.
   */
  readonly theme?: ITheme;
  /** One cell in device pixels, for programs that ask for sizes in pixels. Default 0 by 0: not known. */
  readonly cellPixels?: CellPixels;
  /** Let programs read the title back (`CSI 21 t`). It puts text the program chose into its input. Default false. */
  readonly titleReport?: boolean;
  /**
   * Decide a program's clipboard write (OSC 52, OSC 1337, OSC 5522). It runs while the terminal parses, so answer at
   * once and leave the terminal alone until it returns. Without it, programs learn that there is no clipboard.
   */
  readonly clipboardWrite?: (write: ClipboardWrite) => ClipboardWriteResult;
  /** The clock commands are timed with, in milliseconds. Default `Date.now`. */
  readonly now?: () => number;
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
   * that defines them, as {@link HeadlessTerminal.colors} has them. False leaves that to the page. Default true.
   */
  readonly palette?: boolean;
}

/** @internal What the browser terminal does at moments its core alone sees. */
export interface HeadlessTerminalHooks {
  /** The engine terminal is about to be freed: let go of what points into it. */
  release?(): void;
  /** Synchronized output (mode 2026) began or ended. Runs while the terminal parses. */
  renderHold?(held: boolean): void;
}

const FORMATS = {
  text: GhosttyFormatterFormat.PLAIN,
  html: GhosttyFormatterFormat.HTML,
  ansi: GhosttyFormatterFormat.VT,
} as const;

const SHAPES: Readonly<Record<GhosttyCursorStyle, CursorShape>> = {
  [GhosttyCursorStyle.BLOCK]: "block",
  [GhosttyCursorStyle.BAR]: "bar",
  [GhosttyCursorStyle.UNDERLINE]: "underline",
  [GhosttyCursorStyle.BLOCK_HOLLOW]: "hollow",
};

const MOUSE_ACTIONS = { press: MouseAction.PRESS, release: MouseAction.RELEASE, move: MouseAction.MOTION } as const;

const MOUSE_BUTTONS: Readonly<Record<MouseButtonName, MouseButton>> = {
  left: MouseButton.LEFT, middle: MouseButton.MIDDLE, right: MouseButton.RIGHT,
  // X11's numbers for the wheel, which the encoder takes.
  "wheel-up": MouseButton.FOUR, "wheel-down": MouseButton.FIVE, "wheel-left": MouseButton.SIX, "wheel-right": MouseButton.SEVEN,
};

/**
 * A terminal with no screen to draw on (ADR-033): output of a program goes in; what it shows, what it reports and what
 * to send it come out, as values. It holds no process and does no I/O.
 *
 * ```ts
 * const terminal = await createHeadlessTerminal({ columns: 120, rows: 40 });
 * terminal.onReply((bytes) => pty.write(bytes));   // the program asks its terminal questions; these are the answers
 * pty.onData((data) => terminal.write(data));
 * terminal.screen().lines.map((line) => line.text);
 * pty.write(terminal.encode(parseKey("ctrl+c")));
 * ```
 *
 * Every method is synchronous. Events and replies reach their listeners in order, after the engine is done with the
 * call that caused them and before that call returns. So a listener may call anything here. What such a call causes in
 * turn is heard after what was already waiting.
 */
export class HeadlessTerminal {
  /** What the program told its terminal. */
  readonly onEvent: IEvent<TerminalEvent>;
  /**
   * What the terminal answers its program: cursor position, sizes, colors, capabilities. Write it to the program's
   * input. Each listener owns its bytes. Nothing answers when nobody listens, and some programs then wait.
   */
  readonly onReply: IEvent<Uint8Array>;

  // The active terminal is the sole owner. A retained, disposed wrapper must not
  // keep a private WebAssembly instance and its entire high-water allocation alive.
  private get ghostty(): Ghostty { return this.current._ghostty; }
  // Read again whenever an engine terminal starts, so an owner whose options change can give getters.
  private readonly options: HeadlessTerminalOptions;
  private readonly hooks: HeadlessTerminalHooks;
  private readonly events = new EventEmitter<TerminalEvent>();
  private readonly replies = new EventEmitter<Uint8Array>();

  private engine?: EngineTerminal;
  private effects?: InstalledEffects;
  private keyEncoder?: KeyEncoder;
  private mouseEncoder?: MouseEncoder;
  private linesReader?: ScreenLinesReader;
  /** The lines of the last {@link screen} without history. */
  private lastLines?: readonly ScreenLine[];
  /** A second observer of one write needs no second native frame. Only keep the live view. */
  private lastView?: Screen;
  private exposed = false;

  private theme: ITheme | undefined;
  private cell: CellPixels;
  private convertsEol: boolean;
  private scrollbackBytes: number;
  private title = "";
  private workingDirectory = "";
  private readonly anchors = new TerminalAnchors();
  private selection?: SelectionOwner;
  private programEnded = false;
  private command: CommandState = NO_COMMAND;
  private commandIndex?: CommandTracker;
  private statuses?: ProgramStatuses;
  private readonly activity = new EventEmitter<TerminalActivity>();

  /** Current OSC 7501 records with inherited app names, oldest update first. */
  get programs(): readonly ProgramStatus[] { return this.statuses?.values() ?? []; }

  /** @internal Observation for until(). Never poll or parse a second copy of the stream. */
  readonly onActivity: IEvent<TerminalActivity> = listener => {
    this.assertIdle();
    if (!this.engine) throw new Error("This terminal has been disposed.");
    if (this.programEnded) throw new Error("Terminal observation ended");
    return this.activity.event(listener);
  };

  /** The engine is in a call. Its callbacks run then, and it takes no other call (`terminal.h`). */
  private busy = false;
  /** What the call caused, for after it. */
  private readonly outbox: (() => void)[] = [];
  private delivering = false;
  /** The bytes of the paste in progress. The engine writes them where it writes replies. */
  private pasted?: Uint8Array[];

  /** @internal Programs call `createHeadlessTerminal` or `Engine.createTerminal`. */
  constructor(ghostty: Ghostty, options: HeadlessTerminalOptions = {}, hooks: HeadlessTerminalHooks = {}) {
    this.onEvent = this.events.event;
    // A mutable byte array can be overwritten or transferred by its recipient.
    this.onReply = listener => this.replies.event(bytes => listener(bytes.slice()));
    this.options = options;
    this.scrollbackBytes = options.scrollbackBytes ?? Infinity;
    this.hooks = hooks;
    this.theme = options.theme;
    this.cell = Object.freeze({ ...(options.cellPixels ?? { width: 0, height: 0 }) });
    this.convertsEol = options.convertEol ?? false;
    this.start(ghostty, options.columns ?? 80, options.rows ?? 24);
  }

  // ─── What it is ────────────────────────────────────────────────────────

  get columns(): number {
    return this.current.cols;
  }

  get rows(): number {
    return this.current.rows;
  }

  /** One cell in device pixels, 0 by 0 while it is not known. */
  get cellPixels(): CellPixels {
    return this.cell;
  }

  /** The libghostty-vt version, such as `1.1.0`. A {@link snapshot} restores only on the version that made it. */
  get engineVersion(): string {
    return this.ghostty.version;
  }

  // ─── Output of the program ─────────────────────────────────────────────

  /** Output of the program: text (as UTF-8) or bytes. A sequence or a character may be split between two writes. */
  write(data: string | Uint8Array): void {
    this.call((vt) => {
      const tracker = this.commandIndex;
      const afterOsc = !this.programEnded && tracker?.active ? tracker.afterOsc : undefined;
      const selection = this.selection;
      if (!selection) vt.writeObserved(data, afterOsc);
      else {
        selection.beforeWrite(vt);
        try { vt.writeObserved(data, afterOsc); }
        finally { if (this.selection === selection) selection.afterWrite(vt); }
      }
      if (data.length && this.activity.observed) this.outbox.push(() => this.activity.fire("write"));
    });
  }

  // ─── What it shows ─────────────────────────────────────────────────────

  /** What the terminal shows now. While its text stays in place, this reads only the rows that changed since the last call. */
  screen({ scrollback = 0 }: ScreenOptions = {}): Screen {
    if (scrollback === 0 && this.lastView) return copyScreen(this.lastView);
    return this.call((vt) => {
      const { exports } = this.ghostty;
      const view = viewportTop(exports, vt.handle);
      const above = Math.min(view, Math.max(0, Math.floor(scrollback)), 0xffff);
      const top = view - above;
      const reader = (this.linesReader ??= new ScreenLinesReader(exports));
      const linkAt = (x: number, line: number) => this.linkAt(vt, x, top + line);
      // The engine tracks damage for one reader. Here that is this method: a terminal that is drawn (the browser's)
      // draws from the same render state, and nobody reads its screen here.
      const state = vt.renderState;
      let lines: ScreenLine[];
      if (above > 0) {
        state.setOverscan(above);
        try {
          vt.updateRenderState();
          lines = reader.read(state.handle, linkAt);
        } finally {
          // The rows held change again, which damages them all: the next reading starts over.
          state.setOverscan(0);
          vt.updateRenderState();
        }
      } else {
        const changed = vt.updateRenderState();
        const last = this.lastLines;
        if (last && !this.exposed && changed === RenderStateDirty.NONE) {
          lines = last.slice();
        } else {
          lines = last && !this.exposed && changed === RenderStateDirty.PARTIAL
            ? reader.readChanged(state.handle, last, linkAt)
            : reader.read(state.handle, linkAt);
          // Damage includes rows the cursor left or the application wrote identically.
          if (last) {
            for (let y = 0; y < lines.length; y++) {
              if (last[y] && sameLine(lines[y], last[y])) lines[y] = last[y];
            }
          }
        }
        state.clearDirty();
        this.lastLines = lines;
      }
      const { cursor } = state;
      const screen: Screen = {
        columns: vt.cols,
        rows: vt.rows,
        buffer: vt.isAlternateScreen() ? "alternate" : "primary",
        lines,
        top,
        history: vt.scrollbackRows(),
        cursor: cursor.hasValue ? {
          x: cursor.x,
          y: cursor.y + above,
          visible: cursor.visible,
          shape: SHAPES[cursor.visualStyle],
          blinking: cursor.blinking,
          atPrompt: cursorAtPrompt(exports, vt.handle),
        } : null,
        title: vt.getTitle(),
        workingDirectory: vt.getPwd(),
        modes: { mouseTracking: vt.hasMouseTracking(), focusEvents: vt.hasFocusEvents(), bracketedPaste: vt.hasBracketedPaste() },
      };
      if (above > 0) return screen;
      if (!this.exposed) this.lastView = screen;
      return copyScreen(screen);
    });
  }

  /** What the terminal shows, or one range of it, written out by Ghostty's formatter. */
  format({ format = "text", scrollback = 0, range, unwrap = false, trim = true, palette = true }: FormatOptions = {}): string {
    return this.call((vt) => {
      const { exports } = this.ghostty;
      const view = viewportTop(exports, vt.handle);
      return formatTerminal(exports, vt.handle, {
        format: FORMATS[format],
        unwrap,
        trim,
        // As escape sequences the palette would replace the reader's.
        extras: format === "html" && palette ? GHOSTTY_FORMATTER_EXTRA_PALETTE : 0,
        range: range ?? {
          start: { x: 0, y: Math.max(0, view - Math.max(0, Math.floor(scrollback))) },
          end: { x: vt.cols - 1, y: view + vt.rows - 1 },
          rectangle: false,
        },
      });
    });
  }

  /** Sample both screens' native storage. Scans every page, so call between workloads. */
  memoryUsage() {
    return this.call(vt => readTerminalMemory(this.ghostty.exports, vt.handle));
  }

  /** The colors it draws with now. */
  colors(): TerminalColors {
    return this.call((vt) => {
      vt.updateRenderState();
      const { foreground, background, cursor, cursorHasValue, palette } = vt.renderState.colors;
      return {
        foreground: hexColor(foreground),
        background: hexColor(background),
        cursor: cursorHasValue ? hexColor(cursor) : null,
        palette: palette.map(hexColor),
      };
    });
  }

  /**
   * Move the view through history by `rows`, back when negative, or to an end of it. A view that is scrolled back
   * stays on its text while output arrives; at the bottom it follows.
   */
  scroll(to: number | "top" | "bottom"): void {
    this.call((vt) => {
      if (to === "bottom") vt.scrollViewportBottom();
      else if (to === "top") vt.scrollViewportRow(0);
      else vt.scrollViewportDelta(Math.trunc(to));
      if (this.activity.observed) this.outbox.push(() => this.activity.fire("view"));
    });
  }

  // ─── Input for the program ─────────────────────────────────────────────

  /**
   * The bytes that tell the program about a key, the mouse, a wheel event or the focus. Empty when it does not
   * want to hear. They are for the program's input: this terminal does not send them.
   * A wheel event follows the program's modes. Local history stays put until you call `scroll()`.
   */
  encode(input: TerminalInput): Uint8Array {
    return this.call((vt) => {
      switch (input.type) {
        case "key":
          return (this.keyEncoder ??= this.ghostty.createKeyEncoder()).encodeFor(vt, keyEvent(input));
        case "mouse":
          return this.encodeMouse(vt, input);
        case "focus":
          return new TextEncoder().encode(vt.focusReport(input.focused));
        case "wheel": {
          const { rows = 0, columns = 0 } = input;
          checkWheelTravel(rows, columns);
          if (!Number.isInteger(input.x) || !Number.isInteger(input.y)) throw new RangeError("Wheel coordinates must be whole cells");
          if (input.x < 0 || input.y < 0 || input.x >= vt.cols || input.y >= vt.rows) return new Uint8Array();
          switch (wheelRouteFor(vt)) {
            case "viewport": return new Uint8Array();
            case "cursor-keys": return new TextEncoder().encode(alternateScrollKeys(rows, vt.getMode(VtModes.DECCKM)));
            case "mouse-reports": return this.encodeMouse(vt, input);
          }
        }
      }
    });
  }

  /**
   * The bytes that paste `text`, bracketed if the program asked for that, with its unsafe control characters replaced.
   *
   * Null when the text could run commands: a newline in it while pastes are not bracketed, or the end of a bracketed
   * paste. Ask the person, and paste with `allowUnsafe` if they agree.
   */
  paste(text: string, { allowUnsafe = false }: { readonly allowUnsafe?: boolean } = {}): Uint8Array | null {
    return this.call((vt) => {
      const written: Uint8Array[] = (this.pasted = []);
      try {
        const outcome = pasteText(this.ghostty.exports, vt.handle, { text, source: "clipboard", allowUnsafe });
        return outcome === "refused" ? null : concat(written);
      } finally {
        this.pasted = undefined;
      }
    });
  }

  /** Distinct matches in the active buffer, newest first. Coordinates belong to this read only.
   * The engine folds ASCII case. Neither the caller's viewport nor a selection moves. */
  search(needle: string): readonly ScreenRange[] {
    return this.call(vt => {
      const ex = this.ghostty.exports;
      const top = viewportTop(ex, vt.handle);
      const scrolled = top !== vt.scrollbackRows();
      const search = new TerminalSearch(ex, vt.handle);
      try {
        // The supplementary buffer must cover the live page boundary even if a reader is in history.
        if (scrolled) vt.scrollViewportBottom();
        return search.matches(needle);
      } finally {
        search.free();
        if (scrolled) vt.scrollViewportRow(top);
      }
    });
  }

  // ─── Commands ──────────────────────────────────────────────────────────

  /**
   * Keep a bounded history of the commands the shell reports from now on (OSC 133). {@link reset}, {@link restore} and
   * {@link dispose} end it, since what follows is another stream: start again with a fresh epoch.
   */
  trackCommands(options: CommandIndexOptions): CommandHistory {
    if (this.programEnded) throw new Error("Terminal observation ended");
    if (this.commands) throw new Error("Command tracking is already active");
    this.assertIdle();
    return (this.commandIndex = new CommandTracker(options, this.current));
  }

  /** The history {@link trackCommands} keeps, while it does. */
  get commands(): CommandHistory | undefined {
    return this.commandIndex?.active ? this.commandIndex : undefined;
  }

  // ─── The terminal as a value ───────────────────────────────────────────

  /**
   * The whole terminal as bytes, exactly: both screens, history, modes, even a sequence that has not ended. For a
   * terminal of the same {@link engineVersion}; {@link replay} is for any other.
   *
   * @throws {Error} When the last write ended inside a sequence longer than 64 KiB.
   */
  snapshot(): Uint8Array {
    return this.call((vt) => encodeSnapshot(this.ghostty.exports, vt.handle));
  }

  /**
   * Become the terminal a {@link snapshot} holds. Size, history limit, theme and the other options stay this one's.
   *
   * @throws {Error} When the bytes are not a snapshot of this engine version. The terminal is then as it was.
   */
  restore(snapshot: Uint8Array): void {
    const { cols, rows } = this.current;
    // Decode first: a snapshot that does not decode changes nothing.
    const restored = this.call(() => this.ghostty.restoreTerminal(snapshot).terminal);
    this.release();
    this.adopt(restored, true);
    this.call((vt) => {
      vt.resize(cols, rows, this.cell);
      this.reportTitle(vt.getTitle());
      this.reportWorkingDirectory(vt.getPwd());
    });
  }

  /**
   * A sequence that makes any other terminal of the same size show what this one shows, with its modes, cursor, title
   * and history. It starts with a reset, so it does not matter what the other one showed.
   *
   * What is written next goes on from it, also when the last write ended in the middle of a sequence: the replay ends
   * with the start of it. It does not carry the palette, which is the viewer's, the saved cursor, the shell's marks
   * (OSC 133) or, while a full-screen program runs, the screen behind it. A {@link snapshot} does.
   */
  replay(options?: ReplayOptions): string {
    return this.call((vt) => replayOf(this.ghostty.exports, vt, options));
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────

  /** Change the size. The text is wrapped anew, and a program that asked to hear of sizes (mode 2048) gets a reply. */
  resize(columns: number, rows: number, cellPixels: CellPixels = this.cell): void {
    this.call((vt) => {
      if ((columns !== vt.cols || rows !== vt.rows) && isTerminalSize(columns, rows)) {
        this.anchors.beforeResize(vt, this.selection, this.commandIndex);
      }
      vt.resize(columns, rows, cellPixels);
      this.cell = Object.freeze({ ...cellPixels });
      if (this.activity.observed) this.outbox.push(() => this.activity.fire("view"));
    });
  }

  /**
   * Change the colors it is drawn with. What the program chose for itself stays. A program that asked to hear of it
   * (mode 2031) gets a reply when dark turns to light, or light to dark.
   */
  setTheme(theme: ITheme): void {
    const before = this.theme && themeScheme(this.theme);
    this.call((vt) => {
      vt.invalidateScrollbackCache();
      applyTheme(this.ghostty.exports, vt.handle, theme);
      this.theme = theme;
      const scheme = themeScheme(theme);
      if (scheme === before) return;
      const report = vt.colorSchemeReport(scheme);
      if (report.length > 0) this.queueReply(vt, report);
    });
  }

  /**
   * Change the native page budget now and across resets and restores. Lowering it may permanently evict
   * history. Zero discards all history. Infinity leaves the row target in charge.
   */
  setScrollbackBytes(bytes: number): void {
    this.call((vt) => {
      vt.setScrollbackBytes(bytes);
      this.scrollbackBytes = bytes;
      this.lastLines = undefined;
    });
  }

  /** Start over for another stream: nothing of the last one stays, not even a sequence it left unfinished. */
  reset(): void {
    const { cols, rows, _ghostty: ghostty } = this.current;
    this.assertIdle();
    this.release();
    this.start(ghostty, cols, rows);
  }

  /** Free the terminal. Nothing can be called afterwards but this. */
  dispose(): void {
    if (!this.engine) return;
    this.assertIdle();
    this.release();
    this.activity.dispose();
    this.events.dispose();
    this.replies.dispose();
  }

  // ─── For the browser terminal and the session host ─────────────────────

  /** @internal The engine terminal, which `reset` and `restore` replace. */
  get vt(): EngineTerminal {
    // The browser and advanced integrations can also mutate through the raw terminal.
    // Once lent out, its state is no longer exclusively controlled by call().
    const current = this.current;
    this.exposed = true;
    this.lastView = undefined;
    return current;
  }

  private get current(): EngineTerminal {
    if (!this.engine) throw new Error("This terminal has been disposed.");
    return this.engine;
  }

  /** @internal Follow a reader through a mutation without lending it ownership of a pin. */
  followRow(row: number, mutate: () => void): number | null {
    this.assertIdle();
    return this.anchors.followRow(this.current, row, mutate);
  }

  /** @internal Keep selection references owned by the same terminal as the write and resize path. */
  setSelection(range: ScreenRange | null): void {
    this.assertIdle();
    (this.selection ??= new SelectionOwner()).set(this.current, range);
  }

  /** @internal Convert line feeds, or stop, from now on and after every reset. */
  setConvertEol(enabled: boolean): void {
    this.convertsEol = enabled;
    this.call((vt) => setModeDefault(this.ghostty.exports, vt.handle, GHOSTTY_MODE_LINEFEED, enabled));
  }

  /** @internal Forget the command that runs and stop tracking: a replay of another stream follows. */
  endCommands(): void {
    this.activity.fire("end");
    this.anchors.release();
    this.selection?.dropHidden();
    this.selection = undefined;
    this.statuses = undefined;
    this.programEnded = false;
    this.command = NO_COMMAND;
    this.commandIndex?.dispose();
    this.commandIndex = undefined;
  }

  /** End outstanding waits and active work at PTY exit. Keep completed commands for review. */
  endProgram(): void {
    this.assertIdle();
    if (this.programEnded) return;
    this.programEnded = true;
    this.command = NO_COMMAND;
    this.commandIndex?.end();
    this.statuses?.end();
    this.activity.fire("end");
  }

  // ─── The engine ────────────────────────────────────────────────────────

  private scrollbackConfig() {
    return { maxScrollback: this.options.scrollback ?? 10_000, maxScrollbackBytes: this.scrollbackBytes };
  }

  private start(ghostty: Ghostty, columns: number, rows: number): void {
    this.title = this.workingDirectory = "";
    this.adopt(ghostty.createTerminal({
      cols: columns, rows, ...this.scrollbackConfig(), graphemeWidthMethod: this.options.graphemeWidthMethod,
    }), false);
    // The size in pixels is not part of making a terminal.
    if (this.cell.width > 0 || this.cell.height > 0) this.call((vt) => vt.resize(columns, rows, this.cell));
  }

  /** Make `vt` this terminal: give it the options, and listen to it. */
  private adopt(vt: EngineTerminal, restored: boolean): void {
    this.engine = vt;
    this.exposed = false;
    const { exports } = this.ghostty;
    const { theme } = this;
    const { titleReport = false } = this.options;
    if (restored) {
      // A snapshot brings the limits and defaults of the terminal that made it. This one's replace them, but a mode
      // the program set stays as it is until the next reset.
      vt.configureScrollback(this.scrollbackConfig());
      keepingMode(vt, VtModes.GRAPHEME_CLUSTER, () =>
        measureText(exports, vt.handle, this.options.graphemeWidthMethod ?? DEFAULT_GRAPHEME_WIDTH_METHOD));
      keepingMode(vt, GHOSTTY_MODE_LINEFEED, () => setModeDefault(exports, vt.handle, GHOSTTY_MODE_LINEFEED, this.convertsEol));
    } else if (this.convertsEol) {
      setModeDefault(exports, vt.handle, GHOSTTY_MODE_LINEFEED, true);
    }
    // Before the first write, so a snapshot taken between two writes has what the first left unfinished.
    trackContinuation(exports, vt.handle);
    if (theme || restored) applyTheme(exports, vt.handle, theme ?? null);
    vt.setTitleReport(titleReport);
    this.effects = this.listen(vt);
  }

  /** Let go of the engine terminal and of everything that points into it. */
  private release(): void {
    const vt = this.current;
    this.hooks.release?.();
    this.endCommands();
    // Callbacks are unregistered while the handle is alive (`fn-table.ts`).
    this.effects?.dispose();
    this.keyEncoder?.dispose();
    this.mouseEncoder?.dispose();
    this.linesReader?.dispose();
    this.effects = this.keyEncoder = this.mouseEncoder = this.linesReader = this.lastLines = this.lastView = undefined;
    this.engine = undefined;
    vt.dispose();
  }

  /** The engine's callbacks. Each copies what it is given into the outbox: the engine is parsing (`vt/effects.ts`). */
  private listen(vt: EngineTerminal): InstalledEffects {
    return installEffects(this.ghostty.exports, vt.handle, {
      onWritePty: (bytes) => {
        if (this.pasted) this.pasted.push(bytes);
        else this.queueReply(vt, bytes);
      },
      onBell: () => this.report({ type: "bell" }),
      onTitleChanged: () => this.reportTitle(vt.getTitle()),
      onPwdChanged: () => this.reportWorkingDirectory(vt.getPwd()),
      onProgressReport: (progress) => this.report({ type: "progress", progress }),
      onProgramStatus: (status) => this.report({ type: "program-status", status }),
      onNotification: (notification) => this.report({ type: "notification", notification }),
      onReset: () => {
        this.command = NO_COMMAND;
        // The engine has reset. A borrowed selection cannot be restored after this write.
        if (this.selection) {
          const selection = this.selection;
          this.selection = undefined;
          this.outbox.push(() => selection.dropHidden());
        }
        if (this.commandIndex?.active) this.outbox.push(this.commandIndex.stageInterrupt());
      },
      onShellStep: (step) => {
        if (this.programEnded) return;
        const { state, ended } = nextCommand(this.command, step, (this.options.now ?? Date.now)());
        this.command = state;
        // The history moves on with the events, so whoever hears of a command finds it there as the last one.
        const history = this.commandIndex;
        if (history?.active) this.outbox.push(history.stage(step.kind, state, ended));
        this.report({ type: "shell-step", step });
        if (ended) this.report({ type: "command", command: ended });
      },
      onRenderHold: (held) => {
        try {
          this.hooks.renderHold?.(held);
        } catch (error) {
          // A failed render-state capture must not unwind the parser or lose the rest of this write.
          this.outbox.push(() => { throw error; });
        }
      },
      reportSize: () => ({ columns: vt.cols, rows: vt.rows, cellWidth: this.cell.width, cellHeight: this.cell.height }),
      reportColorScheme: () => (this.theme ? themeScheme(this.theme) : null),
      // DA1 says there is a clipboard (52) while a write can be granted, and is the engine's own otherwise.
      reportDeviceFeatures: () => (this.options.clipboardWrite ? [GHOSTTY_DA_FEATURE_ANSI_COLOR, GHOSTTY_DA_FEATURE_CLIPBOARD] : null),
      onClipboardWrite: (write) => {
        try {
          return this.options.clipboardWrite?.(write) ?? "unsupported";
        } catch (error) {
          // An exception must not cross the engine's frames. Whoever made the call gets it.
          this.outbox.push(() => { throw error; });
          return "io_error";
        }
      },
    });
  }

  private queueReply(source: EngineTerminal, bytes: Uint8Array): void {
    if (this.programEnded) return;
    this.outbox.push(() => {
      if (!this.programEnded && this.engine === source) this.replies.fire(bytes);
    });
  }

  private report(event: TerminalEvent): void {
    // The waiters, public listeners and browser all share one value. Program reports and
    // notifications are already frozen when copied out of the callback.
    if (event.type === "shell-step") Object.freeze(event.step);
    else if (event.type === "command") Object.freeze(event.command);
    else if (event.type === "progress") Object.freeze(event.progress);
    Object.freeze(event);
    const source = this.engine;
    this.outbox.push(() => {
      if (this.engine !== source) return;
      if (this.programEnded && (event.type === "program-status" || event.type === "notification"
          || event.type === "shell-step" || event.type === "command")) return;
      if (event.type === "program-status") (this.statuses ??= new ProgramStatuses()).report(event.status);
      else if (event.type === "shell-step" && event.step.kind === "prompt") this.statuses?.end();
      this.activity.fire(event);
      this.events.fire(event);
    });
  }

  /** The engine signals a title each time a program sets one, also when it is the same. */
  private reportTitle(title: string): void {
    if (title === this.title) return;
    this.title = title;
    this.report({ type: "title", title });
  }

  private reportWorkingDirectory(workingDirectory: string): void {
    if (workingDirectory === this.workingDirectory) return;
    this.workingDirectory = workingDirectory;
    this.report({ type: "working-directory", workingDirectory });
  }

  /** Every use of the engine: one at a time, and then its listeners hear what it caused. */
  private call<T>(operation: (vt: EngineTerminal) => T): T {
    const vt = this.current;
    this.assertIdle();
    // Invalidate before entering the engine, including on failed or reentrant operations.
    this.lastView = undefined;
    this.busy = true;
    try {
      return operation(vt);
    } finally {
      this.busy = false;
      if (this.outbox.length > 0) this.deliver();
    }
  }

  private assertIdle(): void {
    if (this.busy) throw new Error("The terminal is parsing output: clipboardWrite must return before the terminal is used again.");
  }

  /**
   * Run the outbox. A listener's own calls add to its end, and this loop gets to them. One that throws keeps nobody
   * else from hearing the rest; the first error goes to whoever made the call.
   */
  private deliver(): void {
    if (this.delivering) return;
    this.delivering = true;
    const errors: unknown[] = [];
    for (const next of this.outbox) {
      try {
        next();
      } catch (error) {
        errors.push(error);
      }
    }
    this.outbox.length = 0;
    this.delivering = false;
    if (errors.length > 0) throw errors[0];
  }

  private linkAt(vt: EngineTerminal, x: number, y: number): string | null {
    const ref = vt.gridRef({ tag: PointTag.SCREEN, x, y });
    try {
      return ref?.hyperlinkUri() ?? null;
    } finally {
      ref?.dispose();
    }
  }

  /** The encoder works in pixels: the middle of the cell, with the cell's size or, when it is not known, one by one. */
  private encodeMouse(vt: EngineTerminal, input: MouseInput | WheelInput): Uint8Array {
    const encoder = (this.mouseEncoder ??= this.ghostty.createMouseEncoder());
    const width = this.cell.width || 1;
    const height = this.cell.height || 1;
    encoder.syncFromTerminal(vt.handle);
    encoder.setSize({ screenWidth: vt.cols * width, screenHeight: vt.rows * height, cellWidth: width, cellHeight: height });
    const at = { mods: modBits(input.modifiers), x: (input.x + 0.5) * width, y: (input.y + 0.5) * height };
    if (input.type === "wheel") {
      encoder.setAnyButtonPressed(false);
      return encoder.encodeWheel(at, input.rows ?? 0, input.columns ?? 0) ?? new Uint8Array();
    }
    const { action, button } = input;
    encoder.setAnyButtonPressed(action === "press" || (action === "move" && button !== undefined));
    return encoder.encode({
      action: MOUSE_ACTIONS[action],
      button: button === undefined ? null : MOUSE_BUTTONS[button],
      ...at,
    }) ?? new Uint8Array();
  }
}

/** Run `change`, which also sets `mode`, and put the mode back. */
function keepingMode(vt: EngineTerminal, mode: Parameters<EngineTerminal["setMode"]>[0], change: () => void): void {
  const set = vt.getMode(mode);
  change();
  vt.setMode(mode, set);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}
