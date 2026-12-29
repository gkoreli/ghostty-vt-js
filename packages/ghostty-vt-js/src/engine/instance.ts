// Portions originally derived from coder/ghostty-web (MIT — see ../browser-terminal/LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/ghostty.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: rewrote against the Ghostty C ABI in vendor/ghostty/include/ghostty/vt/*.h.

/**
 * @module engine/instance
 *
 * A NativeEngine owns one instance of the signed module. Its factory gives each
 * NativeTerminal the appropriate screen reader, including on restore.
 * GridRef and KeyEncoder belong to that same instance. A headless reader needs
 * neither DOM access nor a cache of rows for painting.
 */

import type { ColorScheme } from "../domain/color.ts";
import type { ScreenRange } from "../domain/screen-range.ts";
import { terminalSelection } from "../wasm/selection.ts";
import { reflow } from "./vt/reflow.ts";
import { isTerminalSize } from "../domain/size.ts";
import { writePoint } from "../wasm/point.ts";
import { allocZeroedBytes, freeBytes } from "../wasm/alloc.ts";
import * as TerminalData from "../wasm/abi/GhosttyTerminalData.ts";
import * as TerminalOption from "../wasm/abi/GhosttyTerminalOption.ts";
import {
  GhosttyGridRefLayout,
  GhosttyPointLayout,
  GhosttyStringLayout,
  GhosttyStyleLayout,
  GhosttyTerminalModeConfigLayout,
  GhosttyTerminalScrollViewportLayout,
  GHOSTTY_MODE_IN_BAND_SIZE_REPORTS,
  GHOSTTY_MODE_REVERSE_COLORS,
  GhosttyColorScheme,
  GhosttyFocusEvent,
  GhosttyKeyEncoderOption,
  type GhosttyTerminalData,
  GhosttyTerminalScrollViewportTag as ScrollViewportTag,
  type GhosttyExports,
} from "../wasm/abi.ts";
import { createHandle, readOutput, ScratchBuffer, setScalar, withMemory } from "../wasm/conventions.ts";
import { readString, readU8, readU16, readU32, readU64 } from "../wasm/memory.ts";
import {
  keepScrollback,
  newTerminal,
  setHistoryLimit,
  setScrollbackBytes,
  TerminalInput,
  type ScrollbackConfig,
  type TerminalConfig,
} from "../wasm/terminal.ts";
import { decodeSnapshot, engineVersion } from "../wasm/snapshot.ts";
import { check } from "../wasm/result.ts";
import { ptyString } from "./encoding.ts";
import {
  GhosttyResult,
  type KeyEvent as KeyEventInput,
  type Point,
  type RGB,
  RenderStateDirty,
  type Style,
  VtModes,
  type VtMode,
  vtMode,
} from "./types.ts";
import { setColors } from "./vt/colors.ts";
import { MouseEncoder } from "./vt/mouse.ts";
import { ScreenState, type RenderStateDeps } from "./vt/screen-state.ts";
import { readStyle } from "./vt/style.ts";

/** The engine takes both counts as `uint16_t`, and a call from JavaScript would wrap around a larger one. */
function assertGrid(cols: number, rows: number): void {
  if (!isTerminalSize(cols, rows)) throw new RangeError(`A terminal cannot be ${cols}×${rows}: both are 1 to 65,535.`);
}

/** Throw a `GhosttyError` naming the call and its `GhosttyResult` unless it succeeded (wasm/result.ts). */
const checkResult = check;

/** One WebAssembly instance. A replacement is always the same kind of terminal as its owner. */
type TerminalFactory<V> = (owner: NativeEngine, config: TerminalConfig, handle?: number) => V;

export class NativeEngine<V extends NativeTerminal = NativeTerminal> {
  /** @internal Direct access to WASM exports. Avoid using outside this module. */
  readonly exports: GhosttyExports;
  private cachedVersion?: string;

  private readonly terminal: TerminalFactory<V>;

  protected constructor(exports: GhosttyExports, terminal: TerminalFactory<V>) {
    this.exports = exports;
    this.terminal = terminal;
  }

  static fromInstance({ exports }: { exports: GhosttyExports }): NativeEngine {
    return new NativeEngine(exports, (owner, config, handle) => new NativeTerminal(owner, config, handle, ScreenState));
  }

  /**
   * Create a new {@link NativeTerminal} bound to this WASM instance.
   *
   * Wraps `ghostty_terminal_new(allocator, &handle, options)` from `terminal.h`.
   */
  createTerminal(opts: TerminalConfig = { cols: 80, rows: 24 }): V {
    return this.terminal(this, opts);
  }

  /**
   * Create a new {@link KeyEncoder} bound to this WASM instance.
   *
   * Wraps `ghostty_key_encoder_new(allocator, &handle)` from `key/encoder.h`.
   */
  createKeyEncoder(): KeyEncoder<V> {
    return new KeyEncoder<V>(this);
  }

  /**
   * Create a new {@link MouseEncoder} bound to this WASM instance.
   *
   * Wraps `ghostty_mouse_encoder_new(allocator, &handle)` from
   * `mouse/encoder.h`. One per terminal (the encoder is stateful); sync with
   * `syncFromTerminal()` before each encode. See `vt/mouse.ts`.
   */
  createMouseEncoder(): MouseEncoder {
    return new MouseEncoder({ exports: this.exports });
  }

