// Portions originally derived from coder/ghostty-web (MIT — see ../browser-terminal/LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/ghostty.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: rewrote against the Ghostty C ABI in vendor/ghostty/include/ghostty/vt/*.h.
// The upstream wrapper invented its own ABI (custom 16-byte cell, response queue,
// 7+ tiny render-state getters) and is now unmaintained. This file replaces it
// with a thin TS layer over the actual headers.

/**
 * @module engine/ghostty
 *
 * TypeScript wrapper for the local `ghostty-vt.wasm` (built from Ghostty's
 * first-party `-Demit-lib-vt` flag).
 *
 * The class hierarchy mirrors the C API:
 *
 * | TS class       | Owns                          | C API surface             |
 * |----------------|-------------------------------|---------------------------|
 * | `Ghostty`      | The WASM instance             | factory for the rest      |
 * | `Terminal`     | a `GhosttyTerminal` handle    | `terminal.h`              |
 * | `RenderState`  | a `GhosttyRenderState` handle | `render.h`                |
 * | `KeyEncoder`   | a `GhosttyKeyEncoder` handle  | `key/encoder.h`           |
 * | `KeyEvent`     | a `GhosttyKeyEvent` handle    | `key/event.h`             |
 * | `GridRef`      | a sized struct (no handle)    | `grid_ref.h` accessors    |
 *
 * Every method JSDoc cites the header and the specific C function it wraps.
 * If a method has no header citation, it's a JS-side convenience built on
 * top of one or more C calls — those are explicitly marked `VT_NOTE`.
 */

import type { ColorScheme } from "../domain/color.ts";
import { reflow } from "./vt/reflow.ts";
import { isCellCoordinate } from "../domain/screen-range.ts";
import { isTerminalSize } from "../domain/size.ts";
import { writePoint } from "../wasm/point.ts";
import { allocZeroedBytes, freeBytes } from "../wasm/alloc.ts";
import {
  GhosttyGridRefLayout,
  GhosttyPointLayout,
  GhosttyStringLayout,
  GhosttyStyleLayout,
  GhosttyTerminalModeConfigLayout,
  GhosttyTerminalScrollViewportLayout,
  GHOSTTY_MODE_REVERSE_COLORS,
  GhosttyColorScheme,
  GhosttyFocusEvent,
  GhosttyKeyEncoderOption,
  GhosttyTerminalData as TerminalData,
  GhosttyTerminalOption as TerminalOption,
  GhosttyTerminalScrollViewportTag as ScrollViewportTag,
  type GhosttyExports,
} from "../wasm/abi.ts";
import { createHandle, readOutput, ScratchBuffer, setScalar, withMemory } from "../wasm/conventions.ts";
import { readString, readU8, readU16, readU32, readU64 } from "../wasm/memory.ts";
import { keepScrollback, newTerminal, setHistoryLimit, setScrollbackBytes, TerminalInput, type ScrollbackConfig, type TerminalConfig } from "../wasm/terminal.ts";
import { decodeSnapshot, engineVersion } from "../wasm/snapshot.ts";
import { check } from "../wasm/result.ts";
import { ptyString } from "./encoding.ts";
import {
  type GhosttyCell,
  GhosttyResult,
  type KeyEvent as KeyEventInput,
  type Point,
  PointTag,
  type RGB,
  RenderStateDirty,
  type Style,
  VtModes,
  type VtMode,
  vtMode,
  toGhosttyCell,
} from "./types.ts";
import { setColors } from "./vt/colors.ts";
import { MouseEncoder } from "./vt/mouse.ts";
import { RenderState, type RowWrap } from "./vt/render-state.ts";
import {
  HISTORY_SCRATCH_SIZE,
  historyColors,
  historyRow,
  historyRowWrap,
  type HistoryColors,
} from "./vt/history-row.ts";
import { cellFields, type CellFields } from "../wasm/manifest.ts";
import { readStyle } from "./vt/style.ts";

/** The engine takes both counts as `uint16_t`, and a call from JavaScript would wrap around a larger one. */
function assertGrid(cols: number, rows: number): void {
  if (!isTerminalSize(cols, rows)) throw new RangeError(`A terminal cannot be ${cols}×${rows}: both are 1 to 65,535.`);
}

/** Throw a `GhosttyError` naming the call and its `GhosttyResult` unless it succeeded (wasm/result.ts). */
const checkResult = check;

// =============================================================================
// Ghostty — module-level wrapper around a single WASM instance
// =============================================================================

