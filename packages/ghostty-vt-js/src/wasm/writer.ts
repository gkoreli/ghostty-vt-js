/** Synchronous GhosttyWriter (io.h). A callback borrows bytes only until it returns.
 * Never call the terminal or user code from the sink, or expose a partial result on error.
 */
import { joinBytes } from "../domain/bytes.ts";
import { GhosttyWriterLayout, type GhosttyExports } from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { fnTableFor } from "./fn-table.ts";
import { writeU32 } from "./memory.ts";
import { check } from "./result.ts";

type Sink = (bytes: Uint8Array) => void;
interface Writer {
  index: number;
  sink?: Sink;
}

const writers = new WeakMap<WebAssembly.Table, Writer>();

/** One slot per instance. Keep neither a sink nor a borrowed view between calls. */
function writerFor(ex: GhosttyExports): Writer {
  const { __indirect_function_table: table, memory } = ex;
  let writer = writers.get(table);
  if (!writer) {
    const state: Writer = { index: 0 };
    state.index = fnTableFor(ex).installCallback("GhosttyWriterFn", (_, ptr, len) => {
      if (!state.sink) return 0;
      try {
        state.sink(new Uint8Array(memory.buffer, ptr, len));
        return 1;
      } catch {
        // Refuse the write. Ghostty unwinds with IO_ERROR before JavaScript throws.
        return 0;
      }
    }).index;
    writer = state;
    writers.set(table, state);
  }
  return writer;
}

/** A complete, transferable result. Copy each chunk before the producer reuses its storage. */
export function writeBytes(ex: GhosttyExports, name: string, produce: (writer: number) => number): Uint8Array {
  const parts: Uint8Array[] = [];
  writeTo(ex, name, produce, bytes => parts.push(bytes.slice()));
  return joinBytes(parts);
}

export function writeTo(ex: GhosttyExports, name: string, produce: (writer: number) => number, sink: Sink): void {
  const writer = writerFor(ex);
  withMemory(ex, GhosttyWriterLayout.size, ptr => {
    writeU32(ex.memory, ptr + GhosttyWriterLayout.offset.write, writer.index);
    const previous = writer.sink;
    writer.sink = sink;
    try {
      check(name, produce(ptr));
    } finally {
      writer.sink = previous;
    }
  });
}