  /**
   * Restore a {@link NativeTerminal} from a Ghostty snapshot ("GHOSTSNP"), such as the
   * first frame of a Rex `rex.data.terminal.v1` stream.
   *
   * Wraps the buffer or reader decoder, `_decode` and `_get(SOURCE_OFFSET)`
   * from `snapshot.h`. `bytes` may hold more than the snapshot: decoding stops at
   * the FINISH record and `consumed` says where the snapshot ended, so the
   * caller can feed the rest (live output) to `terminal.write()`.
   *
   * The restored terminal keeps the snapshot's size, screen, cursor, modes,
   * colors and scrollback. Its `cols`/`rows` are read back from the terminal.
   * Retain the continuation if this terminal will itself export snapshots or replays.
   *
   * @throws {Error} When the bytes are not a complete, valid snapshot
   *   (truncated input returns GHOSTTY_INVALID_VALUE per `snapshot.h`).
   */
  restoreTerminal(bytes: Uint8Array, { retainContinuation = false } = {}): { terminal: V; consumed: number } {
    const { terminal, consumed } = decodeSnapshot(this.exports, bytes, retainContinuation);
    return { terminal: this.terminal(this, { cols: 0, rows: 0 }, terminal), consumed };
  }

  /** The libghostty-vt version this instance runs (`GHOSTTY_BUILD_INFO_VERSION_STRING`): snapshots restore only into the same. */
  get version(): string {
    return (this.cachedVersion ??= engineVersion(this.exports));
  }
}

/** A terminal handle and its lazy native screen. Only the renderer needs decoded history rows. */
export class NativeTerminal<S extends ScreenState = ScreenState> {
  protected readonly ghostty: NativeEngine;
  private readonly State: new (deps: RenderStateDeps) => S;
  /** @internal */
  readonly handle: number;
  private _disposed = false;
  // A browser can stage a different row target for reset. Only the running grid's target applies here.
  private historyTarget = 0;

  /** Cached cols/rows. Re-read from the terminal after `resize()`. */
  private _cols: number;
  private _rows: number;
  private _cellWidthPx = 0;
  private _cellHeightPx = 0;

  /** Lazily created — see {@link renderState}. */
  protected _renderState?: S;

  protected readonly work: ScratchBuffer;
  private readonly input: TerminalInput;

  constructor(
    ghostty: NativeEngine,
    opts: TerminalConfig,
    adoptHandle: number | undefined,
    State: new (deps: RenderStateDeps) => S,
    scratchSize?: number,
  ) {
    this.State = State;
    this.ghostty = ghostty;
    this._cols = opts.cols;
    this._rows = opts.rows;
    this.work = new ScratchBuffer(ghostty.exports, scratchSize);
    this.input = new TerminalInput(ghostty.exports);
    if (adoptHandle !== undefined) {
      this.handle = adoptHandle;
      // A decoded handle already belongs to this wrapper. Read its geometry before publishing it.
      try {
        this._cols = this.getU16(TerminalData.COLS);
        this._rows = this.getU16(TerminalData.ROWS);
        this._cellWidthPx = this._cellHeightPx = NaN;
      } catch (error) {
        this.work.dispose();
        ghostty.exports.ghostty_terminal_free(this.handle);
        throw error;
      }
      return;
    }

    assertGrid(opts.cols, opts.rows);
    this.handle = newTerminal(ghostty.exports, opts);
    this.historyTarget = opts.maxScrollback ?? 0;
  }

  /** A display may have copies of rows indexed by the current offsets and palette. */
  invalidateScrollbackCache?(): void;

  /** A decoded snapshot brings the sender's limits. Replace both before reflow. */
  configureScrollback(config: ScrollbackConfig): void {
    this.assertAlive();
    keepScrollback(this.ghostty.exports, this.handle, { ...config, cols: this._cols });
    this.historyTarget = config.maxScrollback ?? 0;
    this.invalidateScrollbackCache?.();
  }

  setScrollbackBytes(bytes: number): void {
    this.assertAlive();
    setScrollbackBytes(this.ghostty.exports, this.handle, {
      maxScrollback: this.historyTarget,
      maxScrollbackBytes: bytes,
    });
    this.invalidateScrollbackCache?.();
  }

  /** Viewport width in cells. Reflects the most recent constructor/resize call. */
  get cols(): number {
    return this._cols;
  }
  /** Viewport height in cells. Reflects the most recent constructor/resize call. */
  get rows(): number {
    return this._rows;
  }

  /** The active screen's tracked selection, both ends included, or null. Reuse storage, never coordinates. */
  getSelectionRange(): ScreenRange | null {
    this.assertAlive();
    return terminalSelection(this.ghostty.exports, this.handle, this.work);
  }