/**
 * Ghostty WASM module wrapper.
 *
 * Construct via `Ghostty.fromInstance()` (after loading via `wasm-loader.ts`).
 * Use this object as a factory for {@link Terminal}, {@link KeyEncoder}, and
 * other handles bound to the same WASM linear memory.
 */
export class Ghostty {
  /** @internal Direct access to WASM exports. Avoid using outside this module. */
  readonly exports: GhosttyExports;
  private cachedVersion?: string;

  private constructor(exports: GhosttyExports) {
    this.exports = exports;
  }

  /**
   * Wrap a WASM instance produced by `loadGhosttyWasm()`.
   * Use this when you want to share one WASM instance across multiple terminals.
   */
  static fromInstance(opts: { exports: GhosttyExports }): Ghostty {
    return new Ghostty(opts.exports);
  }

  /**
   * Create a new {@link Terminal} bound to this WASM instance.
   *
   * Wraps `ghostty_terminal_new(allocator, &handle, options)` from `terminal.h`.
   */
  createTerminal(opts: TerminalConfig = { cols: 80, rows: 24 }): Terminal {
    return new Terminal(this, opts);
  }

  /**
   * Create a new {@link KeyEncoder} bound to this WASM instance.
   *
   * Wraps `ghostty_key_encoder_new(allocator, &handle)` from `key/encoder.h`.
   */
  createKeyEncoder(): KeyEncoder {
    return new KeyEncoder(this);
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
   * Create a new {@link RenderState} bound to this WASM instance.
   *
   * Wraps `ghostty_render_state_new(allocator, &handle)` from `render.h`.
   * Most callers should use `Terminal.renderState` (lazy-created per terminal)
   * rather than this factory.
   */
  createRenderState(): RenderState {
    return new RenderState({ exports: this.exports });
  }

  /**
   * Restore a {@link Terminal} from a Ghostty snapshot ("GHOSTSNP"), such as the
   * first frame of a Rex `rex.data.terminal.v1` stream.
   *
   * Wraps `ghostty_snapshot_decoder_new_buf` + `_decode` + `_get(SOURCE_OFFSET)`
   * from `snapshot.h`. `bytes` may hold more than the snapshot: decoding stops at
   * the FINISH record and `consumed` says where the snapshot ended, so the
   * caller can feed the rest (live output) to `terminal.write()`.
   *
   * The restored terminal keeps the snapshot's size, screen, cursor, modes,
   * colors and scrollback. Its `cols`/`rows` are read back from the terminal.
   *
   * @throws {Error} When the bytes are not a complete, valid snapshot
   *   (truncated input returns GHOSTTY_INVALID_VALUE per `snapshot.h`).
   */
  restoreTerminal(bytes: Uint8Array): { terminal: Terminal; consumed: number } {
    const { terminal, consumed } = decodeSnapshot(this.exports, bytes);
    return { terminal: Terminal.adopt(this, terminal), consumed };
  }

  /** The libghostty-vt version this instance runs (`GHOSTTY_BUILD_INFO_VERSION_STRING`): snapshots restore only into the same. */
  get version(): string {
    return (this.cachedVersion ??= engineVersion(this.exports));
  }
}

// =============================================================================
// Terminal — wraps a `GhosttyTerminal` handle
// =============================================================================

/**
 * Terminal instance — wraps a `GhosttyTerminal` opaque handle.
 *
 * One terminal owns:
 * - the WASM-side terminal handle (freed by `dispose()`)
 * - a lazily-allocated {@link RenderState} (created on first `update()`)
 * - reusable scratch buffers for `terminal_get` out-pointers
 *
 * The class shape mirrors `terminal.h`: lifecycle methods, `vtWrite`,
 * keyed `get` / `getMulti`, mode read/set, scroll viewport, grid-ref
 * acquisition.
 */
export class Terminal {
  private readonly ghostty: Ghostty;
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
  private _renderState?: RenderState;
  private paint?: "live" | "held";

  /** One synchronous borrow for mode, scalar, viewport and history reads. */
  private readonly work: ScratchBuffer;
  private historyFields?: CellFields;
  private readonly input: TerminalInput;

  constructor(ghostty: Ghostty, opts: TerminalConfig, adoptHandle?: number) {
    this.ghostty = ghostty;
    this._cols = opts.cols;
    this._rows = opts.rows;
    this.work = new ScratchBuffer(ghostty.exports, HISTORY_SCRATCH_SIZE);
    this.input = new TerminalInput(ghostty.exports);
    if (adoptHandle !== undefined) {
      this.handle = adoptHandle;
      return;
    }

    assertGrid(opts.cols, opts.rows);
    this.handle = newTerminal(ghostty.exports, opts);
    this.historyTarget = opts.maxScrollback ?? 0;
  }

