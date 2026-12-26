import { GhosttyRenderStateData as Key, GhosttyResult, type GhosttyExports } from "../../wasm/abi.ts";
import { allocZeroedBytes, freeBytes } from "../../wasm/alloc.ts";
import { offsetOf, sizeOf } from "../../wasm/memory.ts";
import { check } from "../../wasm/result.ts";
import { CursorVisualStyle, type RenderStateCursor, type RenderStateDirty } from "../types.ts";
import { packRgb } from "./row-cells.ts";
import { WRAP_BYTES } from "./row-wrap.ts";

// One stable set of output pointers for the lifetime of a render state. Align each
// output to its C type. The cursor is a sized struct, laid out by the pinned ABI.
const CURSOR = "GhosttyRenderStateCursor";
const COLS = 0, ROWS = 2, DIRTY = 4, POSITION = 8;
const FOREGROUND = POSITION + sizeOf(CURSOR);
const BACKGROUND = FOREGROUND + sizeOf("GhosttyColorRgb");
const CURSOR_COLOR = BACKGROUND + sizeOf("GhosttyColorRgb");
const REQUIRED = [
  [Key.COLS, COLS], [Key.ROWS, ROWS], [Key.DIRTY, DIRTY], [Key.CURSOR, POSITION],
] as const;
const FIELDS = [
  ...REQUIRED, [Key.COLOR_FOREGROUND, FOREGROUND], [Key.COLOR_BACKGROUND, BACKGROUND],
  // get_multi stops at the first missing value. Only the final color is optional.
  [Key.COLOR_CURSOR, CURSOR_COLOR],
] as const;
const KEYS = (CURSOR_COLOR + sizeOf("GhosttyColorRgb") + 3) & ~3;
const VALUES = KEYS + FIELDS.length * 4;
const WRITTEN = VALUES + FIELDS.length * 4;
const WORK = (WRITTEN + 4 + 7) & ~7;
const SIZE = WORK + WRAP_BYTES;

/** Shared by headless, Canvas and WebGL. Only the packed renderer needs the three colors. */
export class FrameMetadata {
  private readonly ex: GhosttyExports;
  private readonly base: number;
  /** Aligned space for a row value, iterator slot or wrap query between metadata reads. */
  readonly work: number;
  columns = 0;
  rows = 0;
  cursor: RenderStateCursor = {
    hasValue: false, x: 0, y: 0, visible: false, blinking: false, visualStyle: CursorVisualStyle.BLOCK,
  };
  foreground = 0;
  background = 0;
  cursorColor = 0;

  constructor(ex: GhosttyExports) {
    this.ex = ex;
    this.base = allocZeroedBytes(ex, SIZE);
    this.work = this.base + WORK;
    const view = new DataView(ex.memory.buffer, this.base, SIZE);
    view.setUint32(POSITION + offsetOf(CURSOR, "size"), sizeOf(CURSOR), true);
    FIELDS.forEach(([key, at], i) => {
      view.setUint32(KEYS + i * 4, key, true);
      view.setUint32(VALUES + i * 4, this.base + at, true);
    });
  }

  read(handle: number, colors: boolean): RenderStateDirty {
    const { ex, base } = this;
    const count = colors ? FIELDS.length : REQUIRED.length;
    const result = ex.ghostty_render_state_get_multi(handle, count, base + KEYS, base + VALUES, base + WRITTEN);
    const view = new DataView(ex.memory.buffer, base, SIZE);
    const written = view.getUint32(WRITTEN, true);
    const noCursorColor = colors && result === GhosttyResult.NO_VALUE && written === count - 1;
    if (!noCursorColor) {
      check("ghostty_render_state_get_multi", result);
      if (written !== count) throw new Error("Incomplete render state metadata");
    }
    this.columns = view.getUint16(COLS, true);
    this.rows = view.getUint16(ROWS, true);
    const hasValue = !!view.getUint8(POSITION + offsetOf(CURSOR, "viewport_has_value"));
    // The engine leaves x and y undefined offscreen, including after a visible frame.
    this.cursor = {
      hasValue,
      x: hasValue ? view.getUint16(POSITION + offsetOf(CURSOR, "viewport_x"), true) : 0,
      y: hasValue ? view.getUint16(POSITION + offsetOf(CURSOR, "viewport_y"), true) : 0,
      visible: !!view.getUint8(POSITION + offsetOf(CURSOR, "visible")),
      blinking: !!view.getUint8(POSITION + offsetOf(CURSOR, "blinking")),
      visualStyle: view.getUint32(POSITION + offsetOf(CURSOR, "visual_style"), true) as CursorVisualStyle,
    };
    if (colors) {
      const bytes = new Uint8Array(view.buffer, base, SIZE);
      this.foreground = packRgb(bytes, FOREGROUND);
      this.background = packRgb(bytes, BACKGROUND);
      this.cursorColor = noCursorColor ? this.foreground : packRgb(bytes, CURSOR_COLOR);
    }
    return view.getUint32(DIRTY, true) as RenderStateDirty;
  }

  dispose(): void { freeBytes(this.ex, this.base, SIZE); }
}