  /** @internal Access the underlying Ghostty wrapper (used by sibling classes). */
  get _ghostty(): NativeEngine {
    return this.ghostty;
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────

  /**
   * Reset terminal state to initial. Mirrors `ghostty_terminal_reset` from `terminal.h`.
   */
  reset(): void {
    this.assertAlive();
    this.invalidateScrollbackCache?.();
    this.ghostty.exports.ghostty_terminal_reset(this.handle);
  }

  /**
   * Resize the terminal. Mirrors `ghostty_terminal_resize(term, cols, rows, cell_w_px, cell_h_px)`
   * from `terminal.h`.
   *
   * `cellPixels` is one cell in device pixels. The engine keeps it for size reports: it answers XTWINOPS and sends
   * the in-band size report itself when mode 2048 is set, on every call, also when only the pixels changed.
   *
   * @throws {RangeError} When either count is not one of 1 to 65,535. The terminal keeps its size.
   */
  resize(cols: number, rows: number, cellPixels: { width: number; height: number } = { width: 0, height: 0 }): void {
    this.assertAlive();
    if (
      cols === this._cols &&
      rows === this._rows &&
      cellPixels.width === this._cellWidthPx &&
      cellPixels.height === this._cellHeightPx
    )
      return;
    assertGrid(cols, rows);
    if (cols !== this._cols || rows !== this._rows) {
      // Resize reflows history (rewrap changes what each row contains) and the
      // cached rows carry the old width — drop the memo.
      this.invalidateScrollbackCache?.();
    }
    // Give narrower rows room before reflow. Only trim after widening. Leave the byte budget alone.
    const target = { cols, maxScrollback: this.historyTarget };
    if (cols < this._cols) setHistoryLimit(this.ghostty.exports, this.handle, target);
    const resize = () => {
      this.resizeGrid(cols, rows, cellPixels.width, cellPixels.height);
      if (cols > this._cols) setHistoryLimit(this.ghostty.exports, this.handle, target);
      this._cols = cols;
      this._rows = rows;
      this._cellWidthPx = cellPixels.width;
      this._cellHeightPx = cellPixels.height;
    };
    if (cols !== this._cols) reflow(this, resize);
    else resize();
  }

  private resizeGrid(cols: number, rows: number, width: number, height: number): void {
    checkResult(
      "ghostty_terminal_resize",
      this.ghostty.exports.ghostty_terminal_resize(this.handle, cols, rows, width, height),
    );
  }

  /**
   * Free the terminal handle and any cached scratch buffers.
   * Mirrors `ghostty_terminal_free` from `terminal.h`.
   */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.invalidateScrollbackCache?.();
    if (this._renderState) {
      this._renderState.dispose();
      this._renderState = undefined;
    }
    this.input.dispose();
    this.work.dispose();
    this.ghostty.exports.ghostty_terminal_free(this.handle);
  }

  // ─── Writing ───────────────────────────────────────────────────────────

  /**
   * Feed VT bytes to the terminal. Mirrors `ghostty_terminal_vt_write` from `terminal.h`.
   *
   * Strings are UTF-8 encoded before being written. Empty inputs are no-ops.
   */
  write(data: string | Uint8Array): void {
    this.writeObserved(data);
  }

  /** @internal Return whether the parser accepted any input. Only the owner
   * may prepare a selection or inspect intermediate OSC boundaries. */
  writeObserved(
    data: string | Uint8Array,
    afterOsc?: () => void,
    beforeReflow?: () => void,
    beforeWrite?: () => void,
  ): boolean {
    this.assertAlive();
    // Appending and evicting rows can both shift cached offsets. Invalidate
    // only after accepting a nonempty input and before its first effect.
    const prepare = this.invalidateScrollbackCache ? () => {
      this.invalidateScrollbackCache?.();
      beforeWrite?.();
    } : beforeWrite;
    const columns = this.input.write(this.handle, data, afterOsc, prepare);
    if (columns === undefined) return false;
    if (columns !== this._cols) {
      beforeReflow?.();
      this.restoreHostGrid();
    }
    // A same-width DECCOLM also ends mode 2026 without a release callback.
    if (this._renderState?.hasHeldFrame && !this.getMode(VtModes.SYNC_OUTPUT)) {
      this._renderState.releaseCachedRows();
    }
    return true;
  }

  /** Ghostty honors DEC mode 3 when a program enables mode 40. Its temporary
   * grid cannot resize the host or PTY. Keep earlier replies as the engine sent
   * them, and restore the host grid before listeners see the completed write. */
  private restoreHostGrid(): void {
    this._renderState?.releaseCachedRows();
    // A low-level restored handle can see output before its first host resize.
    const width = Number.isNaN(this._cellWidthPx) ? this.getU32(TerminalData.WIDTH_PX) / this._cols : this._cellWidthPx;
    const height = Number.isNaN(this._cellHeightPx) ? this.getU32(TerminalData.HEIGHT_PX) / this._rows : this._cellHeightPx;
    // A program can start a new synchronized update after DECCOLM in the
    // very same write. OPT_MODE changes no defaults and emits no effects.
    const held = this.getMode(VtModes.SYNC_OUTPUT);
    const reports = this.getMode(GHOSTTY_MODE_IN_BAND_SIZE_REPORTS);
    if (reports) this.setMode(GHOSTTY_MODE_IN_BAND_SIZE_REPORTS, false);
    try {
      if (held) this.setMode(VtModes.SYNC_OUTPUT, false);
      try { reflow(this, () => this.resizeGrid(this._cols, this._rows, width, height)); }
      finally { if (held) this.setMode(VtModes.SYNC_OUTPUT, true); }
    } finally {
      if (reports) this.setMode(GHOSTTY_MODE_IN_BAND_SIZE_REPORTS, true);
    }
  }

  // ─── Modes ─────────────────────────────────────────────────────────────

