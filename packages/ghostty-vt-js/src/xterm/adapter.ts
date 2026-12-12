import { EventEmitter, type Terminal as NativeTerminal, type ITerminalOptions as NativeOptions } from '../browser-terminal/index.ts';

// The same list defines compile-time and runtime support. In particular, never silently accept screenReaderMode.
const supported = [
  'cols', 'rows', 'scrollback', 'cursorStyle', 'cursorBlink', 'disableStdin', 'macOptionIsMeta',
  'fontSize', 'fontFamily', 'theme', 'lineHeight', 'smoothScrollDuration', 'allowTransparency',
] as const satisfies readonly (keyof NativeOptions)[];

export type ITerminalOptions = Pick<NativeOptions, typeof supported[number]>;
type Grid = { cols: number; rows: number };
type Create = (options: NativeOptions) => Promise<NativeTerminal>;
type Operation = (terminal: NativeTerminal) => void;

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
  private readonly resizeEvent = new EventEmitter<Grid>();
  private readonly title = new EventEmitter<string>();
  private readonly bell = new EventEmitter<void>();
  private readonly selection = new EventEmitter<void>();
  private readonly startup = Promise.withResolvers<void>();
  private readonly pending: Operation[] = [];
  private pendingBytes = 0;
  private terminal?: NativeTerminal;
  private state: 'new' | 'opening' | 'open' | 'failed' | 'disposed' = 'new';

  readonly onData = this.data.event;
  readonly onResize = this.resizeEvent.event;
  readonly onTitleChange = this.title.event;
  readonly onBell = this.bell.event;
  readonly onSelectionChange = this.selection.event;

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
    this.create = create;
  }

  get cols(): number { return this.terminal?.cols ?? this.initial.cols; }
  get rows(): number { return this.terminal?.rows ?? this.initial.rows; }
  get buffer(): Pick<NativeTerminal['buffer'], 'active'> {
    if (!this.terminal) throw new Error('Await terminal.ready before reading the buffer');
    return this.terminal.buffer;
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
      terminal.onData(value => this.data.fire(value));
      terminal.onResize(value => this.resizeEvent.fire(value));
      terminal.onTitleChange(value => this.title.fire(value));
      terminal.onBell(() => this.bell.fire());
      terminal.onSelectionChange(() => this.selection.fire());
      terminal.open(parent);
      // A listener may enqueue another operation or dispose the pane during startup.
      for (const apply of this.pending) apply(terminal);
      if (!this.terminal) return;
      this.pending.length = this.pendingBytes = 0;
      this.state = 'open';
      this.startup.resolve();
    } catch (error) {
      if (this.state === 'disposed') return;
      this.state = 'failed';
      this.startup.reject(error);
      this.release();
    }
  }

  private enqueue(apply: Operation, bytes = 0): void {
    if (this.state === 'disposed') return;
    if (this.state === 'failed') throw new Error('Terminal failed to open');
    if (this.state === 'open') return apply(this.terminal!);
    if (this.pending.length >= 8192 || this.pendingBytes + bytes > 4 * 1024 * 1024) {
      throw new RangeError('Terminal startup queue full. Await terminal.ready before continuing.');
    }
    this.pending.push(apply);
    this.pendingBytes += bytes;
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
    let data: string | Uint8Array;
    this.enqueue(term => line ? term.writeln(data, done) : term.write(data, done), bytes);
    data = typeof input === 'string' ? input : new Uint8Array(input);
  }

  write(input: string | Uint8Array, done?: () => void): void { this.output(false, input, done); }
  writeln(input: string | Uint8Array, done?: () => void): void { this.output(true, input, done); }

  resize(cols: number, rows: number): void {
    const next = grid(cols, rows);
    this.enqueue(term => term.resize(next.cols, next.rows));
  }

  /** One explicit standalone fit. Host-managed sessions must use the native proposal/decision API. */
  fit(): void { this.enqueue(term => term.applyGeometry(term.proposal)); }
  focus(): void { this.enqueue(term => term.focus()); }
  blur(): void { this.enqueue(term => term.blur()); }
  getSelection(): string { return this.terminal?.getSelection() ?? ''; }
  hasSelection(): boolean { return this.terminal?.hasSelection() ?? false; }
  clearSelection(): void { this.terminal?.clearSelection(); }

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
    this.resizeEvent.dispose();
    this.title.dispose();
    this.bell.dispose();
    this.selection.dispose();
    this.terminal?.dispose();
    this.terminal = undefined;
  }
}
