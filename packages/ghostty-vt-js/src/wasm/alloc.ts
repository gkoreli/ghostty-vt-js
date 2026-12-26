/**
 * Caller-owned WASM storage (wasm.h). Use a checked allocation and the original size
 * when freeing it. Handles and library-allocated output use different deallocators.
 */
import { GhosttyResult, type GhosttyExports } from "./abi.ts";
import { GhosttyError } from "./result.ts";

/** At most one WebAssembly page of input staging for writes and snapshots. */
export const STAGING_BYTES = 64 * 1024;

/** Caller-owned storage. A failed request must never turn into a write at address zero. */
export function allocateBytes(ex: GhosttyExports, size: number): number {
  if (size === 0) return 0;
  if (!Number.isInteger(size) || size < 0 || size > 0xffff_ffff) throw new RangeError("Invalid wasm32 allocation size");
  const ptr = ex.ghostty_wasm_alloc(size);
  if (!ptr) throw new GhosttyError("ghostty_wasm_alloc", GhosttyResult.OUT_OF_MEMORY);
  return ptr;
}

/** Only expose bytes the caller overwrites. For partial structs use withMemory instead. */
export function withAllocation<T>(ex: GhosttyExports, size: number, write: (ptr: number) => T): T {
  const ptr = allocateBytes(ex, size);
  try {
    return write(ptr);
  } finally {
    freeBytes(ex, ptr, size);
  }
}

/** For a long-lived struct whose owner initializes only some fields. */
export function allocZeroedBytes(exports: GhosttyExports, size: number): number {
  const ptr = allocateBytes(exports, size);
  new Uint8Array(exports.memory.buffer, ptr, size).fill(0);
  return ptr;
}

/** Free storage obtained from the WASM ABI allocator using its exact original size. */
export function freeBytes(exports: GhosttyExports, ptr: number, size: number): void {
  if (ptr) exports.ghostty_wasm_free(ptr, size);
}