  /**
   * Read a terminal mode. Mirrors `ghostty_terminal_get(term, DATA_MODE, &config)`
   * from `terminal.h` + `modes.h`. Returns `false` for unknown modes (matching
   * the upstream wrapper's behavior, since the renderer pings random modes).
   *
   * VT_NOTE: vendor/ghostty@cfc19e805 removed `ghostty_terminal_mode_get` /
   * `_mode_set` ("ABI BREAKING"). Both are now a `GhosttyTerminalModeConfig`
   * ({mode: u16, value: bool}) passed to `terminal_get(DATA_MODE)` /
   * `terminal_set(OPT_MODE)`. The layout comes from `ghostty_type_json()`.
   *
   * Two call shapes:
   *   - `getMode(packedMode)` — packedMode already encodes (value, ansi) per `vtMode()`
   *   - `getMode(value, isAnsi)` — packs internally; ergonomic at call sites that have
   *     the raw mode number (e.g. SGR mouse mode 1006) and want explicit DEC/ANSI control
   */
  getMode(mode: VtMode): boolean;
  getMode(value: number, isAnsi: boolean): boolean;
  getMode(modeOrValue: VtMode | number, isAnsi?: boolean): boolean {
    this.assertAlive();
    const mode = isAnsi === undefined ? (modeOrValue as VtMode) : vtMode(modeOrValue as number, isAnsi);
    return this.withModeConfig(mode, false, (ptr, valueOffset) => {
      const result = this.ghostty.exports.ghostty_terminal_get(this.handle, TerminalData.MODE, ptr);
      if (result !== GhosttyResult.SUCCESS) return false;
      return readU8(this.ghostty.exports.memory, ptr + valueOffset) !== 0;
    });
  }

  /**
   * Set a terminal mode. Mirrors `ghostty_terminal_set(term, OPT_MODE, &config)`
   * from `terminal.h` + `modes.h` (see {@link getMode} for the ABI change).
   */
  setMode(mode: VtMode, value: boolean): void {
    this.assertAlive();
    this.withModeConfig(mode, value, (ptr) =>
      checkResult(
        "ghostty_terminal_set(OPT_MODE)",
        this.ghostty.exports.ghostty_terminal_set(this.handle, TerminalOption.MODE, ptr),
      ),
    );
    if (mode === GHOSTTY_MODE_REVERSE_COLORS) this.invalidateScrollbackCache?.();
  }

  /**
   * Allow or refuse window title reports (CSI 21 t). Mirrors
   * `ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_TITLE_REPORT, &enabled)`.
   *
   * Refused by default since vendor/ghostty@38e891e6c: answering puts a
   * program-controlled string into the pty input, which can inject commands.
   * Enable it only for programs you trust.
   */
  setTitleReport(enabled: boolean): void {
    this.assertAlive();
    this.work.with(1, (ptr) => {
      new Uint8Array(this.ghostty.exports.memory.buffer)[ptr] = enabled ? 1 : 0;
      checkResult(
        "ghostty_terminal_set(OPT_TITLE_REPORT)",
        this.ghostty.exports.ghostty_terminal_set(this.handle, TerminalOption.TITLE_REPORT, ptr),
      );
    });
  }

  /** Run `fn` with a filled `GhosttyTerminalModeConfig` in WASM memory. */
  private withModeConfig<T>(mode: VtMode, value: boolean, fn: (ptr: number, valueOffset: number) => T): T {
    const modeOffset = GhosttyTerminalModeConfigLayout.offset.mode;
    const valueOffset = GhosttyTerminalModeConfigLayout.offset.value;
    return this.work.with(GhosttyTerminalModeConfigLayout.size, (ptr) => {
      const view = new DataView(this.ghostty.exports.memory.buffer);
      view.setUint16(ptr + modeOffset, mode, true);
      view.setUint8(ptr + valueOffset, value ? 1 : 0);
      return fn(ptr, valueOffset);
    });
  }

  // ─── Keyed `get` ───────────────────────────────────────────────────────

  /**
   * Read a single u16 data kind. Mirrors `ghostty_terminal_get(term, kind, &outU16)`
   * from `terminal.h`.
   */
  private getU16(kind: number): number {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return this.work.with(2, (ptr) => {
      checkResult("ghostty_terminal_get", ex.ghostty_terminal_get(this.handle, kind, ptr));
      return readU16(ex.memory, ptr);
    });
  }

  /** Read a single u32 data kind. */
  private getU32(kind: number): number {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return this.work.with(4, (ptr) => {
      checkResult("ghostty_terminal_get", ex.ghostty_terminal_get(this.handle, kind, ptr));
      return readU32(ex.memory, ptr);
    });
  }

  /** Only MOUSE_SHIFT_CAPTURE can be unset (terminal.h). */
  private getBool(kind: typeof TerminalData.MOUSE_SHIFT_CAPTURE): boolean | null;
  private getBool(
    kind:
      | typeof TerminalData.MOUSE_TRACKING
      | typeof TerminalData.MODIFY_OTHER_KEYS_STATE_2
      | typeof TerminalData.CURSOR_PENDING_WRAP,
  ): boolean;
  private getBool(kind: GhosttyTerminalData): boolean | null {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return this.work.with(1, (ptr) => {
      const result = ex.ghostty_terminal_get(this.handle, kind, ptr);
      if (kind === TerminalData.MOUSE_SHIFT_CAPTURE && result === GhosttyResult.NO_VALUE) return null;
      checkResult("ghostty_terminal_get", result);
      return readU8(ex.memory, ptr) !== 0;
    });
  }

  /**
   * Read a `GhosttyString` data kind (TITLE, PWD).
   *
   * Mirrors `ghostty_terminal_get(term, kind, &outString)` from `terminal.h:697-717`.
   * `GhosttyString` is `{ const uint8_t *ptr; size_t len; }` — see
   * `vendor/ghostty/include/ghostty/vt/types.h:193-199`.
   *
   * VT_NOTE: the returned string is *borrowed* — its bytes live inside the
   * terminal and are only valid until the next `vt_write`/`reset`. We copy
   * eagerly into a JS string so callers don't need to think about lifetime.
   * Returns `""` for `len == 0` (the API's "no value" signal for these kinds).
   */
  private getString(kind: number): string {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return this.work.with(GhosttyStringLayout.size, (outPtr) => {
      checkResult("ghostty_terminal_get", ex.ghostty_terminal_get(this.handle, kind, outPtr));
      return readString(ex.memory, outPtr);
    });
  }

