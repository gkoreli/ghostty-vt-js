import { EventEmitter, type IBufferRange, type Terminal as NativeTerminal, type ITerminalOptions as NativeOptions } from '../browser-terminal/index.ts';
import { bufferView } from './buffer.ts';

// The same list defines compile-time and runtime support. In particular, never silently accept screenReaderMode.
const supported = [
  'cols', 'rows', 'scrollback', 'cursorStyle', 'cursorBlink', 'disableStdin', 'macOptionIsMeta', 'convertEol',
  'fontSize', 'fontFamily', 'theme', 'lineHeight', 'smoothScrollDuration', 'allowTransparency',
] as const satisfies readonly (keyof NativeOptions)[];

export type ITerminalOptions = Pick<NativeOptions, typeof supported[number]>;
/** Addons receive the public migration subset, including before open(). */
export interface ITerminalAddon {
  activate(terminal: Adapter): void;
  dispose(): void;
}
type Grid = { cols: number; rows: number };
type Create = (options: NativeOptions) => Promise<NativeTerminal>;
type Operation = (terminal: NativeTerminal) => void;

function integers(...values: number[]): void {
  if (!values.every(Number.isSafeInteger)) throw new RangeError('Terminal coordinates and counts must be integers');
}

function grid(cols: number, rows: number): Grid {
  if (![cols, rows].every(value => Number.isSafeInteger(value) && value <= 65535)) {
    throw new RangeError('Terminal grid dimensions must be integers up to 65535');
  }
  return { cols: Math.max(2, cols), rows: Math.max(1, rows) };
}

/**
 * Only the queue before mounting lives here. The native terminal owns parsing, write completion, resize ordering,
 * and measurement. Delegate directly once mounted. No parser, renderer or private xterm services live here.
 */
export class Adapter {
  private readonly create: Create;
  private readonly initial: NativeOptions & Grid;
  private readonly data = new EventEmitter<string>();
  private readonly binary = new EventEmitter<string>();
  readonly options: { disableStdin: boolean; convertEol: boolean };
  private readonly resizeEvent = new EventEmitter<Grid>();
  private readonly title = new EventEmitter<string>();
  private readonly bell = new EventEmitter<void>();
  private readonly selection = new EventEmitter<void>();
  private readonly parsed = new EventEmitter<void>();
  private readonly render = new EventEmitter<{ start: number; end: number }>();
  private readonly addons = new Set<() => void>();
  private readonly startup = Promise.withResolvers<void>();
  private readonly pending: Operation[] = [];
  private pendingBytes = 0;
  private terminal?: NativeTerminal;
  private state: 'new' | 'opening' | 'open' | 'failed' | 'disposed' = 'new';

  readonly onData = this.data.event;
  readonly onBinary = this.binary.event;
  readonly onResize = this.resizeEvent.event;
  readonly onTitleChange = this.title.event;
  readonly onBell = this.bell.event;
  readonly onSelectionChange = this.selection.event;
  readonly onWriteParsed = this.parsed.event;
  readonly onRender = this.render.event;

  /** Resolves after mount and submission of pending operations. Write callbacks indicate parsing, not paint. */
  readonly ready = this.startup.promise;

  constructor(options: ITerminalOptions, create: Create) {
    for (const key of Object.keys(options)) {
      if (!supported.some(name => name === key)) throw new Error('Unsupported /xterm option: ' + key);
    }
    const scrollback = options.scrollback ?? 1000;
    if (!Number.isSafeInteger(scrollback) || scrollback < 0 || scrollback >= 0xffff_ffff) {
      throw new RangeError('Invalid scrollback target');
    }
    this.initial = {
      ...options, ...grid(options.cols ?? 80, options.rows ?? 24), scrollback,
      fontFamily: options.fontFamily ?? 'monospace', lineHeight: options.lineHeight ?? 1,
      smoothScrollDuration: options.smoothScrollDuration ?? 0, padding: 0,
    };
    // The adapter can change while WASM loads. Keep the original constructor values intact
    // and replay each change in order with the pending input and output.
    this.options = new Proxy({
      disableStdin: options.disableStdin ?? false,
      convertEol: options.convertEol ?? false,
    }, {
      set: (current, key, value) => {
        if (key !== 'disableStdin' && key !== 'convertEol') throw new Error('Unsupported mutable /xterm option: ' + String(key));
        if (typeof value !== 'boolean') throw new TypeError(key + ' requires a boolean');
        if (current[key] !== value) {
          this.enqueue(term => { term.options[key] = value; });
          current[key] = value;
        }
        return true;
      },
    });
    this.create = create;
  }

