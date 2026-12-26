/**
 * @module wasm/memory
 *
 * Low-level helpers for reading from / writing to a `WebAssembly.Memory`
 * buffer at numeric pointers.
 *
 * VT_NOTE (audit B6): every helper here re-derives `DataView` / typed arrays
 * from `memory.buffer` at use time. Caching them across WASM calls is unsafe —
 * `WebAssembly.Memory.grow()` invalidates all existing views on the buffer.
 *
 * Struct layouts come from the generated ABI module ({@link ./abi}): `offsetOf` and `sizeOf` take a struct's and a
 * field's C names, checked by the compiler against the release's own manifest, so a misspelt field is a type error.
 */

import { FIELD_OFFSETS, SIZES } from "./abi.ts";

// =============================================================================
// Primitive reads
// =============================================================================

/** Read a little-endian u8 at `ptr`. */
export function readU8(memory: WebAssembly.Memory, ptr: number): number {
  return new Uint8Array(memory.buffer)[ptr];
}

/** Read a little-endian u16 at `ptr`. */
export function readU16(memory: WebAssembly.Memory, ptr: number): number {
  return new DataView(memory.buffer).getUint16(ptr, true);
}

/** Read a little-endian u32 at `ptr`. Used for opaque-handle out-parameters (WASM ptrs are 32-bit). */
export function readU32(memory: WebAssembly.Memory, ptr: number): number {
  return new DataView(memory.buffer).getUint32(ptr, true);
}

/** Read a little-endian i32 at `ptr`. */
export function readI32(memory: WebAssembly.Memory, ptr: number): number {
  return new DataView(memory.buffer).getInt32(ptr, true);
}

/** Read a little-endian u64 at `ptr`. Returned as a `bigint`. */
export function readU64(memory: WebAssembly.Memory, ptr: number): bigint {
  return new DataView(memory.buffer).getBigUint64(ptr, true);
}

// =============================================================================
// Primitive writes
// =============================================================================

/** Write one byte at `ptr`. */
export function writeU8(memory: WebAssembly.Memory, ptr: number, value: number): void {
  new DataView(memory.buffer).setUint8(ptr, value);
}

export function writeU16(memory: WebAssembly.Memory, ptr: number, value: number): void {
  new DataView(memory.buffer).setUint16(ptr, value, true);
}

/** Write a u32 at `ptr`. */
export function writeU32(memory: WebAssembly.Memory, ptr: number, value: number): void {
  new DataView(memory.buffer).setUint32(ptr, value, true);
}

/** Write an i32 at `ptr`. */
export function writeI32(memory: WebAssembly.Memory, ptr: number, value: number): void {
  new DataView(memory.buffer).setInt32(ptr, value, true);
}

// =============================================================================
// Struct accessors
// =============================================================================

/** RGB triple, mirrors `GhosttyColorRgb` from `color.h`. */
export interface RgbBytes {
  r: number;
  g: number;
  b: number;
}

/**
 * Read a `GhosttyColorRgb` (3 packed bytes) at `ptr`.
 *
 * Mirrors the layout from `color.h`: `{ uint8_t r, g, b }`.
 */
export function readRgb(memory: WebAssembly.Memory, ptr: number): RgbBytes {
  const bytes = new Uint8Array(memory.buffer);
  return { r: bytes[ptr], g: bytes[ptr + 1], b: bytes[ptr + 2] };
}

/** A struct or union the module's manifest describes. */
export type StructName = keyof typeof FIELD_OFFSETS;

/** A field of one of them, by its C name. */
export type FieldName<S extends StructName> = keyof (typeof FIELD_OFFSETS)[S] & string;

/** A field's byte offset inside its struct (`offsetof` in C). */
export function offsetOf<S extends StructName>(struct: S, field: FieldName<S>): number {
  const fields: Readonly<Record<string, number>> = FIELD_OFFSETS[struct];
  return fields[field]!;
}

/** A type's byte size (`sizeof` in C): any struct, union, enum, alias, packed struct or handle the manifest describes. */
export function sizeOf(type: keyof typeof SIZES): number {
  return SIZES[type];
}

/** Copy a borrowed length-delimited GhosttyString while its owner is still valid. */
export function readString(memory: WebAssembly.Memory, pointer: number): string {
  const data = readU32(memory, pointer + offsetOf("GhosttyString", "ptr"));
  const length = readU32(memory, pointer + offsetOf("GhosttyString", "len"));
  return length && data ? new TextDecoder().decode(new Uint8Array(memory.buffer, data, length)) : "";
}

/** Read a NUL-terminated UTF-8 string the module returned, such as `ghostty_version()` or `ghostty_type_json()`. */
export function readCString(memory: WebAssembly.Memory, pointer: number): string {
  const view = new Uint8Array(memory.buffer);
  const end = view.indexOf(0, pointer);
  if (pointer < 0 || end < 0) throw new RangeError("Invalid or unterminated native string");
  return new TextDecoder().decode(view.subarray(pointer, end));
}