  /** True if any mouse-tracking mode is enabled. */
  hasMouseTracking(): boolean {
    return this.getBool(TerminalData.MOUSE_TRACKING);
  }

  /** GHOSTTY_TERMINAL_DATA_MOUSE_SHIFT_CAPTURE, null until the program sets XTSHIFTESCAPE. */
  mouseShiftCapture(): boolean | null {
    return this.getBool(TerminalData.MOUSE_SHIFT_CAPTURE);
  }

  /** GHOSTTY_TERMINAL_DATA_MODIFY_OTHER_KEYS_STATE_2, also copied by KeyEncoder.setoptFromTerminal. */
  modifyOtherKeysState2(): boolean {
    return this.getBool(TerminalData.MODIFY_OTHER_KEYS_STATE_2);
  }

  /** True if the active screen is the alternate (full-screen-app) screen. */
  isAlternateScreen(): boolean {
    return this.getU32(TerminalData.ACTIVE_SCREEN) === 1;
  }

  /** @internal Live cursor in screen coordinates, independent of viewport, paint and cursor visibility. */
  outputCursor() {
    return {
      x: this.getU16(TerminalData.CURSOR_X),
      y: this.scrollbackRows() + this.getU16(TerminalData.CURSOR_Y),
      wrap: this.getBool(TerminalData.CURSOR_PENDING_WRAP),
    };
  }

  /** Total scrollback rows. Mirrors `GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS`. */
  scrollbackRows(): number {
    return this.getU32(TerminalData.SCROLLBACK_ROWS);
  }

  /**
   * Current title set by escape sequences (OSC 0/2). Mirrors
   * `GHOSTTY_TERMINAL_DATA_TITLE` from `terminal.h:697-705`. Returns `""` when
   * no title has been set.
   */
  getTitle(): string {
    return this.getString(TerminalData.TITLE);
  }

  /**
   * Current working directory set by escape sequences (OSC 7). Mirrors
   * `GHOSTTY_TERMINAL_DATA_PWD` from `terminal.h:707-717`. Returns `""` when
   * no pwd has been set.
   */
  getPwd(): string {
    return this.getString(TerminalData.PWD);
  }

  // ─── Scroll viewport ───────────────────────────────────────────────────

  /**
   * Scroll the viewport by a delta. Mirrors `ghostty_terminal_scroll_viewport`
   * with the DELTA tag. Negative is up, positive is down.
   */
  scrollViewportDelta(delta: number): void {
    this.assertAlive();
    // The value union is at offset 8 on wasm32; DELTA is an intptr_t, so it is written signed.
    this.writeScrollViewport(ScrollViewportTag.DELTA, (view, valuePtr) => view.setInt32(valuePtr, delta, true));
  }

  /**
   * Scroll to an absolute row offset from the top of the scrollable area.
   * Mirrors `ghostty_terminal_scroll_viewport` with the ROW tag.
   */
  scrollViewportRow(row: number): void {
    this.assertAlive();
    if (!Number.isInteger(row) || row < 0) {
      throw new RangeError("scroll viewport row must be a non-negative integer");
    }
    this.scrollViewport(ScrollViewportTag.ROW, row);
  }

  /** Restore the viewport to the active bottom. */
  scrollViewportBottom(): void {
    this.assertAlive();
    this.scrollViewport(ScrollViewportTag.BOTTOM, 0);
  }

  private scrollViewport(tag: number, value: number): void {
    this.writeScrollViewport(tag, (view, valuePtr) => view.setUint32(valuePtr, value, true));
  }

  /** Fill a `GhosttyTerminalScrollViewport` (passed by pointer on wasm32) and scroll. */
  private writeScrollViewport(tag: number, writeValue: (view: DataView, valuePtr: number) => void): void {
    const ex = this.ghostty.exports;
    this.work.with(GhosttyTerminalScrollViewportLayout.size, (ptr) => {
      const view = new DataView(ex.memory.buffer);
      view.setUint32(ptr + GhosttyTerminalScrollViewportLayout.offset.tag, tag, true);
      writeValue(view, ptr + GhosttyTerminalScrollViewportLayout.offset.value);
      checkResult("ghostty_terminal_scroll_viewport", ex.ghostty_terminal_scroll_viewport(this.handle, ptr));
    });
  }

  // ─── Grid Ref ──────────────────────────────────────────────────────────

  /**
   * Resolve a {@link Point} to a {@link GridRef} for random-access cell/row reads.
   *
   * Mirrors `ghostty_terminal_grid_ref(term, point, &outRef)` from `terminal.h`.
   * Returns `null` if the point is out of bounds.
   *
   * Per `grid_ref.h`: the resulting ref is only valid until the next mutating
   * terminal call. Callers must read everything they need immediately and
   * call `gridRef.dispose()` when done (which frees the WASM-side struct).
   */
  gridRef(point: Point): GridRef | null {
    this.assertAlive();
    return GridRef.fromPoint(this, point);
  }

  // ─── Default color theme (terminal_set) ────────────────────────────────

  /**
   * Set the default foreground color. Mirrors
   * `ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, &rgb)`
   * from `terminal.h`. Pass `null` to clear.
   */
  setForegroundColor(rgb: RGB | null): void {
    this.setColorOption(TerminalOption.COLOR_FOREGROUND, rgb);
  }

  /**
   * Set the default background color. Mirrors
   * `ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &rgb)`.
   */
  setBackgroundColor(rgb: RGB | null): void {
    this.setColorOption(TerminalOption.COLOR_BACKGROUND, rgb);
  }