  /**
   * @internal Wrap a terminal handle the caller already owns, such as one
   * returned by the snapshot decoder. Size is read from the terminal itself.
   */
  static adopt(ghostty: Ghostty, handle: number): Terminal {
    const probe = new Terminal(ghostty, { cols: 0, rows: 0, maxScrollback: 0 }, handle);
    try {
      probe._cols = probe.getU16(TerminalData.COLS);
      probe._rows = probe.getU16(TerminalData.ROWS);
      // The size of its cells is not known here, so the first resize always reaches the engine.
      probe._cellWidthPx = probe._cellHeightPx = NaN;
      return probe;
    } catch (error) {
      probe.dispose();
      throw error;
    }
  }

  /** A decoded snapshot brings the sender's limits. Replace both before reflow. */
  configureScrollback(config: ScrollbackConfig): void {
    this.assertAlive();
    keepScrollback(this.ghostty.exports, this.handle, { ...config, cols: this._cols });
    this.historyTarget = config.maxScrollback ?? 0;
    this.invalidateScrollbackCache();
  }

  setScrollbackBytes(bytes: number): void {
    this.assertAlive();
    setScrollbackBytes(this.ghostty.exports, this.handle, { maxScrollback: this.historyTarget, maxScrollbackBytes: bytes });
    this.invalidateScrollbackCache();
  }

  /** Viewport width in cells. Reflects the most recent constructor/resize call. */
  get cols(): number {
    return this._cols;
  }
  /** Viewport height in cells. Reflects the most recent constructor/resize call. */
  get rows(): number {
    return this._rows;
  }

