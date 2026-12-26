/**
 * Snapshots: the whole state of a terminal as bytes, and a terminal restored from them (`snapshot.h`,
 * `guides/snapshots.md`; ADR-032 decision 4). The screen and the parser's unfinished input come first, the scrollback
 * after. The byte format is versioned apart from the library and has no compatibility promise yet, so a snapshot is
 * restored only by the engine version that made it ({@link engineVersion}).
 */

import { GhosttyBuildInfo, GhosttyResult, GhosttySnapshotDecoderData, GhosttyTerminalOption, type GhosttyExports } from "./abi.ts";
import { joinBytes } from "../domain/bytes.ts";
import { withAllocation } from "./alloc.ts";
import { writeTo } from "./writer.ts";
import { createHandle, getScalar, readOutput, setScalar, withMemory } from "./conventions.ts";
import { offsetOf, sizeOf } from "./memory.ts";
import { check, GhosttyError } from "./result.ts";

/**
 * How much unfinished input a terminal keeps for its snapshots: an escape sequence or UTF-8 codepoint cut by the end
 * of a write. A sequence longer than this (a large OSC 52 or kitty graphics payload) makes the terminal unable to
 * encode until a later write finishes it; {@link encodeSnapshot} then throws and the caller falls back to a replay,
 * which takes the rest of the sequence in without showing it.
 */
export const CONTINUATION_MAX_BYTES = 64 * 1024;

/**
 * Keep unfinished input so a snapshot taken between writes carries it (`GHOSTTY_TERMINAL_OPT_CONTINUATION_MAX_BYTES`).
 * Turn it on before the first write: input written before it cannot be reconstructed.
 */
export function trackContinuation(exports: GhosttyExports, terminal: number, maxBytes = CONTINUATION_MAX_BYTES): void {
  setScalar(exports, "ghostty_terminal_set(OPT_CONTINUATION_MAX_BYTES)", "u32", maxBytes, (pointer) =>
    exports.ghostty_terminal_set(terminal, GhosttyTerminalOption.CONTINUATION_MAX_BYTES, pointer));
}

/**
 * The input that a write left unfinished (`ghostty_terminal_continuation_buf`): what another terminal must be written
 * to be in the middle of the same sequence or codepoint. Empty when nothing is, and null when it is longer than
 * {@link trackContinuation} keeps.
 */
export function continuationOf(exports: GhosttyExports, terminal: number): Uint8Array | null {
  try {
    return readOutput(exports, "ghostty_terminal_continuation_buf", (buffer, length, written) =>
      exports.ghostty_terminal_continuation_buf(terminal, buffer, length, written));
  } catch (error) {
    if (error instanceof GhosttyError && error.result === GhosttyResult.INVALID_VALUE) return null;
    throw error;
  }
}

/**
 * Encode the terminal's complete state once through Ghostty’s buffered writer. The terminal must hold still for the call,
 * which a synchronous caller guarantees.
 *
 * @throws {GhosttyError} With `GHOSTTY_INVALID_VALUE` when the parser is in the middle of input it did not keep.
 */
export function encodeSnapshot(exports: GhosttyExports, terminal: number): Uint8Array {
  const parts: Uint8Array[] = [];
  writeTo(exports, "ghostty_snapshot_encode", writer => exports.ghostty_snapshot_encode(terminal, writer),
    bytes => parts.push(bytes.slice()));
  return joinBytes(parts);
}

/**
 * Restore a terminal from a snapshot in one call (`ghostty_snapshot_decoder_new_buf`, `_decode`). The bytes may go on
 * past the snapshot: `consumed` says where it ended.
 *
 * @throws {GhosttyError} When the bytes are not one complete, valid snapshot.
 */
export function decodeSnapshot(exports: GhosttyExports, bytes: Uint8Array): { readonly terminal: number; readonly consumed: number } {
  if (bytes.length === 0) throw new Error("decodeSnapshot: empty snapshot");
  // The decoder borrows the bytes until FINISH or free.
  if (bytes.buffer === exports.memory.buffer) bytes = new Uint8Array(bytes);
  return withAllocation(exports, bytes.length, (data) => {
    new Uint8Array(exports.memory.buffer).set(bytes, data);
    const decoder = createHandle(exports, "ghostty_snapshot_decoder_new_buf", (slot) => exports.ghostty_snapshot_decoder_new_buf(0, slot, data, bytes.length));
    try {
      const terminal = createHandle(exports, "ghostty_snapshot_decoder_decode", (slot) => exports.ghostty_snapshot_decoder_decode(decoder, slot));
      try {
        const consumed = getScalar(exports, "ghostty_snapshot_decoder_get(SOURCE_OFFSET)", "u32", out =>
          exports.ghostty_snapshot_decoder_get(decoder, GhosttySnapshotDecoderData.SOURCE_OFFSET, out));
        return { terminal, consumed };
      } catch (error) {
        exports.ghostty_terminal_free(terminal);
        throw error;
      }
    } finally {
      exports.ghostty_snapshot_decoder_free(decoder);
    }
  });
}

/** The libghostty-vt version this module is (`GHOSTTY_BUILD_INFO_VERSION_STRING`), such as `1.0.2`. */
export function engineVersion(exports: GhosttyExports): string {
  return withMemory(exports, sizeOf("GhosttyString"), (string) => {
    check("ghostty_build_info(VERSION_STRING)", exports.ghostty_build_info(GhosttyBuildInfo.VERSION_STRING, string));
    const view = new DataView(exports.memory.buffer);
    const pointer = view.getUint32(string + offsetOf("GhosttyString", "ptr"), true);
    const length = view.getUint32(string + offsetOf("GhosttyString", "len"), true);
    return new TextDecoder().decode(new Uint8Array(exports.memory.buffer, pointer, length));
  });
}