  /**
   * Set the default cursor color. Mirrors
   * `ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &rgb)`.
   */
  setCursorColor(rgb: RGB | null): void {
    this.setColorOption(TerminalOption.COLOR_CURSOR, rgb);
  }

  /**
   * Set the default 256-color palette. Mirrors
   * `ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, rgb[256])`.
   * Pass `null` to reset to the built-in palette.
   *
   * Per the header: `null` resets while preserving any per-index OSC overrides;
   * setting an array updates only unmodified indices.
   */
  setPalette(palette: RGB[] | null): void {
    this.assertAlive();
    setColors(this.ghostty.exports, this.handle, TerminalOption.COLOR_PALETTE, palette);
    this.invalidateScrollbackCache?.();
  }

  private setColorOption(option: number, rgb: RGB | null): void {
    this.assertAlive();
    setColors(this.ghostty.exports, this.handle, option, rgb);
    if (option !== TerminalOption.COLOR_CURSOR) this.invalidateScrollbackCache?.();
  }

  // ─── RenderState (lazy) ────────────────────────────────────────────────

  /**
   * The render state bound to this terminal. Allocated on first access and
   * freed when the terminal is disposed.
   */
  get renderState(): S {
    if (!this._renderState) {
      this.assertAlive();
      this._renderState = new this.State({ exports: this.ghostty.exports });
    }
    return this._renderState;
  }

  /**
   * Sync the render state from the terminal. Mirrors
   * `ghostty_render_state_update(state, terminal)` from `render.h`. The render
   * state is allocated lazily on first call.
   */
  updateRenderState(): RenderStateDirty {
    return this.renderState.update(this.handle);
  }

  beginFrame(): RenderStateDirty {
    return this.updateRenderState();
  }
  endFrame(): void {
    this._renderState?.clearDirty();
  }

  // ─── Mode shortcuts ──────────────────────────────────────────────────────────

  /** Bracketed-paste mode (DEC 2004). */
  hasBracketedPaste(): boolean {
    return this.getMode(VtModes.BRACKETED_PASTE);
  }

  /** Focus-event reporting (DEC 1004). */
  hasFocusEvents(): boolean {
    return this.getMode(VtModes.FOCUS_EVENT);
  }

  /**
   * What a focus change sends the program: `CSI I` when the terminal gains
   * focus, `CSI O` when it loses it, from `ghostty_focus_encode` (`focus.h`).
   * Empty unless the program turned on focus reporting (DEC 1004): the encoder
   * does not look at the terminal, so the mode check is ours (input guide,
   * "Focus", `vendor/ghostty/dist/doxygen/pages/guides/input.md`).
   */
  focusReport(focused: boolean): string {
    if (!this.hasFocusEvents()) return "";
    const ex = this.ghostty.exports;
    const event = focused ? GhosttyFocusEvent.GAINED : GhosttyFocusEvent.LOST;
    // Three bytes; the header's own example uses an 8-byte buffer.
    return ptyString(
      readOutput(
        ex,
        "ghostty_focus_encode",
        (buf, len, written) => ex.ghostty_focus_encode(event, buf, len, written),
        8,
      ),
    );
  }

  /**
   * What tells the program that the terminal is dark or light now, from `ghostty_color_scheme_report_encode`
   * (`color_scheme.h`). Empty unless it asked to hear of changes (mode 2031): as with focus, the check is ours.
   */
  colorSchemeReport(scheme: ColorScheme): Uint8Array {
    if (!this.getMode(VtModes.REPORT_COLOR_SCHEME)) return new Uint8Array();
    const ex = this.ghostty.exports;
    const value = scheme === "dark" ? GhosttyColorScheme.DARK : GhosttyColorScheme.LIGHT;
    return readOutput(
      ex,
      "ghostty_color_scheme_report_encode",
      (buf, len, written) => ex.ghostty_color_scheme_report_encode(value, buf, len, written),
      16,
    );
  }

  // ─── Scrollback (gridRef-backed) ─────────────────────────────────────────────

  /**
   * Number of scrollback rows. Mirrors
   * `ghostty_terminal_get(term, GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS, &out)`.
   */
  getScrollbackLength(): number {
    return this.scrollbackRows();
  }

  /** Alias for {@link dispose}. Kept for backwards compatibility with consumers. */
  free(): void {
    this.dispose();
  }

  // ─── Internal helpers ──────────────────────────────────────────────────

  protected assertAlive(): void {
    if (this._disposed) throw new Error("Terminal has been disposed");
  }
}

// =============================================================================
// GridRef — wraps a sized `GhosttyGridRef` struct
// =============================================================================

/**
 * A resolved reference to a cell in the terminal grid.
 *
 * Owns a sized `GhosttyGridRef` struct in WASM memory. Used for random-access
 * reads outside the active viewport (e.g. scrollback inspection, hyperlink URI
 * lookups). For per-frame rendering, prefer the {@link ScreenState} API —
 * grid refs are not tuned for high-frequency use.
 *
 * Per `grid_ref.h`: the ref is invalidated by ANY mutating terminal call.
 * Read what you need immediately and call `dispose()` to free the struct.
 */
export class GridRef {
  private readonly ghostty: NativeEngine;
  /** @internal Pointer to the WASM-side `GhosttyGridRef` struct. */
  readonly ptr: number;
  /** @internal Allocated size of the struct (for the eventual free()). */
  private readonly size: number;
  private _disposed = false;

