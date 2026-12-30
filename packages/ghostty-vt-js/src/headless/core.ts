import { joinBytes } from "../domain/bytes.ts";
import { ProgramStatuses, type ProgramStatus } from "../domain/program.ts";
import { TerminalAnchors } from "../engine/vt/anchors.ts";
import { SelectionOwner } from "../engine/vt/selection.ts";
import { CommandTracker } from "../engine/vt/command-tracker.ts";
import type { CommandHistory, CommandIndexOptions } from "../domain/command-index.ts";
import type { ClipboardWrite, ClipboardWriteResult } from "../domain/clipboard.ts";
import { isTerminalSize } from "../domain/size.ts";
import { EventEmitter, type IEvent } from "../domain/event-emitter.ts";
import type { TerminalEvent } from "../domain/events.ts";
import { readTerminalMemory } from "../wasm/terminal-memory.ts";
import { TerminalSearch } from "../wasm/search.ts";
import type { ScreenRange } from "../domain/screen-range.ts";
import { NO_COMMAND, nextCommand, type CommandState } from "../domain/shell.ts";
import { themeScheme, type ITheme } from "../domain/theme.ts";
import type { NativeEngine, NativeTerminal as EngineTerminal } from "../engine/instance.ts";
import { VtModes } from "../engine/types.ts";
import { applyTheme } from "../engine/vt/colors.ts";
import { installEffects, type InstalledEffects } from "../engine/vt/effects.ts";
import {
  GHOSTTY_DA_FEATURE_ANSI_COLOR,
  GHOSTTY_DA_FEATURE_CLIPBOARD,
  GHOSTTY_MODE_LINEFEED,
} from "../wasm/abi.ts";
import { pasteText } from "../wasm/paste.ts";
import { viewportTop } from "../wasm/prompts.ts";
import { trackContinuation } from "../wasm/snapshot.ts";
import { DEFAULT_GRAPHEME_WIDTH_METHOD, measureText, setModeDefault, type GraphemeWidthMethod } from "../wasm/terminal.ts";
import type { TerminalRevisions } from "./observe.ts";

/** @internal Only mutations and ordered events can wake a wait. */
export type TerminalActivity = TerminalEvent | "write" | "view" | "end";

const copyReply = (bytes: Uint8Array): Uint8Array => new Uint8Array(bytes);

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
  /** Time command starts and ends in finite milliseconds. Default `Date.now`.
   * A clock failure interrupts the pair and is reported after the write finishes. */
  readonly now?: () => number;
}

/** @internal What the browser terminal does at moments its core alone sees. */
export interface HeadlessTerminalHooks {
  /** The engine terminal is about to be freed: let go of what points into it. */
  release?(): void;
  /** Synchronized output (mode 2026) began or ended. Runs while the terminal parses. */
  renderHold?(held: boolean): void;
}

/** The single headless owner of a terminal, its effects and all mutations.
 * A browser draws this state directly. HeadlessTerminal adds the readers a
 * non-graphical consumer uses instead (ADR-045). No second engine or event loop.
 */
export class HeadlessTerminalCore<V extends EngineTerminal = EngineTerminal> {
  /** What the program told its terminal. */
  readonly onEvent: IEvent<TerminalEvent>;
  /**
   * What the terminal answers its program: cursor position, sizes, colors, capabilities. Write it to the program's
   * input. Each listener owns its bytes. Nothing answers when nobody listens, and some programs then wait.
   */
  readonly onReply: IEvent<Uint8Array>;

  // Keep the factory for replacements only while this stream is live.
  private instance?: NativeEngine<V>;
  protected get ghostty(): NativeEngine<V> {
    if (!this.instance) throw new Error("This terminal has been disposed.");
    return this.instance;
  }
  // Read again whenever an engine terminal starts, so an owner whose options change can give getters.
  private readonly options: HeadlessTerminalOptions;
  private readonly hooks: HeadlessTerminalHooks;
  private readonly events = new EventEmitter<TerminalEvent>();
  private readonly replies = new EventEmitter<Uint8Array>();

  private engine?: V;
  private effects?: InstalledEffects;

