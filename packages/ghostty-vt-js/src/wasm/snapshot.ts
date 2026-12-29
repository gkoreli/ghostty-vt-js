/**
 * Snapshots: the whole state of a terminal as bytes, and a terminal restored from them (`snapshot.h`,
 * `guides/snapshots.md`; ADR-032 decision 4). The screen and the parser's unfinished input come first, the scrollback
 * after. The byte format is versioned apart from the library and has no compatibility promise yet, so a snapshot is
 * restored only by the engine version that made it ({@link engineVersion}).
 */

import * as GhosttyBuildInfo from "./abi/GhosttyBuildInfo.ts";
import * as GhosttySnapshotDecoderData from "./abi/GhosttySnapshotDecoderData.ts";
import * as GhosttyTerminalOption from "./abi/GhosttyTerminalOption.ts";
import {
  GhosttyStringLayout,
  GhosttyResult,
  GhosttySnapshotDecoderOption,
  type GhosttyExports,
} from "./abi.ts";
import { STAGING_BYTES, withAllocation } from "./alloc.ts";
import { withReader } from "./reader.ts";
import { writeBytes } from "./writer.ts";
import { createHandle, getScalar, readOutput, setScalar, withMemory } from "./conventions.ts";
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

/** A peer may track longer sequences. Accept them, but release an oversized allocation
 * before adopting our limit. Shrinking a live tracker alone retains its capacity. */
function resumeTracking(exports: GhosttyExports, terminal: number): void {
  const length = getScalar(exports, "ghostty_terminal_continuation_buf", "u32", out => {
    const result = exports.ghostty_terminal_continuation_buf(terminal, 0, 0, out);
    return result === GhosttyResult.OUT_OF_SPACE ? GhosttyResult.SUCCESS : result;
  });
  if (length > CONTINUATION_MAX_BYTES) trackContinuation(exports, terminal, 0);
  trackContinuation(exports, terminal);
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
 * At EOF only the kind of unfinished parser state matters. A UTF-8 prefix
 * occupies at most three bytes. A larger retained suffix must be VT control
 * data and can stay in the terminal, even for a long OSC clipboard payload.
 */
export function continuationKind(exports: GhosttyExports, terminal: number): "none" | "utf8" | "control" | "unavailable" {
  const limit = 3;
  return withMemory(exports, 4 + limit, written => {
    const buffer = written + 4;
    const result = exports.ghostty_terminal_continuation_buf(terminal, buffer, limit, written);
    if (result === GhosttyResult.INVALID_VALUE) return "unavailable";
    if (result === GhosttyResult.OUT_OF_SPACE) return "control";
    check("ghostty_terminal_continuation_buf", result);
    const memory = exports.memory.buffer;
    const length = new DataView(memory).getUint32(written, true);
    if (!length) return "none";
    const prefix = new Uint8Array(memory, buffer, length);
    // A partial UTF-8 character alone produces no text. Even a one-byte ESC does.
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(prefix, { stream: true }) ? "control" : "utf8";
  });
}

/**
 * Encode the terminal's complete state once through Ghostty’s buffered writer. The terminal must hold still for the call,
 * which a synchronous caller guarantees.
 *
 * @throws {GhosttyError} With `GHOSTTY_INVALID_VALUE` when the parser is in the middle of input it did not keep.
 */
export function encodeSnapshot(exports: GhosttyExports, terminal: number): Uint8Array {
  return writeBytes(exports, "ghostty_snapshot_encode", writer => exports.ghostty_snapshot_encode(terminal, writer));
}

/**
 * Restore a terminal from a snapshot in one call (`ghostty_snapshot_decoder_decode`). The bytes may go on
 * past the snapshot: `consumed` says where it ended.
 *
 * @throws {GhosttyError} When the bytes are not one complete, valid snapshot.
 */
export function decodeSnapshot(exports: GhosttyExports, bytes: Uint8Array, retainContinuation = false): { readonly terminal: number; readonly consumed: number } {
  if (bytes.length === 0) throw new Error("decodeSnapshot: empty snapshot");
  // Allocating the decoder can detach a caller's view into the same memory.
  if (bytes.buffer === exports.memory.buffer) bytes = new Uint8Array(bytes);
  if (bytes.length > STAGING_BYTES) {
    // Supply the requested bytes directly into the decoder's buffers. This avoids
    // growing linear memory to fit a second copy of the entire encoded history.
    return withReader(exports, bytes, reader => {
      const decoder = createHandle(exports, "ghostty_snapshot_decoder_new", slot => exports.ghostty_snapshot_decoder_new(0, slot, reader));
      return decode(exports, decoder, retainContinuation);
    });
  }
  // For small snapshots a single bounded copy avoids dozens of callbacks.
  return withAllocation(exports, bytes.length, (data) => {
    new Uint8Array(exports.memory.buffer).set(bytes, data);
    const decoder = createHandle(exports, "ghostty_snapshot_decoder_new_buf", (slot) => exports.ghostty_snapshot_decoder_new_buf(0, slot, data, bytes.length));
    return decode(exports, decoder, retainContinuation);
  });
}

/** Either type of source stays valid through decoder cleanup, including on truncation or allocation failure. */
function decode(exports: GhosttyExports, decoder: number, retainContinuation: boolean) {
  try {
    // The default restores the parser but discards the exact bytes that started
    // its unfinished instruction. Enabling tracking after decode is too late.
    if (retainContinuation) {
      setScalar(exports, "ghostty_snapshot_decoder_set(RETAIN_CONTINUATION)", "bool", true, ptr =>
        exports.ghostty_snapshot_decoder_set(decoder, GhosttySnapshotDecoderOption.RETAIN_CONTINUATION, ptr));
    }
    const terminal = createHandle(exports, "ghostty_snapshot_decoder_decode", (slot) => exports.ghostty_snapshot_decoder_decode(decoder, slot));
    try {
      const consumed = getScalar(exports, "ghostty_snapshot_decoder_get(SOURCE_OFFSET)", "u32", out =>
        exports.ghostty_snapshot_decoder_get(decoder, GhosttySnapshotDecoderData.SOURCE_OFFSET, out));
      if (retainContinuation) resumeTracking(exports, terminal);
      return { terminal, consumed };
    } catch (error) {
      exports.ghostty_terminal_free(terminal);
      throw error;
    }
  } finally {
    exports.ghostty_snapshot_decoder_free(decoder);
  }
}

/** The libghostty-vt version this module is (`GHOSTTY_BUILD_INFO_VERSION_STRING`), such as `1.0.2`. */
export function engineVersion(exports: GhosttyExports): string {
  return withMemory(exports, GhosttyStringLayout.size, (string) => {
    check("ghostty_build_info(VERSION_STRING)", exports.ghostty_build_info(GhosttyBuildInfo.VERSION_STRING, string));
    const view = new DataView(exports.memory.buffer);
    const pointer = view.getUint32(string + GhosttyStringLayout.offset.ptr, true);
    const length = view.getUint32(string + GhosttyStringLayout.offset.len, true);
    return new TextDecoder().decode(new Uint8Array(exports.memory.buffer, pointer, length));
  });
}
