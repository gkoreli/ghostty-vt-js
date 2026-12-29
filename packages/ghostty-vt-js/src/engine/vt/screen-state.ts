/** One native screen snapshot and its metadata. Headless readers and renderers consume
 * the same handle, but only a display needs object cells and GPU upload buffers. */
import { allocZeroedBytes, freeBytes } from "../../wasm/alloc.ts";
import * as RenderStateData from "../../wasm/abi/GhosttyRenderStateData.ts";
import {
  GhosttyRenderStateColorsLayout,
  GhosttyRenderStateOverscanLayout,
  GhosttyRenderStateOption,
  type GhosttyExports,
} from "../../wasm/abi.ts";
import { FrameMetadata } from "./frame-metadata.ts";
import { createHandle, withMemory } from "../../wasm/conventions.ts";
import { readRgb, readU8, writeU16 } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { GhosttyResult, type RGB, type RenderStateColors, type RenderStateCursor, RenderStateDirty } from "../types.ts";

export interface RenderStateDeps {
  readonly exports: GhosttyExports;
}

export class ScreenState {
  protected readonly deps: RenderStateDeps;
  /** @internal */
  readonly handle: number;
  protected _disposed = false;

  /** Dirty kind from the last `update()`. */
  dirty: RenderStateDirty = RenderStateDirty.FULL;

  /** A display may retain a completed synchronized update while parsing the next one. */
  get hasHeldFrame(): boolean { return false; }

  protected readonly frame: FrameMetadata;

  /** Effective colors after `update()`. */
  private _colors: RenderStateColors | null = null;

  private _colorsBuf?: { ptr: number; size: number };

  constructor(deps: RenderStateDeps) {
    this.deps = deps;
    const ex = deps.exports;
    this.handle = createHandle(ex, "ghostty_render_state_new", (slot) => ex.ghostty_render_state_new(0, slot));
    try {
      this.frame = new FrameMetadata(ex);
    } catch (error) {
      ex.ghostty_render_state_free(this.handle);
      throw error;
    }
  }

  update(terminalHandle: number, paint = false): RenderStateDirty {
    this.capture(terminalHandle);
    this.dirty = this.frame.read(this.handle, paint);
    return this.dirty;
  }

  protected capture(terminalHandle: number): void {
    this.assertAlive();
    this.releaseCachedRows();
    check("ghostty_render_state_update", this.deps.exports.ghostty_render_state_update(this.handle, terminalHandle));
  }

  /** Cols from the last `update()` snapshot. (`GHOSTTY_RENDER_STATE_DATA_COLS`) */
  get cols(): number {
    return this.frame.columns;
  }
  /** Rows from the last `update()` snapshot. (`GHOSTTY_RENDER_STATE_DATA_ROWS`) */
  get rows(): number {
    return this.frame.rows;
  }

  /**
   * Capture up to `above` rows of history over the viewport from the next update on (`GHOSTTY_RENDER_STATE_OPT_OVERSCAN`).
   * The row iterator then starts with them. Reset to zero and update again before handing the state to a viewport reader.
   */
  setOverscan(above: number): void {
    this.assertAlive();
    const ex = this.deps.exports;
    withMemory(ex, GhosttyRenderStateOverscanLayout.size, (overscan) => {
      writeU16(ex.memory, overscan + GhosttyRenderStateOverscanLayout.offset.above, Math.min(above, 0xffff));
      check(
        "ghostty_render_state_set(OVERSCAN)",
        ex.ghostty_render_state_set(this.handle, GhosttyRenderStateOption.OVERSCAN, overscan),
      );
    });
  }

  /** Acknowledge a fully consumed frame, including its per-row flags. */
  clearDirty(): void {
    this.assertAlive();
    check("ghostty_render_state_clean", this.deps.exports.ghostty_render_state_clean(this.handle));
    this.dirty = RenderStateDirty.NONE;
  }

  /** Read-only snapshot of the cursor at the time of the last `update()`. */
  get cursor(): RenderStateCursor {
    return this.frame.cursor;
  }

  /** Read-only snapshot of effective colors at the time of the last `update()`. */
  get colors(): RenderStateColors {
    this.assertAlive();
    if (!this._colors) this.refreshColors();
    return this._colors!;
  }

  /** Drop only the decoded copies. The native snapshot lives until the next update. */
  releaseCachedRows(): void {
    this._colors = null;
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.releaseCachedRows();
    this.frame.dispose();
    if (this._colorsBuf) {
      freeBytes(this.deps.exports, this._colorsBuf.ptr, this._colorsBuf.size);
      this._colorsBuf = undefined;
    }
    this.deps.exports.ghostty_render_state_free(this.handle);
  }

  private refreshColors(): void {
    const memory = this.deps.exports.memory;
    // Reuse one struct buffer across frames (audit B9). Size is constant for
    // the lifetime of the WASM module so this can never need re-sizing.
    if (!this._colorsBuf) {
      const size = GhosttyRenderStateColorsLayout.size;
      this._colorsBuf = { ptr: allocZeroedBytes(this.deps.exports, size), size };
    }
    const { ptr, size } = this._colorsBuf;
    // A sized struct: re-initialize it before each read (`ghostty_sized_init` sets `size` and zeroes the rest).
    this.deps.exports.ghostty_sized_init(ptr, size);
    const result = this.deps.exports.ghostty_render_state_get(this.handle, RenderStateData.COLORS, ptr);
    if (result === GhosttyResult.SUCCESS) {
      const bgOff = GhosttyRenderStateColorsLayout.offset.background;
      const fgOff = GhosttyRenderStateColorsLayout.offset.foreground;
      const cursorOff = GhosttyRenderStateColorsLayout.offset.cursor;
      const cursorHasOff = GhosttyRenderStateColorsLayout.offset.cursor_has_value;
      const paletteOff = GhosttyRenderStateColorsLayout.offset.palette;
      const palette: RGB[] = [];
      for (let i = 0; i < 256; i++) {
        palette.push(readRgb(memory, ptr + paletteOff + i * 3));
      }
      this._colors = {
        background: readRgb(memory, ptr + bgOff),
        foreground: readRgb(memory, ptr + fgOff),
        cursor: readRgb(memory, ptr + cursorOff),
        cursorHasValue: readU8(memory, ptr + cursorHasOff) !== 0,
        palette,
      };
    } else {
      // Fall back to neutral defaults so first-render before any update doesn't crash.
      this._colors = {
        background: { r: 0, g: 0, b: 0 },
        foreground: { r: 204, g: 204, b: 204 },
        cursor: { r: 255, g: 255, b: 255 },
        cursorHasValue: false,
        palette: Array.from({ length: 256 }, () => ({ r: 0, g: 0, b: 0 })),
      };
    }
  }

  protected assertAlive(): void {
    if (this._disposed) throw new Error("RenderState has been disposed");
  }
}