  get cols(): number { return this.terminal?.cols ?? this.initial.cols; }
  get rows(): number { return this.terminal?.rows ?? this.initial.rows; }
  private buffers?: ReturnType<typeof bufferView>;
  get buffer(): ReturnType<typeof bufferView> {
    if (!this.terminal) throw new Error('Await terminal.ready before reading the buffer');
    return this.buffers ??= bufferView(this.terminal.buffer);
  }

  open(parent: HTMLElement): Promise<void> {
    if (this.state !== 'new') throw new Error('Cannot open terminal in state ' + this.state);
    this.state = 'opening';
    void this.mount(parent);
    return this.ready;
  }

  private async mount(parent: HTMLElement): Promise<void> {
    try {
      const terminal = await this.create(this.initial);
      if (this.state === 'disposed') {
        terminal.dispose();
        return;
      }
      this.terminal = terminal;
      // xterm's disableStdin suppresses replies too. The native API preserves them for session hosts.
      terminal.onPtyData(({ data, binary }) => {
        if (!terminal.options.disableStdin) (binary ? this.binary : this.data).fire(data);
      });
      terminal.onResize(value => this.resizeEvent.fire(value));
      terminal.onTitleChange(value => this.title.fire(value));
      terminal.onBell(() => this.bell.fire());
      terminal.onSelectionChange(() => this.selection.fire());
      terminal.onWriteParsed(() => this.parsed.fire());
      terminal.open(parent);
      terminal.onRender(rows => this.render.fire(rows));
      // A listener may enqueue another operation or dispose the pane during startup.
      for (const apply of this.pending) apply(terminal);
      if (!this.terminal) return;
      this.pending.length = this.pendingBytes = 0;
      this.state = 'open';
      this.startup.resolve();
    } catch (error) {
      if (this.state === 'disposed') return;
      this.state = 'failed';
      try { this.release(); }
      catch (cleanup) {
        this.startup.reject(new AggregateError([error, cleanup], 'Terminal mount and cleanup failed'));
        return;
      }
      this.startup.reject(error);
    }
  }

  private enqueue(apply: Operation, bytes = 0): void {
    if (this.state === 'disposed') return;
    if (this.state === 'open') return apply(this.terminal!);
    this.checkCapacity(bytes);
    this.pending.push(apply);
    this.pendingBytes += bytes;
  }

  private checkCapacity(bytes: number): void {
    if (this.state === 'failed') throw new Error('Terminal failed to open');
    if (this.pending.length >= 8192 || this.pendingBytes + bytes > 4 * 1024 * 1024) {
      throw new RangeError('Terminal startup queue full. Await terminal.ready before continuing.');
    }
  }

  private output(line: boolean, input: string | Uint8Array, done?: () => void): void {
    if (this.state === 'disposed') return;
    if (this.state === 'open') {
      if (line) this.terminal!.writeln(input, done);
      else this.terminal!.write(input, done);
      return;
    }
    const bytes = typeof input === 'string' ? input.length * 2 : input.byteLength;
    // A caller may reuse its typed array before the WASM load completes. Copy only after the capacity check.
    if (typeof input !== 'string') this.checkCapacity(bytes);
    const data = typeof input === 'string' ? input : new Uint8Array(input);
    this.enqueue(term => line ? term.writeln(data, done) : term.write(data, done), bytes);
  }

  write(input: string | Uint8Array, done?: () => void): void { this.output(false, input, done); }
  writeln(input: string | Uint8Array, done?: () => void): void { this.output(true, input, done); }