  private constructor(ghostty: NativeEngine, ptr: number, size: number) {
    this.ghostty = ghostty;
    this.ptr = ptr;
    this.size = size;
  }

  /**
   * Resolve a {@link Point} to a `GhosttyGridRef`. Mirrors `ghostty_terminal_grid_ref`.
   *
   * Returns `null` if the point is out of bounds (matches C `INVALID_VALUE`).
   */
  static fromPoint(terminal: NativeTerminal, point: Point): GridRef | null {
    const exports = terminal._ghostty.exports;

    // One allocation. The eight-byte reference precedes the aligned point.
    const size = GhosttyGridRefLayout.size + GhosttyPointLayout.size;
    const ptr = allocZeroedBytes(exports, size);
    const input = ptr + GhosttyGridRefLayout.size;
    let owned = false;
    try {
      if (!writePoint(exports.memory, input, point.tag, point)) return null;
      const result = exports.ghostty_terminal_grid_ref(terminal.handle, input, ptr);
      if (result !== GhosttyResult.SUCCESS) return null;
      const ref = new GridRef(terminal._ghostty, ptr, size);
      owned = true;
      return ref;
    } finally {
      if (!owned) freeBytes(exports, ptr, size);
    }
  }

  /**
   * Get the cell at this grid reference as a u64 opaque value, or `null` if
   * the ref is unset. Mirrors `ghostty_grid_ref_cell` from `grid_ref.h`.
   */
  rawCell(): bigint | null {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return withMemory(ex, 8, (outPtr) =>
      ex.ghostty_grid_ref_cell(this.ptr, outPtr) === GhosttyResult.SUCCESS ? readU64(ex.memory, outPtr) : null,
    );
  }

  /**
   * Get the row at this grid reference as a u64 opaque value, or `null`.
   * Mirrors `ghostty_grid_ref_row` from `grid_ref.h`.
   */
  rawRow(): bigint | null {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return withMemory(ex, 8, (outPtr) =>
      ex.ghostty_grid_ref_row(this.ptr, outPtr) === GhosttyResult.SUCCESS ? readU64(ex.memory, outPtr) : null,
    );
  }

  /**
   * Read all grapheme codepoints at this grid reference into a string.
   *
   * Mirrors `ghostty_grid_ref_graphemes(ref, buf, len, &out_len)` from
   * `grid_ref.h`, with automatic buffer growth. Returns `""` for empty cells.
   */
  graphemes(): string {
    this.assertAlive();
    return this.readGraphemesAsString();
  }

  /**
   * Get the hyperlink URI at this grid reference, or `null` if no hyperlink.
   *
   * Mirrors `ghostty_grid_ref_hyperlink_uri(ref, buf, len, &out_len)` from
   * `grid_ref.h`, with automatic buffer growth.
   */
  hyperlinkUri(): string | null {
    this.assertAlive();
    const ex = this.ghostty.exports;
    try {
      const bytes = readOutput(ex, "ghostty_grid_ref_hyperlink_uri", (buf, len, written) =>
        ex.ghostty_grid_ref_hyperlink_uri(this.ptr, buf, len, written),
      );
      return bytes.length === 0 ? null : new TextDecoder().decode(bytes);
    } catch {
      return null;
    }
  }

  /**
   * Read the cell style at this grid reference. Mirrors `ghostty_grid_ref_style`.
   */
  style(): Style | null {
    this.assertAlive();
    const ex = this.ghostty.exports;
    // GhosttyStyle is a frozen 16-byte struct since 1.0, with no size field.
    return withMemory(ex, GhosttyStyleLayout.size, (ptr) =>
      ex.ghostty_grid_ref_style(this.ptr, ptr) === GhosttyResult.SUCCESS ? readStyle(ex.memory, ptr) : null,
    );
  }

  /**
   * Free the underlying WASM struct. Idempotent. After dispose, the GridRef
   * cannot be used.
   */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.ghostty.exports.ghostty_wasm_free(this.ptr, this.size);
  }

  private assertAlive(): void {
    if (this._disposed) throw new Error("GridRef has been disposed");
  }

  /** `ghostty_grid_ref_graphemes`: both `buf_len` and `out_written` count codepoints, not bytes (`grid_ref.h`). */
  private readGraphemesAsString(): string {
    const ex = this.ghostty.exports;
    let count = 8;
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = withMemory(ex, 4, (writtenPtr) =>
        withMemory(ex, count * 4, (buf) => {
          const result = ex.ghostty_grid_ref_graphemes(this.ptr, buf, count, writtenPtr);
          const written = readU32(ex.memory, writtenPtr);
          if (result === GhosttyResult.OUT_OF_SPACE) {
            count = written;
            return null;
          }
          if (result !== GhosttyResult.SUCCESS) return "";
          let s = "";
          const view = new DataView(ex.memory.buffer);
          for (let i = 0; i < written; i++) {
            const cp = view.getUint32(buf + i * 4, true);
            if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) s += String.fromCodePoint(cp);
          }
          return s;
        }),
      );
      if (text !== null) return text;
    }
    return "";
  }
}

// =============================================================================
// KeyEncoder + KeyEvent — wrap `GhosttyKeyEncoder` / `GhosttyKeyEvent` handles
// =============================================================================

/**
 * Key encoder. Wraps a `GhosttyKeyEncoder` opaque handle.
 *
 * Mirrors `key/encoder.h`. The encoder owns options (cursor key application,
 * Kitty flags, etc.) and turns {@link KeyEvent} input into VT escape bytes.
 *
 * Recommended flow: configure once, optionally call `setoptFromTerminal` after
 * a terminal write to pick up mode changes, then `encode()` per key event.
 */
