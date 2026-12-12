/**
 * @module wasm/conventions
 *
 * The few shapes every libghostty-vt call takes, once (`dist/doxygen/pages/conventions.md`, `values.md`, `memory.md`):
 *
 * - **Handles.** A `_new` function takes an allocator (0 for the default) and writes the handle through a pointer;
 *   {@link createHandle} gives it a slot, checks the result and takes the handle with `ghostty_wasm_take_opaque`.
 * - **Keyed values.** `_get` and `_set` take a key and a pointer to a value of the key's type;
 *   {@link setScalar} and {@link getScalar} put the value in memory, make the call and check it.
 * - **Output buffers.** A function that writes bytes takes a buffer, its length and `out_written`, and answers
 *   `GHOSTTY_OUT_OF_SPACE` with the size it needs; {@link readOutput} asks once and retries once at that size.
 * - **Library allocations.** A buffer the library allocates is the caller's to free with `ghostty_free`;
 *   {@link takeAllocated} copies it out and frees it.
 *
 * Every helper reads `memory.buffer` again after the call it makes, since any call can grow memory (`wasm.h`).
 *
 * @internal This module is not part of the public API.
 */

import { GhosttyResult, type GhosttyExports } from "./abi.ts";
import { offsetOf, sizeOf } from "./memory.ts";
import { check, GhosttyError } from "./result.ts";

/** A scalar's C type, as a keyed getter or setter takes it. */
export type ScalarType = "bool" | "u8" | "u16" | "u32" | "i32" | "f32";

const SCALAR_SIZE: Record<ScalarType, number> = { bool: 1, u8: 1, u16: 2, u32: 4, i32: 4, f32: 4 };

function writeScalar(memory: WebAssembly.Memory, pointer: number, type: ScalarType, value: number | boolean): void {
  const view = new DataView(memory.buffer);
  const n = typeof value === "boolean" ? (value ? 1 : 0) : value;
  switch (type) {
    case "bool":
    case "u8":
      view.setUint8(pointer, n);
      break;
    case "u16":
      view.setUint16(pointer, n, true);
      break;
    case "u32":
      view.setUint32(pointer, n >>> 0, true);
      break;
    case "i32":
      view.setInt32(pointer, n, true);
      break;
    case "f32":
      view.setFloat32(pointer, n, true);
      break;
  }
}

function readScalar(memory: WebAssembly.Memory, pointer: number, type: ScalarType): number {
  const view = new DataView(memory.buffer);
  switch (type) {
    case "bool":
    case "u8":
      return view.getUint8(pointer);
    case "u16":
      return view.getUint16(pointer, true);
    case "u32":
      return view.getUint32(pointer, true);
    case "i32":
      return view.getInt32(pointer, true);
    case "f32":
      return view.getFloat32(pointer, true);
  }
}

/**
 * Create a handle with a `_new`-style call: `create` receives the slot to write the handle to and returns the call's
 * result.
 *
 * @throws {GhosttyError} If the call fails; no handle is left behind.
 */
export function createHandle(exports: GhosttyExports, functionName: string, create: (slot: number) => number): number {
  const slot = exports.ghostty_wasm_alloc_opaque();
  if (slot === 0) throw new GhosttyError("ghostty_wasm_alloc_opaque", GhosttyResult.OUT_OF_MEMORY);
  try {
    check(functionName, create(slot));
    return exports.ghostty_wasm_take_opaque(slot);
  } finally {
    exports.ghostty_wasm_free_opaque(slot);
  }
}

/**
 * Run `fn` with `size` zeroed bytes of WebAssembly memory, freed afterwards. A size of 0 passes NULL, as
 * `ghostty_wasm_alloc(0)` does, which every C function given a zero length accepts.
 */
export function withMemory<T>(exports: GhosttyExports, size: number, fn: (pointer: number) => T): T {
  if (size === 0) return fn(0);
  const pointer = exports.ghostty_wasm_alloc(size);
  if (pointer === 0) throw new GhosttyError("ghostty_wasm_alloc", GhosttyResult.OUT_OF_MEMORY);
  new Uint8Array(exports.memory.buffer, pointer, size).fill(0);
  try {
    return fn(pointer);
  } finally {
    exports.ghostty_wasm_free(pointer, size);
  }
}

const encoder = new TextEncoder();

/**
 * One lazy, bounded allocation per owner. A synchronous borrow ends when the callback returns.
 * Nested borrows and large payloads get independent temporary storage. Keep only the address
 * between calls, since a WASM call can replace memory.buffer.
 */