  /** Both forms are outbound. Native input(data, false) would instead write to the display. */
  input(data: string, wasUserInput = true): void {
    if (this.options.disableStdin) return;
    this.enqueue(term => {
      if (wasUserInput) {
        term.scrollToBottom();
        term.clearSelection();
      }
      this.data.fire(data);
    }, data.length * 2);
  }

  /** Ghostty encodes the paste under the program's current modes and enforces paste protection. */
  paste(data: string): void {
    if (!this.options.disableStdin) this.enqueue(term => term.paste(data), data.length * 2);
  }

  resize(cols: number, rows: number): void {
    const next = grid(cols, rows);
    this.enqueue(term => term.resize(next.cols, next.rows));
  }

  /** One explicit standalone fit. Host-managed sessions must use the native proposal/decision API. */
  fit(): void { this.enqueue(term => term.applyGeometry(term.proposal)); }
  proposeDimensions(): Grid | undefined { return this.terminal?.proposal; }
  focus(): void { this.enqueue(term => term.focus()); }
  blur(): void { this.enqueue(term => term.blur()); }
  scrollLines(amount: number): void {
    integers(amount);
    this.enqueue(term => term.scrollLines(amount));
  }
  /** xterm keeps one row of context between pages. */
  scrollPages(count: number): void {
    integers(count);
    this.enqueue(term => term.scrollLines(count * (term.rows - 1)));
  }
  scrollToLine(line: number): void {
    integers(line);
    this.enqueue(term => term.scrollToLine(line));
  }
  scrollToTop(): void { this.enqueue(term => term.scrollToTop()); }
  scrollToBottom(): void { this.enqueue(term => term.scrollToBottom()); }
  select(column: number, row: number, length: number): void {
    integers(column, row, length);
    this.enqueue(term => term.select(column, row, length));
  }
  selectLines(start: number, end: number): void {
    integers(start, end);
    this.enqueue(term => term.selectLines(Math.max(0, start), Math.min(end, term.buffer.active.length - 1)));
  }
  /** Include blank rows too. Native selectAll() ends at the last content cell. */
  selectAll(): void { this.enqueue(term => term.selectLines(0, term.buffer.active.length - 1)); }
  getSelection(): string { return this.terminal?.getSelection() ?? ''; }
  getSelectionPosition(): IBufferRange | undefined {
    const range = this.terminal?.getSelectionPosition();
    // Ghostty includes the final cell. xterm returns the boundary after it, even at the right margin.
    if (range) return { start: range.start, end: { x: range.end.x + 1, y: range.end.y } };
  }
  hasSelection(): boolean { return this.terminal?.hasSelection() ?? false; }
  clearSelection(): void { this.enqueue(term => term.clearSelection()); }

  /** Activate immediately. Manual disposal removes the addon from terminal teardown. */
  loadAddon(addon: ITerminalAddon): void {
    if (this.state === 'disposed' || this.state === 'failed') throw new Error('Cannot load addon in state ' + this.state);
    const dispose = addon.dispose.bind(addon);
    const addons = this.addons;
    const release = () => { if (addons.delete(release)) dispose(); };
    addon.dispose = release;
    addons.add(release);
    try { addon.activate(this); }
    catch (error) {
      release();
      throw error;
    }
  }

  dispose(): void {
    if (this.state === 'disposed') return;
    if (this.state === 'new' || this.state === 'opening') {
      // An unmounted pane can disappear before consumers await readiness. ready itself still rejects.
      void this.ready.catch(() => {});
      this.startup.reject(new DOMException('Terminal disposed before opening', 'AbortError'));
    }
    this.state = 'disposed';
    this.release();
  }

  private release(): void {
    this.pending.length = this.pendingBytes = 0;
    this.data.dispose();
    this.binary.dispose();
    this.resizeEvent.dispose();
    this.title.dispose();
    this.bell.dispose();
    this.selection.dispose();
    this.parsed.dispose();
    this.render.dispose();
    this.terminal?.dispose();
    this.terminal = undefined;
    this.buffers = undefined;
    const errors: unknown[] = [];
    for (const dispose of [...this.addons].reverse()) {
      try { dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Failed to dispose terminal addons');
  }
}
