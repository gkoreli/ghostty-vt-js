import { GhosttyRenderStateRowCellsData as Data, GhosttyResult, type GhosttyExports } from "./abi.ts";
import { allocateBytes, freeBytes } from "./alloc.ts";
import { offsetOf, readU32, sizeOf } from "./memory.ts";
import { check } from "./result.ts";

const HEADER = "GhosttyCodepointBuffer";
const INLINE = 16;
export const GRAPHEME_BYTES = sizeOf(HEADER) + INLINE * 4;

/** The selected cell's Unicode scalars, base first (render.h). The row reader lends
 * GRAPHEME_BYTES of aligned storage. Only an unusually long cluster needs more. */
export class GraphemeBuffer {
  private readonly ex: GhosttyExports;
  private readonly header: number;
  private pointer: number;
  private capacity = INLINE;

  constructor(ex: GhosttyExports, header: number) {
    this.ex = ex;
    this.header = header;
    this.pointer = header + sizeOf(HEADER);
  }

  /** Index into a fresh Uint32Array over the instance's memory, valid until the next read. */
  get start(): number {
    return this.pointer >>> 2;
  }

  read(cells: number): number {
    const { ex, header } = this;
    for (let attempt = 0; ; attempt++) {
      const view = new DataView(ex.memory.buffer, header, sizeOf(HEADER));
      view.setUint32(offsetOf(HEADER, "ptr"), this.pointer, true);
      view.setUint32(offsetOf(HEADER, "cap"), this.capacity, true);
      view.setUint32(offsetOf(HEADER, "len"), 0, true);
      const result = ex.ghostty_render_state_row_cells_get(cells, Data.GRAPHEMES_BUF, header);
      const length = readU32(ex.memory, header + offsetOf(HEADER, "len"));
      if (result === GhosttyResult.OUT_OF_SPACE && !attempt && length > this.capacity) {
        const capacity = Math.max(length, this.capacity * 2);
        const next = allocateBytes(ex, capacity * 4);
        this.dispose();
        this.pointer = next;
        this.capacity = capacity;
        continue;
      }
      check("ghostty_render_state_row_cells_get(GRAPHEMES_BUF)", result);
      if (length > this.capacity) throw new RangeError("Invalid grapheme length");
      return length;
    }
  }

  dispose(): void {
    if (this.capacity > INLINE) freeBytes(this.ex, this.pointer, this.capacity * 4);
    this.capacity = INLINE;
    this.pointer = this.header + sizeOf(HEADER);
  }
}