  private theme: ITheme | undefined;
  private cell: CellPixels;
  private convertsEol: boolean;
  private scrollbackBytes: number;
  private title = "";
  private reportedDirectory = "";
  private readonly anchors = new TerminalAnchors();
  private selection?: SelectionOwner;
  private programEnded = false;
  private command: CommandState = NO_COMMAND;
  private commandIndex?: CommandTracker;
  private statuses?: ProgramStatuses;
  private readonly activity = new EventEmitter<TerminalActivity>();
  /** Only terminals with programmatic readers install a revision source. */
  declare protected readonly revisions?: TerminalRevisions;

  /** Current OSC 7501 records with inherited app names, oldest update first. */
  get programs(): readonly ProgramStatus[] { return this.statuses?.values() ?? []; }

  /** @internal Observation for until(). Never poll or parse a second copy of the stream. */
  readonly onActivity: IEvent<TerminalActivity> = listener => {
    this.assertReadable();
    if (this.programEnded) throw new Error("Terminal observation ended");
    return this.activity.event(listener);
  };

  protected assertReadable(): void {
    this.assertIdle();
    if (!this.engine) throw new Error("This terminal has been disposed.");
  }

  /** The engine is in a call. Its callbacks run then, and it takes no other call (`terminal.h`). */
  private busy = false;
  /** What the call caused, for after it. */
  private readonly outbox: (() => void)[] = [];
  private delivering = false;
  /** The bytes of the paste in progress. The engine writes them where it writes replies. */
  private pasted?: Uint8Array[];

  /** @internal Programs call `createHeadlessTerminal` or `Engine.createTerminal`. */
  constructor(ghostty: NativeEngine<V>, options: HeadlessTerminalOptions = {}, hooks: HeadlessTerminalHooks = {}) {
    this.onEvent = this.events.event;
    this.onReply = this.replies.event;
    this.options = options;
    this.scrollbackBytes = options.scrollbackBytes ?? Infinity;
    this.hooks = hooks;
    this.theme = options.theme;
    this.cell = Object.freeze({ ...(options.cellPixels ?? { width: 0, height: 0 }) });
    this.convertsEol = options.convertEol ?? false;
    this.instance = ghostty;
    this.start(options.columns ?? 80, options.rows ?? 24);
  }

  // ─── What it is ────────────────────────────────────────────────────────

