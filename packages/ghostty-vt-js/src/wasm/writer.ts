/** Synchronous GhosttyWriter (io.h). A callback borrows bytes only until it returns.
 * Never call the terminal or user code from the sink, or expose a partial result on error.
 */
import { joinBytes } from "../domain/bytes.ts";
import { GhosttyResult, GhosttyWriterLayout, type GhosttyExports } from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { fnTableFor } from "./fn-table.ts";
import { writeU32 } from "./memory.ts";
import { check } from "./result.ts";

type Sink = (bytes: Uint8Array) => void;
interface Writer {
  index: number;
  sink?: (bytes: Uint8Array) => boolean;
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
        return state.sink(new Uint8Array(memory.buffer, ptr, len)) ? 1 : 0;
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

/** False only on an intentional size refusal. The caller must discard the entire attempt.
 * An I/O error without that refusal, or any other native error, still fails the read. */
export function writeTo(ex: GhosttyExports, name: string, produce: (writer: number) => number, sink: Sink, remaining = Infinity): boolean {
  const writer = writerFor(ex);
  return withMemory(ex, GhosttyWriterLayout.size, ptr => {
    writeU32(ex.memory, ptr + GhosttyWriterLayout.offset.write, writer.index);
    const previous = writer.sink;
    let refused = false;
    writer.sink = bytes => {
      if (bytes.length > remaining) {
        refused = true;
        return false;
      }
      remaining -= bytes.length;
      sink(bytes);
      return true;
    };
    try {
      const result = produce(ptr);
      if (refused && result === GhosttyResult.IO_ERROR) return false;
      check(name, result);
      if (refused) throw new Error("Producer ignored a refused write");
      return true;
    } finally {
      writer.sink = previous;
    }
  });
}