export class ScratchBuffer {
  private pointer = 0;
  private busy = false;
  private readonly exports: GhosttyExports;
  private readonly capacity: number;

  constructor(exports: GhosttyExports, capacity = 128) {
    this.exports = exports;
    this.capacity = capacity;
  }

  with<T>(size: number, fn: (pointer: number) => T): T {
    const ex = this.exports;
    if (this.busy || size > this.capacity || size === 0) return withMemory(ex, size, fn);
    if (!this.pointer) {
      this.pointer = ex.ghostty_wasm_alloc(this.capacity);
      if (!this.pointer) throw new GhosttyError("ghostty_wasm_alloc", GhosttyResult.OUT_OF_MEMORY);
    }
    new Uint8Array(ex.memory.buffer, this.pointer, size).fill(0);
    this.busy = true;
    try {
      return fn(this.pointer);
    } finally {
      this.busy = false;
    }
  }

  /** Pass a non-owning GhosttyString by pointer on wasm32. Release any native borrow before returning. */
  withString<T>(text: string, fn: (pointer: number) => T): T {
    const header = sizeOf("GhosttyString");
    // Three bytes per UTF-16 unit covers even lone surrogates.
    const capacity = text.length * 3;
    return this.with(header + capacity, (ptr) => {
      const bytes = new Uint8Array(this.exports.memory.buffer, ptr + header, capacity);
      const length = encoder.encodeInto(text, bytes).written;
      const view = new DataView(this.exports.memory.buffer);
      view.setUint32(ptr + offsetOf("GhosttyString", "ptr"), ptr + header, true);
      view.setUint32(ptr + offsetOf("GhosttyString", "len"), length, true);
      return fn(ptr);
    });
  }

  dispose(): void {
    if (this.pointer) this.exports.ghostty_wasm_free(this.pointer, this.capacity);
    this.pointer = 0;
  }
}

/** Set a keyed option to a scalar: `set` receives the pointer to the value and returns the call's result. */
export function setScalar(exports: GhosttyExports, functionName: string, type: ScalarType, value: number | boolean, set: (pointer: number) => number, scratch?: ScratchBuffer): void {
  const apply = (pointer: number) => {
    writeScalar(exports.memory, pointer, type, value);
    check(functionName, set(pointer));
  };
  if (scratch) scratch.with(SCALAR_SIZE[type], apply);
  else withMemory(exports, SCALAR_SIZE[type], apply);
}

/** Read a keyed scalar: `get` receives the pointer to write it to and returns the call's result. */
export function getScalar(exports: GhosttyExports, functionName: string, type: ScalarType, get: (pointer: number) => number): number {
  return withMemory(exports, SCALAR_SIZE[type], (pointer) => {
    check(functionName, get(pointer));
    return readScalar(exports.memory, pointer, type);
  });
}

/**
 * Read what a function writes into a caller's buffer (`buf`, `buf_len`, `out_written`): one call with a buffer of
 * `initialSize`, and on `GHOSTTY_OUT_OF_SPACE` one more at the size the library asked for.
 */
export function readOutput(
  exports: GhosttyExports,
  functionName: string,
  fill: (buffer: number, length: number, outWritten: number) => number,
  initialSize = 256,
  scratch?: ScratchBuffer,
): Uint8Array {
  let size = initialSize;
  for (let attempt = 0; attempt < 2; attempt++) {
    // A wasm32 size_t followed by the byte buffer. The result must outlive the next borrow.
    const read = (outWritten: number) => {
      const buffer = outWritten + 4;
      const result = fill(buffer, size, outWritten);
      const written = new DataView(exports.memory.buffer).getUint32(outWritten, true);
      if (result === GhosttyResult.OUT_OF_SPACE) {
        size = written;
        return null;
      }
      check(functionName, result);
      return new Uint8Array(exports.memory.buffer, buffer, written).slice();
    };
    const copy = scratch ? scratch.with(4 + size, read) : withMemory(exports, 4 + size, read);
    if (copy) return copy;
  }
  throw new GhosttyError(functionName, GhosttyResult.OUT_OF_SPACE);
}

/** Copy out a buffer the library allocated (`ptr`, `len`) and free it with `ghostty_free` and the default allocator. */
export function takeAllocated(exports: GhosttyExports, pointer: number, length: number): Uint8Array {
  if (pointer === 0 || length === 0) return new Uint8Array(0);
  const copy = new Uint8Array(exports.memory.buffer, pointer, length).slice();
  exports.ghostty_free(0, pointer, length);
  return copy;
}
