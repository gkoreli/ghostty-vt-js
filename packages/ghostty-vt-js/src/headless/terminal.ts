import { hexColor, type TerminalColors } from "../domain/color.ts";
import { historyDepth } from "../domain/scrollback.ts";
import type { WaitCondition } from "../domain/conditions.ts";
import type { MouseButtonName, MouseInput, TerminalInput, WheelInput } from "../domain/input.ts";
import { alternateScrollKeys, checkWheelTravel } from "../domain/wheel.ts";
import { copyScreen, sameLine, type CursorShape, type Screen, type ScreenLine } from "../domain/screen.ts";
import type { FormatOptions, ObservableTerminal, ObserveOptions, ScreenOptions, TerminalRevision, WaitOptions } from "../domain/reader.ts";
import type { KeyEncoder, NativeTerminal as EngineTerminal } from "../engine/instance.ts";
import { keyEvent, modBits } from "../engine/keys.ts";
import { PointTag, RenderStateDirty, VtModes } from "../engine/types.ts";
import { MouseAction, MouseButton, type MouseEncoder, wheelRouteFor } from "../engine/vt/mouse.ts";
import { ReplayReader, type Replay } from "../engine/vt/replay.ts";
import type { ReplayOptions } from "../domain/replay.ts";
import { ScreenLinesReader } from "../engine/vt/screen-lines.ts";
import {
  GHOSTTY_FORMATTER_EXTRA_PALETTE,
  GhosttyCursorStyle,
  GhosttyFormatterFormat,
  type GhosttyExports,
} from "../wasm/abi.ts";
import { formatTerminal, formatTerminalBytes, type FormatRequest } from "../wasm/formatter.ts";
import { cursorAtPrompt, viewportTop } from "../wasm/prompts.ts";
import { continuationKind, encodeSnapshot } from "../wasm/snapshot.ts";
import { HeadlessTerminalCore } from "./core.ts";
import { TerminalRevisions } from "./observe.ts";
import { waitFor } from "./until.ts";
export type { CellPixels, HeadlessTerminalHooks, HeadlessTerminalOptions, TerminalActivity } from "./core.ts";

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
 * Reads and mutations are synchronous. Events and replies reach their listeners in order, after the engine is done with the
 * call that caused them and before that call returns. So a listener may call anything here. What such a call causes in
 * turn is heard after what was already waiting.
 */
export class HeadlessTerminal<V extends EngineTerminal = EngineTerminal> extends HeadlessTerminalCore<V> implements ObservableTerminal {
  protected override readonly revisions = new TerminalRevisions();
  private keyEncoder?: KeyEncoder<V>;
  private mouseEncoder?: MouseEncoder;
  private linesReader?: ScreenLinesReader;
  private replayReader?: ReplayReader;
  /** The lines of the last {@link screen} without history. */
  private lastLines?: readonly ScreenLine[];
  /** A second observer of one write needs no second native frame. Only keep the live view. */
  private lastView?: Screen;
  /** A consecutive viewer can reuse one bounded result at exactly the same stream boundary. */
  private lastReplay?: Replay;
  private exposed = false;

  protected override get exportsSnapshots(): boolean { return true; }

  /** @internal The raw terminal can be changed outside this observer's lifetime. */
  override get vt(): V {
    const current = super.vt;
    this.revisions.retireCapture();
    this.exposed = true;
    this.lastReplay = undefined;
    this.lastView = undefined;
    return current;
  }

  protected override call<T>(operation: (vt: V) => T): T {
    this.lastReplay = undefined;
    this.lastView = undefined;
    return super.call(operation);
  }

  override setScrollbackBytes(bytes: number): void {
    super.setScrollbackBytes(bytes);
    this.lastLines = undefined;
  }

  protected override releaseReaders(): void {
    this.keyEncoder?.dispose();
    this.mouseEncoder?.dispose();
    this.linesReader?.dispose();
    this.replayReader?.dispose();
    this.replayReader = undefined;
    this.keyEncoder = this.mouseEncoder = this.linesReader = this.lastLines = this.lastView = undefined;
    this.lastReplay = undefined;
    this.exposed = false;
  }

  // ─── What it shows ─────────────────────────────────────────────────────