  /** @internal Access the underlying Ghostty wrapper (used by sibling classes). */
  get _ghostty(): Ghostty {
    return this.ghostty;
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────

  /**
   * Reset terminal state to initial. Mirrors `ghostty_terminal_reset` from `terminal.h`.
   */
  reset(): void {
    this.assertAlive();
    this.invalidateScrollbackCache();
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
    if (cols === this._cols && rows === this._rows && cellPixels.width === this._cellWidthPx && cellPixels.height === this._cellHeightPx) return;
    assertGrid(cols, rows);
    if (cols !== this._cols || rows !== this._rows) {
      // Resize reflows history (rewrap changes what each row contains) and the
      // cached rows carry the old width — drop the memo.
      this.invalidateScrollbackCache();
    }
    // Give narrower rows room before reflow. Only trim after widening. Leave the byte budget alone.
    const target = { cols, maxScrollback: this.historyTarget };
    if (cols < this._cols) setHistoryLimit(this.ghostty.exports, this.handle, target);
    const resize = () => {
      checkResult("ghostty_terminal_resize", this.ghostty.exports.ghostty_terminal_resize(this.handle, cols, rows, cellPixels.width, cellPixels.height));
      if (cols > this._cols) setHistoryLimit(this.ghostty.exports, this.handle, target);
      this._cols = cols;
      this._rows = rows;
      this._cellWidthPx = cellPixels.width;
      this._cellHeightPx = cellPixels.height;
    };
    if (cols !== this._cols) reflow(this, resize);
    else resize();
  }

  /**
   * Free the terminal handle and any cached scratch buffers.
   * Mirrors `ghostty_terminal_free` from `terminal.h`.
   */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.invalidateScrollbackCache();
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

  /** @internal Only the owning headless terminal may inspect intermediate OSC boundaries. */
  writeObserved(data: string | Uint8Array, afterOsc?: () => void): void {
    this.assertAlive();
    if (data.length === 0) return;
    // Appending and evicting rows can both shift cached offsets.
    this.invalidateScrollbackCache();
    this.input.write(this.handle, data, afterOsc);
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
    const mode = isAnsi === undefined
      ? (modeOrValue as VtMode)
      : vtMode(modeOrValue as number, isAnsi);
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
    if (mode === GHOSTTY_MODE_REVERSE_COLORS) this.invalidateScrollbackCache();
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
    return this.work.with(2, ptr => {
      checkResult("ghostty_terminal_get", ex.ghostty_terminal_get(this.handle, kind, ptr));
      return readU16(ex.memory, ptr);
    });
  }

  /** Read a single u32 data kind. */
  private getU32(kind: number): number {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return this.work.with(4, ptr => {
      checkResult("ghostty_terminal_get", ex.ghostty_terminal_get(this.handle, kind, ptr));
      return readU32(ex.memory, ptr);
    });
  }

  /** Only MOUSE_SHIFT_CAPTURE can be unset (terminal.h). */
  private getBool(kind: typeof TerminalData.MOUSE_SHIFT_CAPTURE): boolean | null;
  private getBool(kind: typeof TerminalData.MOUSE_TRACKING | typeof TerminalData.MODIFY_OTHER_KEYS_STATE_2 | typeof TerminalData.CURSOR_PENDING_WRAP): boolean;
  private getBool(kind: TerminalData): boolean | null {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return this.work.with(1, ptr => {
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
      throw new RangeError('scroll viewport row must be a non-negative integer');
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
    this.invalidateScrollbackCache();
  }

  private setColorOption(option: number, rgb: RGB | null): void {
    this.assertAlive();
    setColors(this.ghostty.exports, this.handle, option, rgb);
    if (option !== TerminalOption.COLOR_CURSOR) this.invalidateScrollbackCache();
  }

  // ─── RenderState (lazy) ────────────────────────────────────────────────

  /**
   * The render state bound to this terminal. Allocated on first access and
   * freed when the terminal is disposed.
   */
  get renderState(): RenderState {
    if (!this._renderState) {
      this.assertAlive();
      this._renderState = new RenderState({ exports: this.ghostty.exports });
    }
    return this._renderState;
  }

  /**
   * Sync the render state from the terminal. Mirrors
   * `ghostty_render_state_update(state, terminal)` from `render.h`. The render
   * state is allocated lazily on first call.
   */
  updateRenderState(): RenderStateDirty {
    this.paint = undefined;
    return this.renderState.update(this.handle);
  }

  // ─── Renderer-facing convenience ─────────────────────────────────────────────
  //
  // These methods convert the Ghostty-native APIs (RenderState, GridRef, modes)
  // into the flat shapes that the canvas renderer and the buffer API
  // already speak (`GhosttyCell[]`, `{x, y, visible}`, etc.). They are NOT
  // mirrors of any C function; each one cites the underlying calls.

  /** Sync the render state and return its dirty kind. Wraps `updateRenderState`. */
  update(): RenderStateDirty {
    return this.updateRenderState();
  }

  /**
   * Begin a render frame. Re-snapshots the render state so subsequent reads
   * (`getCursor`, `getColors`, `getLine`, `isRowDirty`) return values consistent
   * with the same point in time.
   *
   * VT_NOTE: explicit framing replaces the previous arrangement where
   * `getCursor()` carried a hidden `updateRenderState()` side effect — that
   * coupled "I want the cursor" with "refresh the snapshot" and made the
   * lifecycle invisible at the call site. Now the renderer's frame loop owns
   * the contract: `beginFrame()` → reads → `endFrame()`.
   *
   * Mirrors `ghostty_render_state_update(state, term)` from `render.h`.
   */
  beginFrame(): RenderStateDirty {
    const state = this.renderState;
    this.paint = undefined;
    const held = state.hasHeldFrame;
    const dirty = state.update(this.handle, true);
    this.paint = held ? "held" : "live";
    return dirty;
  }

  /**
   * End a render frame. Clears the global + per-row dirty flags.
   *
   * Mirrors `ghostty_render_state_clean(state)` for a fully consumed frame.
   */
  endFrame(): void {
    this.paint = undefined;
    if (!this._renderState) return;
    this._renderState.clearDirty();
  }

  /**
   * Cursor x/y/visible from the most recent render-state snapshot.
   *
   * VT_NOTE: pure read. Out-of-frame callers (e.g. one-off cursor probes
   * after `write()`) get a stale snapshot if they haven't called
   * `beginFrame()` yet — that's intentional. The renderer's frame loop
   * is the single owner of snapshot freshness; sprinkling implicit
   * `update()` calls inside getters is exactly the asymmetry we removed.
   */
  getCursor(): { x: number; y: number; visible: boolean } {
    if (!this._renderState) this.updateRenderState();
    const c = this.renderState.cursor;
    return { x: c.x, y: c.y, visible: c.visible && c.hasValue };
  }

  /**
   * Viewport `{ cols, rows }`.
   *
   * Prefers the render-state snapshot (the authoritative view at frame time)
   * and falls back to the live terminal dims before the first frame.
   */
  getDimensions(): { cols: number; rows: number } {
    if (this._renderState && this._renderState.cols > 0) {
      return { cols: this._renderState.cols, rows: this._renderState.rows };
    }
    return { cols: this._cols, rows: this._rows };
  }

  /** True if the render state's last update marked any dirty rows or full. */
  isDirty(): boolean {
    if (!this._renderState) return true;
    return this.renderState.dirty !== RenderStateDirty.NONE;
  }

  /** True if the render state's last update marked the whole frame dirty. */
  needsFullRedraw(): boolean {
    if (!this._renderState) return true;
    return this.renderState.dirty === RenderStateDirty.FULL;
  }

  /** True if row `y` is dirty (cached from last update). */
  isRowDirty(y: number): boolean {
    if (!this._renderState) return true;
    return this.renderState.isRowDirty(y);
  }

  /** Clear all dirty flags. Call after the renderer has painted the frame. */
  clearDirty(): void {
    this.endFrame();
  }

  /**
   * Get the cells of viewport row `y` in the legacy packed-RGB shape.
   *
   * VT_NOTE: caches the rows during the last `update()`. If the consumer
   * calls `getLine()` before any `update()`, we trigger one to populate.
   */
  getLine(y: number): GhosttyCell[] | null {
    // Bound by the snapshot's rows, not the live terminal handle's. Mid-resize
    // they can disagree; the renderer paints snapshot-sized frames, so the
    // bounds check has to use the snapshot too. Without this, a stale row at
    // index `snapshot.rows ≤ y < live.rows` returns `null` and the renderer
    // skips it, leaving previous-frame content visible (e.g. a dropdown that
    // doesn't redraw when the agent changes its dropdown size).
    if (!this._renderState) this.updateRenderState();
    if (y < 0 || y >= this.renderState.rows) return null;
    const cells = this.renderState.getRow(y);
    if (!cells) return null;
    const colors = this.renderState.colors;
    return cells.map((c) => toGhosttyCell(c, colors.foreground, colors.background));
  }

  /** During a frame, overwrite caller-owned cells. Keep getLine() for rows a reader will retain. */
  getPaintLine(y: number, into: GhosttyCell[]): GhosttyCell[] | null {
    return this.paint ? this.renderState.paintRow(y, into) : this.getLine(y);
  }

  /** Effective foreground/background/cursor colors from the render state. */
  getColors(): { background: RGB; foreground: RGB; cursor: RGB | null } {
    if (!this._renderState) this.updateRenderState();
    const c = this.renderState.colors;
    return {
      background: c.background,
      foreground: c.foreground,
      cursor: c.cursorHasValue ? c.cursor : null,
    };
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
    return ptyString(readOutput(ex, "ghostty_focus_encode", (buf, len, written) => ex.ghostty_focus_encode(event, buf, len, written), 8));
  }

  /**
   * What tells the program that the terminal is dark or light now, from `ghostty_color_scheme_report_encode`
   * (`color_scheme.h`). Empty unless it asked to hear of changes (mode 2031): as with focus, the check is ours.
   */
  colorSchemeReport(scheme: ColorScheme): Uint8Array {
    if (!this.getMode(VtModes.REPORT_COLOR_SCHEME)) return new Uint8Array();
    const ex = this.ghostty.exports;
    const value = scheme === "dark" ? GhosttyColorScheme.DARK : GhosttyColorScheme.LIGHT;
    return readOutput(ex, "ghostty_color_scheme_report_encode", (buf, len, written) => ex.ghostty_color_scheme_report_encode(value, buf, len, written), 16);
  }

  // ─── Scrollback (gridRef-backed) ─────────────────────────────────────────────

  /**
   * Number of scrollback rows. Mirrors
   * `ghostty_terminal_get(term, GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS, &out)`.
   */
  getScrollbackLength(): number {
    return this.scrollbackRows();
  }

  /**
   * Get cells for scrollback line `offset` (0 = oldest), in the legacy packed-RGB shape.
   *
   * Walks {@link gridRef} cell-by-cell — slower than the active-screen path but
   * fine for the JS-side selection/link/copy code paths that need it.
   */
  getScrollbackLine(offset: number): GhosttyCell[] | null {
    // An unfinished update can change the live palette. A held paint must neither
    // use nor populate the cache that serves current history and buffer readers.
    if (this.paint === "held") {
      if (!isCellCoordinate(0, offset)) return null;
      const ex = this.ghostty.exports;
      return historyRow(ex, this.handle, offset, this._cols, this.renderState.colors, this.historyFields ??= cellFields(ex), this.work);
    }
    return this.readScrollbackRow(offset);
  }

  /** Whether snapshot row y soft-wraps to the next row (screen.h, GHOSTTY_ROW_DATA_WRAP). */
  isRowWrapped(y: number): boolean {
    return this.rowWrap(y, false)?.wrapsToNext ?? false;
  }

  /** @internal Inspect a buffer line without making either renderer fetch wrap flags. */
  rowWrap(y: number, inHistory: boolean): RowWrap | undefined {
    if (inHistory) {
      const cells = this.readScrollbackRow(y);
      return cells ? this.readScrollbackWrap(y, cells) : undefined;
    }
    if (!this._renderState) this.updateRenderState();
    return this.renderState.getRowWrap(y);
  }

  /** @internal Copy a history line's metadata and any multi-codepoint cells for the buffer API. */
  getScrollbackBufferRow(offset: number): { cells: GhosttyCell[]; wrap: RowWrap; graphemes?: string[] } | undefined {
    const cells = this.readScrollbackRow(offset);
    if (!cells) return undefined;
    const wrap = this.readScrollbackWrap(offset, cells);
    let graphemes: string[] | undefined;
    for (let x = 0; x < cells.length; x++) {
      if (cells[x].grapheme_len === 0) continue;
      graphemes ??= [];
      graphemes[x] = this.getScrollbackGraphemeString(offset, x);
    }
    return { cells, wrap, graphemes };
  }

  /**
   * Get the full grapheme string at viewport (row, col). Wraps a {@link GridRef}.
   */
  getGraphemeString(row: number, col: number): string {
    const ref = this.gridRef({ tag: PointTag.VIEWPORT, x: col, y: row });
    if (!ref) return ' ';
    try {
      const s = ref.graphemes();
      return s.length === 0 ? ' ' : s;
    } finally {
      ref.dispose();
    }
  }

  /** Get the full grapheme string at scrollback (offset, col). */
  getScrollbackGraphemeString(offset: number, col: number): string {
    const ref = this.gridRef({ tag: PointTag.HISTORY, x: col, y: offset });
    if (!ref) return ' ';
    try {
      const s = ref.graphemes();
      return s.length === 0 ? ' ' : s;
    } finally {
      ref.dispose();
    }
  }

  /** Get the OSC 8 hyperlink URI at viewport (row, col), or `null`. */
  getHyperlinkUri(row: number, col: number): string | null {
    const ref = this.gridRef({ tag: PointTag.VIEWPORT, x: col, y: row });
    if (!ref) return null;
    try {
      return ref.hyperlinkUri();
    } finally {
      ref.dispose();
    }
  }

  /** Get the OSC 8 hyperlink URI at scrollback (offset, col), or `null`. */
  getScrollbackHyperlinkUri(offset: number, col: number): string | null {
    const ref = this.gridRef({ tag: PointTag.HISTORY, x: col, y: offset });
    if (!ref) return null;
    try {
      return ref.hyperlinkUri();
    } finally {
      ref.dispose();
    }
  }

  // ─── PTY response surface ─────────────────────────────────────────────────
  //
  // VT_NOTE: libghostty-vt delivers DSR / DA1 / DA2 / DA3 / XTVERSION /
  // XTWINOPS-size / DECRPM responses *only* through the
  // `GHOSTTY_TERMINAL_OPT_WRITE_PTY` effect callback (`terminal.h:60-95,
  // 354-372`). We install that callback (and BELL / TITLE_CHANGED) from JS
  // via the synthetic-module function-table trick — `WebAssembly.Function`
  // is NOT required (see `../wasm/fn-table.ts` for the mechanism and
  // `./vt/effects.ts` for the effect contract). Responses flow outward
  // through the high-level Terminal's `onData` to the PTY.
  //
  // The polling getters above (`getTitle`/`getPwd`/`hasMouseTracking`) remain
  // the read surface for state that has no effect callback at our pinned
  // vendor commit (pwd, mouse tracking) and as the fetch mechanism for
  // TITLE_CHANGED (the effect signals *that* the title changed; the getter
  // reads it).

  /** Alias for {@link dispose}. Kept for backwards compatibility with consumers. */
  free(): void {
    this.dispose();
  }

  // ─── Internal helpers used by the renderer-facing convenience methods ────────

  // Two viewports keep adjacent scroll positions warm. The hard ceilings also
  // cover unusually short, tall or wide grids and apply to each terminal.
  private static readonly SCROLLBACK_CACHE_MAX_ROWS = 256;
  private static readonly SCROLLBACK_CACHE_MAX_CELLS = 32_768;
  private readonly scrollbackRowCache = new Map<number, GhosttyCell[]>();
  private historyWraps?: WeakMap<GhosttyCell[], RowWrap>;
  private cachedHistoryColors?: HistoryColors;

  /** @internal Cached offsets and colors are valid only until the next grid or color mutation. */
  invalidateScrollbackCache(): void {
    this.scrollbackRowCache.clear();
    this.historyWraps = undefined;
    this.cachedHistoryColors = undefined;
  }

  /** @internal A suspended display can discard JS copies while the engine keeps history and the last painted frame. */
  releaseCachedRows(): void {
    this.paint = undefined;
    this.invalidateScrollbackCache();
    this._renderState?.releaseCachedRows();
  }

  private readScrollbackRow(offset: number): GhosttyCell[] | null {
    this.assertAlive();
    const cache = this.scrollbackRowCache;
    const cached = cache.get(offset);
    if (cached !== undefined) {
      // Touch the row so one miss doesn't evict the rest of a scrolling viewport.
      cache.delete(offset);
      cache.set(offset, cached);
      return cached;
    }
    if (!isCellCoordinate(0, offset)) return null;
    const ex = this.ghostty.exports;
    this.historyFields ??= cellFields(ex);
    const colors = this.cachedHistoryColors ??=
      historyColors(ex, this.handle, this.getMode(GHOSTTY_MODE_REVERSE_COLORS), this.work);
    const row = historyRow(ex, this.handle, offset, this._cols, colors, this.historyFields, this.work);
    const limit = Math.min(
      this._rows * 2,
      Terminal.SCROLLBACK_CACHE_MAX_ROWS,
      Math.floor(Terminal.SCROLLBACK_CACHE_MAX_CELLS / this._cols),
    );
    if (row && limit > 0) {
      if (cache.size === limit) cache.delete(cache.keys().next().value!);
      cache.set(offset, row);
    }
    return row;
  }

  private readScrollbackWrap(offset: number, cells: GhosttyCell[]): RowWrap {
    const cache = this.historyWraps ??= new WeakMap();
    const cached = cache.get(cells);
    if (cached) return cached;
    const wrap = historyRowWrap(this.ghostty.exports, this.handle, offset, this.work);
    cache.set(cells, wrap);
    return wrap;
  }

  // ─── Internal helpers ──────────────────────────────────────────────────

  private assertAlive(): void {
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
 * lookups). For per-frame rendering, prefer the {@link RenderState} API —
 * grid refs are not tuned for high-frequency use.
 *
 * Per `grid_ref.h`: the ref is invalidated by ANY mutating terminal call.
 * Read what you need immediately and call `dispose()` to free the struct.
 */
export class GridRef {
  private readonly ghostty: Ghostty;
  /** @internal Pointer to the WASM-side `GhosttyGridRef` struct. */
  readonly ptr: number;
  /** @internal Allocated size of the struct (for the eventual free()). */
  private readonly size: number;
  private _disposed = false;

  private constructor(ghostty: Ghostty, ptr: number, size: number) {
    this.ghostty = ghostty;
    this.ptr = ptr;
    this.size = size;
  }

  /**
   * Resolve a {@link Point} to a `GhosttyGridRef`. Mirrors `ghostty_terminal_grid_ref`.
   *
   * Returns `null` if the point is out of bounds (matches C `INVALID_VALUE`).
   */
  static fromPoint(terminal: Terminal, point: Point): GridRef | null {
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
    return withMemory(ex, 8, (outPtr) => (ex.ghostty_grid_ref_cell(this.ptr, outPtr) === GhosttyResult.SUCCESS ? readU64(ex.memory, outPtr) : null));
  }

  /**
   * Get the row at this grid reference as a u64 opaque value, or `null`.
   * Mirrors `ghostty_grid_ref_row` from `grid_ref.h`.
   */
  rawRow(): bigint | null {
    this.assertAlive();
    const ex = this.ghostty.exports;
    return withMemory(ex, 8, (outPtr) => (ex.ghostty_grid_ref_row(this.ptr, outPtr) === GhosttyResult.SUCCESS ? readU64(ex.memory, outPtr) : null));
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
      const bytes = readOutput(ex, "ghostty_grid_ref_hyperlink_uri", (buf, len, written) => ex.ghostty_grid_ref_hyperlink_uri(this.ptr, buf, len, written));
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
    return withMemory(ex, GhosttyStyleLayout.size, (ptr) => (ex.ghostty_grid_ref_style(this.ptr, ptr) === GhosttyResult.SUCCESS ? readStyle(ex.memory, ptr) : null));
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
export class KeyEncoder {
  private readonly input: ScratchBuffer;
  private readonly output: ScratchBuffer;
  private eventHandle?: number;
  private readonly ghostty: Ghostty;
  private readonly handle: number;
  private _disposed = false;

  constructor(ghostty: Ghostty) {
    this.ghostty = ghostty;
    this.input = new ScratchBuffer(ghostty.exports);
    this.output = new ScratchBuffer(ghostty.exports);
    this.handle = createHandle(ghostty.exports, "ghostty_key_encoder_new", (slot) => ghostty.exports.ghostty_key_encoder_new(0, slot));
  }

  /**
   * Set an encoder option. Mirrors `ghostty_key_encoder_set(encoder, opt, &value)` from `key/encoder.h`, with each
   * option's value type: `KITTY_FLAGS` is a `GhosttyKittyKeyFlags` (`uint8_t`), `MACOS_OPTION_AS_ALT` a
   * `GhosttyOptionAsAlt` enum, and the rest are `bool`.
   */
  setOption(option: number, value: boolean | number): void {
    this.assertAlive();
    const type = option === GhosttyKeyEncoderOption.MACOS_OPTION_AS_ALT ? "u32" : option === GhosttyKeyEncoderOption.KITTY_FLAGS ? "u8" : "bool";
    setScalar(this.ghostty.exports, "ghostty_key_encoder_set", type, value, (ptr) => this.ghostty.exports.ghostty_key_encoder_set(this.handle, option, ptr), this.output);
  }

  /**
   * Sync this encoder's options from a live terminal's mode state.
   *
   * Mirrors `ghostty_key_encoder_set_from_terminal(encoder, terminal)` from
   * `key/encoder.h`. Useful when terminal modes change at runtime (cursor
   * keys, keypad app mode, Kitty flags). This resets WIN32_INPUT even in mode 9001. A host that
   * knows the console wants Windows records can set that option after syncing, before encode().
   */
  setoptFromTerminal(terminal: Terminal): void {
    this.assertAlive();
    checkResult("ghostty_key_encoder_set_from_terminal", this.ghostty.exports.ghostty_key_encoder_set_from_terminal(this.handle, terminal.handle));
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
    const evt = this.eventHandle ??= createHandle(ex, "ghostty_key_event_new", (slot) => ex.ghostty_key_event_new(0, slot));
    // Unlike a new event, a reused event remembers EVERYTHING. Reset even the omitted fields.
    checkResult("ghostty_key_event_set_action", ex.ghostty_key_event_set_action(evt, event.action));
    checkResult("ghostty_key_event_set_key", ex.ghostty_key_event_set_key(evt, event.key));
    checkResult("ghostty_key_event_set_mods", ex.ghostty_key_event_set_mods(evt, event.mods));
    checkResult("ghostty_key_event_set_consumed_mods", ex.ghostty_key_event_set_consumed_mods(evt, event.consumedMods ?? 0));
    checkResult("ghostty_key_event_set_composing", ex.ghostty_key_event_set_composing(evt, event.composing ? 1 : 0));
    checkResult("ghostty_key_event_set_unshifted_codepoint", ex.ghostty_key_event_set_unshifted_codepoint(evt, event.unshiftedCodepoint ?? 0));

    const encode = () => readOutput(ex, "ghostty_key_encoder_encode",
      (buf, len, written) => ex.ghostty_key_encoder_encode(this.handle, evt, buf, len, written), 64, this.output);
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
  encodeFor(terminal: Terminal, event: KeyEventInput): Uint8Array {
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

// Re-export the input shape for convenience (consumers often import from this module).
export type { KeyEvent, GhosttyCell, RGB, RenderCell } from "./types.ts";
export { CellFlags } from "./types.ts";

// Re-export the per-header VT modules for back-compat with consumers that
// imported `RenderState` from `./ghostty.js`. New code should reach for
// `./vt/render-state.js` directly.
export { RenderState } from "./vt/render-state.ts";

// Backwards-compat alias for upstream consumers that imported `GhosttyTerminal`.
// New code should use `Terminal` directly.
export { Terminal as GhosttyTerminal };