  /** The raw directory reported by the running program, or "" if unknown.
   * OSC 7 typically supplies a file URI, OSC 9;9 and OSC 1337 a bare path. */
  get workingDirectory(): string {
    this.assertReadable();
    return this.reportedDirectory;
  }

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
    if (this.revisions?.outputCompletion) throw new Error("Terminal output has ended");
    this.call((vt) => {
      const tracker = this.commandIndex;
      const afterOsc = !this.programEnded && tracker?.active ? tracker.afterOsc : undefined;
      const selection = this.selection;
      // The input owner knows whether any bytes were accepted, even if
      // selection scratch or a clipboard decision detached the source.
      let written: boolean;
      if (!selection) written = vt.writeObserved(data, afterOsc, this.beforeReflow);
      else {
        let prepared = false;
        try {
          written = vt.writeObserved(data, afterOsc, this.beforeReflow, () => {
            selection.beforeWrite(vt);
            prepared = true;
          });
        } finally {
          if (prepared && this.selection === selection) selection.afterWrite(vt);
        }
      }
      if (written) this.changed("write");
    });
  }

  /** Waiters inspect every committed mutation in order. Passive readers need
   * only a wakeup and the latest revision, never a closure per write. */
  private changed(kind: "write" | "view"): void {
    this.revisions?.advance(this.programEnded);
    if (this.activity.observed) {
      const source = this.engine;
      this.outbox.push(() => { if (this.engine === source) this.activity.fire(kind); });
    }
  }

  private readonly beforeReflow = () => this.anchors.beforeResize(this.current, this.selection, this.commandIndex);

  /** Sample both screens' native storage. Scans every page, so call between workloads. */
  memoryUsage() {
    return this.call(vt => readTerminalMemory(this.ghostty.exports, vt.handle));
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
      this.changed("view");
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
        return outcome === "refused" ? null : joinBytes(written);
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

  /** Bind an ID wait to this observation epoch. Retained evidence survives program exit. */
  protected commandObservation() {
    this.assertReadable();
    return { index: this.commandIndex, programEnded: this.programEnded };
  }

  /** Only a snapshot or replay source needs a second copy of unfinished input. */
  protected get exportsSnapshots(): boolean { return false; }

  /**
   * Become the terminal a snapshot holds. Size, history limit, theme and the other options stay this one's.
   *
   * @throws {Error} When the bytes are not a snapshot of this engine version. The terminal is then as it was.
   */
  restore(snapshot: Uint8Array): void {
    this.call(() => {
      const { terminal: vt } = this.ghostty.restoreTerminal(snapshot, { retainContinuation: this.exportsSnapshots });
      this.adopt(vt, true);
      this.reportTitle(vt.getTitle());
      this.reportWorkingDirectory(vt.getPwd());
      this.activity.fire("end");
    });
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────

  /** Change the size. The text is wrapped anew, and a program that asked to hear of sizes (mode 2048) gets a reply. */
  resize(columns: number, rows: number, cellPixels: CellPixels = this.cell): void {
    this.call((vt) => {
      if ((columns !== vt.cols || rows !== vt.rows) && isTerminalSize(columns, rows)) {
        this.beforeReflow();
      }
      vt.resize(columns, rows, cellPixels);
      this.cell = Object.freeze({ ...cellPixels });
      this.changed("view");
    });
  }

  /**
   * Change the colors it is drawn with. What the program chose for itself stays. A program that asked to hear of it
   * (mode 2031) gets a reply when dark turns to light, or light to dark.
   */
  setTheme(theme: ITheme): void {
    const before = this.theme && themeScheme(this.theme);
    this.call((vt) => {
      vt.invalidateScrollbackCache?.();
      applyTheme(this.ghostty.exports, vt.handle, theme);
      this.theme = theme;
      this.changed("view");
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
      this.changed("view");
    });
  }

  /** Start over for another stream: nothing of the last one stays, not even a sequence it left unfinished. */
  reset(): void {
    const { cols, rows } = this.current;
    this.assertIdle();
    this.start(cols, rows);
    this.activity.fire("end");
  }

  /** Free the terminal. Nothing can be called afterwards but this. */
  dispose(): void {
    if (!this.engine) return;
    this.assertIdle();
    this.release();
    this.instance = undefined;
    this.events.dispose();
    this.replies.dispose();
    // An end listener can throw or dispose again. All resources are already retired.
    try { this.activity.fire("end"); }
    finally { this.activity.dispose(); }
  }

  // ─── For the browser terminal and the session host ─────────────────────

  /** @internal The engine terminal, which `reset` and `restore` replace. */
  get vt(): V {
    return this.current;
  }

  private get current(): V {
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
    this.retireStream();
    this.activity.fire("end");
  }

  /** A replacement or disposal ends all observation of this stream, including
   * idle cursors. Program exit alone leaves the same grid available to read. */
  private retireStream(): void {
    this.revisions?.replace();
    this.anchors.release();
    this.selection?.dropHidden();
    this.selection = undefined;
    this.statuses = undefined;
    this.programEnded = false;
    this.command = NO_COMMAND;
    this.commandIndex?.dispose();
    this.commandIndex = undefined;
  }

  /** End program waits and active work at process exit. Output may still arrive. */
  endProgram(): void {
    this.assertIdle();
    if (this.programEnded) return;
    this.programEnded = true;
    this.command = NO_COMMAND;
    this.commandIndex?.end();
    this.statuses?.end();
    this.revisions?.advance(true);
    this.activity.fire("end");
  }

  // ─── The engine ────────────────────────────────────────────────────────

  private scrollbackConfig() {
    return { maxScrollback: this.options.scrollback ?? 10_000, maxScrollbackBytes: this.scrollbackBytes };
  }

  private start(columns: number, rows: number): void {
    this.adopt(this.ghostty.createTerminal({
      cols: columns, rows, ...this.scrollbackConfig(), graphemeWidthMethod: this.options.graphemeWidthMethod,
    }), false);
    this.title = this.reportedDirectory = "";
  }

  /** Finish configuring the replacement before retiring the old stream and its observers. */
  private adopt(vt: V, restored: boolean): void {
    let effects: InstalledEffects | undefined;
    try {
      this.configure(vt, restored);
      effects = this.listen(vt);
      // A snapshot brings its own geometry. A fresh terminal still needs the cell size in pixels.
      if (restored) vt.resize(this.columns, this.rows, this.cell);
      else if (this.cell.width > 0 || this.cell.height > 0) vt.resize(vt.cols, vt.rows, this.cell);
      if (this.engine) this.release();
    } catch (error) {
      effects?.dispose();
      vt.dispose();
      throw error;
    }
    this.engine = vt;
    this.effects = effects;
  }

  private configure(vt: EngineTerminal, restored: boolean): void {
    const { exports } = vt._ghostty;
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
    // A restored terminal already started tracking inside the decoder.
    if (!restored && this.exportsSnapshots) trackContinuation(exports, vt.handle);
    if (theme || restored) applyTheme(exports, vt.handle, theme ?? null);
    vt.setTitleReport(titleReport);
  }

  /** Release optional readers before their underlying terminal is freed. */
  protected releaseReaders?(): void;

  /** Let go of the engine terminal and of everything that points into it. */
  private release(): void {
    const vt = this.current;
    this.hooks.release?.();
    this.retireStream();
    // Callbacks are unregistered while the handle is alive (`fn-table.ts`).
    this.effects?.dispose();
    this.releaseReaders?.();
    this.effects = undefined;
    this.engine = undefined;
    vt.dispose();
  }

  /** The engine's callbacks. Each copies what it is given into the outbox: the engine is parsing (`vt/effects.ts`). */
  private listen(vt: EngineTerminal): InstalledEffects {
    return installEffects(vt._ghostty.exports, vt.handle, {
      onError: error => this.outbox.push(() => { throw error; }),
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
        // RIS clears both values without the ordinary change callbacks
        // (terminal.h, GhosttyTerminalResetFn). DECSTR retains them.
        this.reportTitle("");
        this.reportWorkingDirectory("");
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
        let time = 0;
        if (step.kind === "output" || (step.kind === "end" && this.command.running)) {
          try {
            time = (this.options.now ?? Date.now)();
            if (!Number.isFinite(time)) throw new RangeError("Invalid command time");
          } catch (error) {
            // Keep the shell report. Never pair it with a timestamp from a
            // different clock or let the next end finish an earlier command.
            this.command = NO_COMMAND;
            if (this.commandIndex?.active) this.outbox.push(this.commandIndex.stageInterrupt());
            this.report({ type: "shell-step", step });
            throw error;
          }
        }
        const { state, ended } = nextCommand(this.command, step, time);
        this.command = state;
        // The history moves on with the events, so whoever hears of a command finds it there as the last one.
        const history = this.commandIndex;
        if (history?.active) this.outbox.push(history.stage(step.kind, state, ended));
        this.report({ type: "shell-step", step });
        if (ended) this.report({ type: "command", command: ended });
      },
      onRenderHold: (held) => {
        // Resizing a candidate ends its hold. The display still belongs to the previous terminal.
        if (this.engine !== vt) return;
        this.hooks.renderHold?.(held);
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
    if (this.programEnded && this.engine === source) return;
    this.outbox.push(() => {
      // The effect and color-scheme readers already copied the native bytes.
      // Keep the single copy for one recipient and isolate multiple readers.
      if (!this.programEnded && this.engine === source) this.replies.fireOwned(bytes, copyReply);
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
    if (workingDirectory === this.reportedDirectory) return;
    this.reportedDirectory = workingDirectory;
    this.report({ type: "working-directory", workingDirectory });
  }

  /** Every use of the engine: one at a time, and then its listeners hear what it caused. */
  protected call<T>(operation: (vt: V) => T): T {
    const vt = this.current;
    this.assertIdle();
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

  /** A boundary reported by a listener follows all effects of the write it is handling. */
  protected afterEffects(action: () => void): void {
    if (this.busy || this.delivering) this.outbox.push(action);
    else action();
  }

  /**
   * Run the outbox. A listener's own calls add to its end, and this loop gets to them. One that throws keeps nobody
   * else from hearing the rest; the first error goes to whoever made the call.
   */
  private deliver(): void {
    if (this.delivering) return;
    this.delivering = true;
    let first: { error: unknown } | undefined;
    for (const next of this.outbox) {
      try {
        next();
      } catch (error) {
        first ??= { error };
      }
    }
    this.outbox.length = 0;
    this.delivering = false;
    if (first) throw first.error;
  }

}

/** Run `change`, which also sets `mode`, and put the mode back. */
function keepingMode(vt: EngineTerminal, mode: Parameters<EngineTerminal["setMode"]>[0], change: () => void): void {
  const set = vt.getMode(mode);
  change();
  vt.setMode(mode, set);
}
