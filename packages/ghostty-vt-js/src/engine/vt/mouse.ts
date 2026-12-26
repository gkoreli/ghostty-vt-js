/**
 * Mouse encoding — `mouse.h` + `mouse/encoder.h` + `mouse/event.h`
 * (`vendor/ghostty/include/ghostty/vt/`).
 *
 * Encodes mouse events into terminal escape sequences using the engine's own
 * encoder — the same code native Ghostty uses (`src/input/mouse_encode.zig`).
 * Supports X10, UTF-8, SGR, URxvt, and SGR-Pixels protocols and owns the
 * decisions our old hand-rolled JS encoder got only approximately right:
 *
 * - `shouldReport` filtering per tracking mode (X10: presses of L/M/R only;
 *   normal (1000): no motion; button (1002): motion only while a button is
 *   down; any (1003): everything) — `mouse_encode.zig:178-197`.
 * - Legacy (non-SGR) releases encode as button 3; wheel is 64/65; buttons
 *   8-11 are 128+ — `mouse_encode.zig:200-227`.
 * - Out-of-viewport suppression with release-always semantics, coordinate
 *   clamping, and motion dedup by cell (`OPT_TRACK_LAST_CELL`).
 *
 * ## Usage (mirrors the `c-vt-encode-mouse` official example)
 *
 * 1. `ghostty.createMouseEncoder()` once.
 * 2. Per event: `syncFromTerminal(term)` (pulls tracking mode + format from
 *    live terminal state — apps toggle modes 1000/1002/1003/1005/1006/1015
 *    at any time), `setSize(...)` if geometry changed, then `encode(...)`.
 * 3. `encode()` returns `null` when the event should NOT be reported (e.g.
 *    tracking disabled, motion in normal mode) — callers just skip sending.
 *
 * Every setter and the encoder check their `GhosttyResult` (1.0's "consistent setter names, results").
 *
 * VT_NOTE: `GhosttyMousePosition` is **surface-space pixels** (f32), not
 * cells — the encoder maps pixels → cells itself using `OPT_SIZE` geometry
 * (and emits raw pixels for SGR-Pixels mode 1016, which a JS cell-based
 * encoder could never support).
 *
 * ## External references (explore further)
 *
 * - [xterm ctlseqs — Mouse Tracking](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html#h2-Mouse-Tracking)
 *   — the canonical protocol spec: tracking modes (9/1000/1002/1003),
 *   coordinate formats (1005 UTF-8, 1006 SGR, 1015 URxvt, 1016 SGR-Pixels),
 *   button/modifier bit layout. When a TUI misbehaves, this is ground truth.
 * - [terminalguide — mouse](https://terminalguide.namepad.de/mouse/) — what
 *   real emulators actually do per mode, incl. edge cases ctlseqs leaves
 *   ambiguous (wheel in X10, release encoding differences).
 * - `vendor/ghostty/src/input/mouse_encode.zig` — the engine implementation
 *   this wraps; outranks both above for "what will WE emit".
 * - `vendor/ghostty/example/c-vt-encode-mouse/src/main.c` — official
 *   embedder usage this module mirrors.
 */