  /**
   * Capture before reading a prompt. The revision stays current through reads
   * and expires on the next write, view change, lifecycle boundary or disposal.
   * A headless terminal cannot see input sent separately to a PTY.
   */
  captureRevision(): TerminalRevision {
    this.assertReadable();
    if (this.exposed) throw new Error("Cannot track a revision after exposing the raw terminal");
    return this.revisions.capture();
  }

  /** Follow the current view without queuing intermediate screens. Read through
   * this terminal when the iterator yields. Exit still allows trailing output. */
  observe(options?: ObserveOptions) {
    this.assertReadable();
    return this.revisions.observe(options);
  }

  /** Wait for the first matching event or state, including transient events. */
  until<C extends WaitCondition>(condition: C, options?: WaitOptions) {
    return waitFor(this, condition, options, () => this.commandObservation(), this.revisions);
  }

  /**
   * Seal this stream after its last write. Process exit alone still permits
   * trailing output. Repeating this call is harmless. Reset or restore opens a new stream.
   * A partial character or control sequence stays exactly as the parser received it.
   */
  endOutput(): void {
    this.assertReadable();
    if (this.revisions.outputCompletion) return;
    const continuation = this.call(vt => continuationKind(this.ghostty.exports, vt.handle));
    const publish = this.revisions.endOutput(continuation);
    if (publish) this.afterEffects(publish);
  }

  /** What the terminal shows now. While its text stays in place, this reads only the rows that changed since the last call. */
  screen({ scrollback = 0 }: ScreenOptions = {}): Screen {
    if (scrollback === 0 && this.lastView) return copyScreen(this.lastView);
    return this.call((vt) => {
      const { exports } = this.ghostty;
      const view = viewportTop(exports, vt.handle);
      const above = historyDepth(scrollback, Math.min(view, 0xffff));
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
  format(options: FormatOptions = {}): string {
    return this.formatted(options, formatTerminal);
  }

  /** Like {@link format}, as owned UTF-8 bytes for a file, worker or transport. */
  formatBytes(options: FormatOptions = {}): Uint8Array {
    return this.formatted(options, formatTerminalBytes);
  }

  private formatted<T>(
    { format = "text", scrollback = 0, range, unwrap = false, trim = true, palette = true }: FormatOptions,
    read: (ex: GhosttyExports, handle: number, request: FormatRequest) => T,
  ): T {
    return this.call((vt) => {
      const { exports } = this.ghostty;
      if (!range) {
        const view = viewportTop(exports, vt.handle);
        range = {
          start: { x: 0, y: view - historyDepth(scrollback, view) },
          end: { x: vt.cols - 1, y: view + vt.rows - 1 },
          rectangle: false,
        };
      }
      return read(exports, vt.handle, {
        format: FORMATS[format],
        unwrap,
        trim,
        // As escape sequences the palette would replace the reader's.
        extras: format === "html" && palette ? GHOSTTY_FORMATTER_EXTRA_PALETTE : 0,
        range,
      });
    });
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
   * A sequence that makes any other terminal of the same size show what this one shows, with its modes, cursor, title
   * and history. It starts with a reset, so it does not matter what the other one showed.
   *
   * What is written next goes on from it, also when the last write ended in the middle of a sequence: the replay ends
   * with the start of it (up to 64 KiB). Use {@link replayBytes} if input can split a UTF-8 character.
   * It does not carry the palette, which is the viewer's, the saved cursor, the shell's marks
   * (OSC 133) or, while a full-screen program runs, the screen behind it. A {@link snapshot} does.
   */
  replay(options?: ReplayOptions): string {
    return this.readReplay(false, options).text;
  }

  /** The VT {@link replay} as owned bytes, including the exact unfinished UTF-8 prefix. Resume with a byte write. */
  replayBytes(options?: ReplayOptions): Uint8Array {
    return this.readReplay(true, options).bytes();
  }

  private readReplay(binary: boolean, options?: ReplayOptions): Replay {
    const previous = this.lastReplay;
    return this.call((vt) => {
      const value = (this.replayReader ??= new ReplayReader(vt)).read(binary, options, this.exposed ? undefined : previous);
      if (!this.exposed && value.reusable) this.lastReplay = value;
      return value;
    });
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
    const width = this.cellPixels.width || 1;
    const height = this.cellPixels.height || 1;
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
