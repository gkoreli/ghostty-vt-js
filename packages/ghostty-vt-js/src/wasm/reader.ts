/** Synchronous GhosttyReader (io.h). A successful read of zero bytes means permanent EOF. */
import { GhosttyReaderLayout, type GhosttyExports } from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { fnTableFor } from "./fn-table.ts";
import { writeU32 } from "./memory.ts";

/** The owner of the native reader must finish or free it before the callback returns. */
export function withReader<T>(ex: GhosttyExports, source: Uint8Array, consume: (reader: number) => T): T {
  let offset = 0;
  const read = fnTableFor(ex).installCallback("GhosttyReaderFn", (_, ptr, capacity, out) => {
    try {
      const length = Math.min(source.length - offset, capacity);
      // The decoder supplies the destination and can grow its memory between callbacks.
      if (length) new Uint8Array(ex.memory.buffer, ptr, length).set(source.subarray(offset, offset + length));
      writeU32(ex.memory, out, length);
      offset += length;
      return 1;
    } catch {
      return 0; // Let the decoder unwind with IO_ERROR.
    }
  });
  try {
    return withMemory(ex, GhosttyReaderLayout.size, (ptr) => {
      writeU32(ex.memory, ptr + GhosttyReaderLayout.offset.read, read.index);
      return consume(ptr);
    });
  } finally {
    read.release();
  }
}