import {
  GhosttyMouseEncoderSizeLayout,
  GhosttyMousePositionLayout,
  GhosttyMouseAction,
  GhosttyMouseButton,
  GhosttyMouseEncoderOption,
  GhosttyMouseFormat,
  GhosttyMouseTrackingMode,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { createHandle, readOutput, ScratchBuffer, setScalar } from "../../wasm/conventions.ts";
import { check } from "../../wasm/result.ts";
import { checkWheelTravel, wheelRoute, type WheelRoute } from "../../domain/wheel.ts";
import type { NativeTerminal } from "../instance.ts";
import { VtModes, type Mods } from "../types.ts";

/** The program can change the route between any two input events. */
export function wheelRouteFor(terminal: NativeTerminal): WheelRoute {
  return wheelRoute({
    alternateScreen: terminal.isAlternateScreen(),
    mouseTracking: terminal.hasMouseTracking(),
    alternateScroll: terminal.getMode(VtModes.ALTERNATE_SCROLL),
  });
}

/** `GhosttyMouseAction` (`mouse/event.h`): `PRESS`, `RELEASE`, `MOTION`. */
export const MouseAction = GhosttyMouseAction;
export type MouseAction = GhosttyMouseAction;

/** `GhosttyMouseButton` (`mouse/event.h`). FOUR/FIVE are wheel up/down. */
export const MouseButton = GhosttyMouseButton;
export type MouseButton = GhosttyMouseButton;

/** `GhosttyMouseTrackingMode` (`mouse/encoder.h`, modes 9/1000/1002/1003). */
export const MouseTrackingMode = GhosttyMouseTrackingMode;

/** `GhosttyMouseFormat` (`mouse/encoder.h`, modes 1005/1006/1015/1016). */
export const MouseFormat = GhosttyMouseFormat;

/** `GhosttyMouseEncoderOption` (`mouse/encoder.h`). */
export const MouseEncoderOption = GhosttyMouseEncoderOption;

/** Surface geometry for pixel→cell mapping (`GhosttyMouseEncoderSize`). CSS px is fine as long as it's consistent. */
export interface MouseEncoderSize {
  screenWidth: number;
  screenHeight: number;
  cellWidth: number;
  cellHeight: number;
}

/** Input for {@link MouseEncoder.encode}. */
export interface MouseEventInput {
  action: MouseAction;
  /** `null` = motion with no button pressed (`ghostty_mouse_event_clear_button`). */
  button: MouseButton | null;
  /** `GhosttyMods` bitmask — same layout as key mods (SHIFT/CTRL/ALT/SUPER). */
  mods: Mods;
  /** Surface-space pixel X (relative to the terminal canvas origin). */
  x: number;
  /** Surface-space pixel Y. */
  y: number;
}

/**
 * A `GhosttyMouseEncoder` and the one `GhosttyMouseEvent` it encodes, both owned by this object. One per terminal:
 * the encoder is stateful (the last cell, a button held).
 */
export class MouseEncoder {
  private readonly exports: GhosttyExports;
  private readonly handle: number;
  /** Reusable `GhosttyMouseEvent` handle (created in ctor, freed on dispose). */
  private readonly eventHandle: number;
  private readonly scratch: ScratchBuffer;
  private _disposed = false;

  constructor(opts: { exports: GhosttyExports }) {
    this.exports = opts.exports;
    this.scratch = new ScratchBuffer(opts.exports);
    const ex = this.exports;
    this.handle = createHandle(ex, "ghostty_mouse_encoder_new", (slot) => ex.ghostty_mouse_encoder_new(0, slot));
    try {
      // Track the last cell before acquiring the event. A refused option or
      // event allocation can then release all resources in one place.
      this.setBoolOption(MouseEncoderOption.TRACK_LAST_CELL, true);
      this.eventHandle = createHandle(ex, "ghostty_mouse_event_new", (slot) => ex.ghostty_mouse_event_new(0, slot));
    } catch (error) {
      this.scratch.dispose();
      ex.ghostty_mouse_encoder_free(this.handle);
      throw error;
    }
  }

  /**
   * Pull the tracking mode and format from the terminal's live state (`ghostty_mouse_encoder_set_from_terminal`).
   * Since 1.0.2 this keeps the last cell, so syncing before every event no longer reports motion in the same cell.
   */
  syncFromTerminal(terminalHandle: number): void {
    this.assertAlive();
    check("ghostty_mouse_encoder_set_from_terminal", this.exports.ghostty_mouse_encoder_set_from_terminal(this.handle, terminalHandle));
  }

  /** Set surface geometry (`OPT_SIZE`) for pixel→cell mapping. A sized struct, initialized by `ghostty_sized_init`. */
  setSize(size: MouseEncoderSize): void {
    this.assertAlive();
    const ex = this.exports;
    const byteSize = GhosttyMouseEncoderSizeLayout.size;
    this.scratch.with(byteSize, (ptr) => {
      ex.ghostty_sized_init(ptr, byteSize);
      const view = new DataView(ex.memory.buffer);
      view.setUint32(ptr + GhosttyMouseEncoderSizeLayout.offset.screen_width, size.screenWidth, true);
      view.setUint32(ptr + GhosttyMouseEncoderSizeLayout.offset.screen_height, size.screenHeight, true);
      view.setUint32(ptr + GhosttyMouseEncoderSizeLayout.offset.cell_width, size.cellWidth, true);
      view.setUint32(ptr + GhosttyMouseEncoderSizeLayout.offset.cell_height, size.cellHeight, true);
      check("ghostty_mouse_encoder_set", ex.ghostty_mouse_encoder_set(this.handle, MouseEncoderOption.SIZE, ptr));
    });
  }

  /**
   * Tell the encoder whether any button is down (`OPT_ANY_BUTTON_PRESSED`): button-event tracking (1002) reports
   * motion only while one is.
   */
  setAnyButtonPressed(pressed: boolean): void {
    this.setBoolOption(MouseEncoderOption.ANY_BUTTON_PRESSED, pressed);
  }

  /** Clear encoder state (`ghostty_mouse_encoder_reset`) — e.g. on terminal reset. */
  reset(): void {
    this.assertAlive();
    check("ghostty_mouse_encoder_reset", this.exports.ghostty_mouse_encoder_reset(this.handle));
  }

  /**
   * Encode one event. Returns `null` when the event should not be reported (tracking off, motion in normal mode, the
   * same cell again); callers send nothing then.
   */
  encode(event: MouseEventInput): Uint8Array | null {
    this.assertAlive();
    const ex = this.exports;
    const evt = this.eventHandle;

    check("ghostty_mouse_event_set_action", ex.ghostty_mouse_event_set_action(evt, event.action));
    if (event.button === null) {
      check("ghostty_mouse_event_clear_button", ex.ghostty_mouse_event_clear_button(evt));
    } else {
      check("ghostty_mouse_event_set_button", ex.ghostty_mouse_event_set_button(evt, event.button));
    }
    check("ghostty_mouse_event_set_mods", ex.ghostty_mouse_event_set_mods(evt, event.mods));

    // GhosttyMousePosition ({ f32 x, f32 y }) is passed by pointer on wasm32: an aggregate by value (abi.ts).
    this.scratch.with(GhosttyMousePositionLayout.size, (posPtr) => {
      const view = new DataView(ex.memory.buffer);
      view.setFloat32(posPtr + GhosttyMousePositionLayout.offset.x, event.x, true);
      view.setFloat32(posPtr + GhosttyMousePositionLayout.offset.y, event.y, true);
      check("ghostty_mouse_event_set_position", ex.ghostty_mouse_event_set_position(evt, posPtr));
    });

    // Reports are under 32 bytes; readOutput retries once if the library asks for more.
    const bytes = readOutput(ex, "ghostty_mouse_encoder_encode", (buf, len, written) => ex.ghostty_mouse_encoder_encode(this.handle, evt, buf, len, written), 64, this.scratch);
    return bytes.length === 0 ? null : bytes;
  }

  /**
   * A single wheel event at one position with one set of modifiers. Only motion is
   * deduplicated by Ghostty. Repeated presses at this cell leave the same last cell
   * as one press (input/mouse_encode.zig). Never reuse an encoding across events.
   */
  encodeWheel(at: Pick<MouseEventInput, "x" | "y" | "mods">, rows: number, columns: number): Uint8Array | null {
    checkWheelTravel(rows, columns);
    const press = (button: MouseButton) => this.encode({ action: MouseAction.PRESS, button, mods: at.mods, x: at.x, y: at.y });
    const vertical = rows ? press(rows < 0 ? MouseButton.FOUR : MouseButton.FIVE) : null;
    const horizontal = columns ? press(columns < 0 ? MouseButton.SIX : MouseButton.SEVEN) : null;
    if (!vertical && !horizontal) return null;
    if (!horizontal && Math.abs(rows) === 1) return vertical;
    if (!vertical && Math.abs(columns) === 1) return horizontal;

    const split = (vertical?.length ?? 0) * Math.abs(rows);
    const bytes = new Uint8Array(split + (horizontal?.length ?? 0) * Math.abs(columns));
    if (vertical) {
      for (let i = 0; i < split; i += vertical.length) bytes.set(vertical, i);
    }
    if (horizontal) {
      for (let i = split; i < bytes.length; i += horizontal.length) bytes.set(horizontal, i);
    }
    return bytes;
  }

  /** Free the encoder and its event handle. */
  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.scratch.dispose();
    this.exports.ghostty_mouse_event_free(this.eventHandle);
    this.exports.ghostty_mouse_encoder_free(this.handle);
  }

  private assertAlive(): void {
    if (this._disposed) throw new Error("MouseEncoder has been disposed");
  }

  private setBoolOption(option: number, value: boolean): void {
    this.assertAlive();
    setScalar(this.exports, "ghostty_mouse_encoder_set", "bool", value, (ptr) => this.exports.ghostty_mouse_encoder_set(this.handle, option, ptr), this.scratch);
  }
}