export class KeyEncoder<V extends NativeTerminal = NativeTerminal> {
  private readonly input: ScratchBuffer;
  private readonly output: ScratchBuffer;
  private eventHandle?: number;
  private readonly ghostty: NativeEngine;
  private readonly handle: number;
  private _disposed = false;

  constructor(ghostty: NativeEngine) {
    this.ghostty = ghostty;
    this.input = new ScratchBuffer(ghostty.exports);
    this.output = new ScratchBuffer(ghostty.exports);
    this.handle = createHandle(ghostty.exports, "ghostty_key_encoder_new", (slot) =>
      ghostty.exports.ghostty_key_encoder_new(0, slot),
    );
  }

  /**
   * Set an encoder option. Mirrors `ghostty_key_encoder_set(encoder, opt, &value)` from `key/encoder.h`, with each
   * option's value type: `KITTY_FLAGS` is a `GhosttyKittyKeyFlags` (`uint8_t`), `MACOS_OPTION_AS_ALT` a
   * `GhosttyOptionAsAlt` enum, and the rest are `bool`.
   */
  setOption(option: number, value: boolean | number): void {
    this.assertAlive();
    const type =
      option === GhosttyKeyEncoderOption.MACOS_OPTION_AS_ALT
        ? "u32"
        : option === GhosttyKeyEncoderOption.KITTY_FLAGS
          ? "u8"
          : "bool";
    setScalar(
      this.ghostty.exports,
      "ghostty_key_encoder_set",
      type,
      value,
      (ptr) => this.ghostty.exports.ghostty_key_encoder_set(this.handle, option, ptr),
      this.output,
    );
  }

  /**
   * Sync this encoder's options from a live terminal's mode state.
   *
   * Mirrors `ghostty_key_encoder_set_from_terminal(encoder, terminal)` from
   * `key/encoder.h`. Useful when terminal modes change at runtime (cursor
   * keys, keypad app mode, Kitty flags). This resets WIN32_INPUT even in mode 9001. A host that
   * knows the console wants Windows records can set that option after syncing, before encode().
   */
  setoptFromTerminal(terminal: V): void {
    this.assertAlive();
    checkResult(
      "ghostty_key_encoder_set_from_terminal",
      this.ghostty.exports.ghostty_key_encoder_set_from_terminal(this.handle, terminal.handle),
    );
  }

  /**
   * Encode a key event into bytes. Mirrors `ghostty_key_encoder_encode(...)`
   * from `key/encoder.h` plus the key-event setters from `key/event.h`, each
   * of which returns a `GhosttyResult` since 1.0.
   *
   * Returns a freshly-allocated `Uint8Array` (caller owns).
   */
  encode(event: KeyEventInput): Uint8Array {
    this.assertAlive();
    const ex = this.ghostty.exports;
    const evt = (this.eventHandle ??= createHandle(ex, "ghostty_key_event_new", (slot) =>
      ex.ghostty_key_event_new(0, slot),
    ));
    // Unlike a new event, a reused event remembers EVERYTHING. Reset even the omitted fields.
    checkResult("ghostty_key_event_set_action", ex.ghostty_key_event_set_action(evt, event.action));
    checkResult("ghostty_key_event_set_key", ex.ghostty_key_event_set_key(evt, event.key));
    checkResult("ghostty_key_event_set_mods", ex.ghostty_key_event_set_mods(evt, event.mods));
    checkResult(
      "ghostty_key_event_set_consumed_mods",
      ex.ghostty_key_event_set_consumed_mods(evt, event.consumedMods ?? 0),
    );
    checkResult("ghostty_key_event_set_composing", ex.ghostty_key_event_set_composing(evt, event.composing ? 1 : 0));
    checkResult(
      "ghostty_key_event_set_unshifted_codepoint",
      ex.ghostty_key_event_set_unshifted_codepoint(evt, event.unshiftedCodepoint ?? 0),
    );

    const encode = () =>
      readOutput(
        ex,
        "ghostty_key_encoder_encode",
        (buf, len, written) => ex.ghostty_key_encoder_encode(this.handle, evt, buf, len, written),
        64,
        this.output,
      );
    const text = event.utf8;
    if (!text) return encode();
    return this.input.withString(text, (ptr) => {
      checkResult("ghostty_key_event_set_utf8", ex.ghostty_key_event_set_utf8(evt, ptr));
      try {
        return encode();
      } finally {
        // key/event.h borrows the text. Clear the reference before returning or freeing its storage.
        new Uint8Array(ex.memory.buffer, ptr, GhosttyStringLayout.size).fill(0);
        checkResult("ghostty_key_event_set_utf8", ex.ghostty_key_event_set_utf8(evt, ptr));
      }
    });
  }

  /**
   * Encode a key event for a terminal as it is now: sync the options from its modes and kitty flags, then encode
   * (`guides/input.md`: "an encoder has to follow the terminal's modes", synced right before encoding). Empty when
   * the event produces nothing, such as a release the program did not ask for.
   */
  encodeFor(terminal: V, event: KeyEventInput): Uint8Array {
    this.setoptFromTerminal(terminal);
    return this.encode(event);
  }

  /** Free the WASM encoder handle. */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    if (this.eventHandle !== undefined) this.ghostty.exports.ghostty_key_event_free(this.eventHandle);
    this.input.dispose();
    this.output.dispose();
    this.ghostty.exports.ghostty_key_encoder_free(this.handle);
  }

  private assertAlive(): void {
    if (this._disposed) throw new Error("KeyEncoder has been disposed");
  }
}
