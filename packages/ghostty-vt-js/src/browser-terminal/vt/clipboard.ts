/**
 * Clipboard writes a program asks for. OSC 52, iTerm2's OSC 1337 Copy and kitty's OSC 5522
 * (https://sw.kovidgoyal.net/kitty/clipboard/) all reach one effect, CLIPBOARD_WRITE, as one decoded request:
 * a location and the value in one or more MIME representations (`GhosttyClipboardWrite`, `terminal.h`).
 *
 * "A write is a request, not a command" (`guides/effects.md`, "Clipboard writes"): the embedder decides, and answers
 * by calling the request's `reply` before the callback returns. OSC 5522 tells the program the answer (DONE, EPERM,
 * ENOSYS, EBUSY, EINVAL, EIO); OSC 52 and OSC 1337 have no answer and the engine discards it. An OSC 52 payload
 * that isn't base64, or that names several locations, never reaches the effect.
 *
 * What the browser terminal decides is in `../clipboard.ts`.
 */

import { GhosttyClipboardLocation, GhosttyClipboardWriteResult, type GhosttyExports } from "../../wasm/abi.ts";
import { withMemory } from "../../wasm/conventions.ts";
import { offsetOf, readU32, sizeOf, writeU32 } from "../../wasm/memory.ts";

/** `standard` is the system clipboard; `selection` and `primary` are the X11 selections a program can name. */
export type ClipboardLocation = Lowercase<keyof typeof GhosttyClipboardLocation>;

/** The answer to a write: `success`, `denied`, `unsupported`, `busy`, `invalid_data` or `io_error`. */
export type ClipboardWriteResult = Lowercase<keyof typeof GhosttyClipboardWriteResult>;

/** One representation of the value: OSC 52 and OSC 1337 send `text/plain`; OSC 5522 may send several. */
export interface ClipboardContent {
  readonly mime: string;
  /** Decoded bytes, copied out of the engine. */
  readonly data: Uint8Array;
}

/** A program's clipboard write, copied out of the engine's borrowed request. */
export interface ClipboardWrite {
  readonly location: ClipboardLocation;
  /** Every representation of one value, to be written together. Empty asks to clear the clipboard. */
  readonly contents: readonly ClipboardContent[];
  /** The writing program's name when the protocol carries one, else "". */
  readonly program: string;
}

const locationNames = new Map<number, ClipboardLocation>(
  Object.entries(GhosttyClipboardLocation).map(([name, value]) => [value, name.toLowerCase() as ClipboardLocation]),
);

/** Copy the bytes of the `GhosttyString` at `pointer`. */
function readBytes(memory: WebAssembly.Memory, pointer: number): Uint8Array {
  const data = readU32(memory, pointer + offsetOf("GhosttyString", "ptr"));
  const length = readU32(memory, pointer + offsetOf("GhosttyString", "len"));
  return new Uint8Array(memory.buffer, data, length).slice();
}

/** Read the `GhosttyClipboardWrite` at `pointer`; null for a location this module doesn't know. */
export function readClipboardWrite(memory: WebAssembly.Memory, pointer: number): ClipboardWrite | null {
  const location = locationNames.get(readU32(memory, pointer + offsetOf("GhosttyClipboardWrite", "location")));
  if (!location) return null;
  const array = readU32(memory, pointer + offsetOf("GhosttyClipboardWrite", "contents"));
  const count = readU32(memory, pointer + offsetOf("GhosttyClipboardWrite", "contents_len"));
  const decoder = new TextDecoder();
  const contents: ClipboardContent[] = [];
  for (let i = 0; i < count; i++) {
    const entry = array + i * sizeOf("GhosttyClipboardContent");
    contents.push({
      mime: decoder.decode(readBytes(memory, entry + offsetOf("GhosttyClipboardContent", "mime"))),
      data: readBytes(memory, entry + offsetOf("GhosttyClipboardContent", "data")),
    });
  }
  const program = decoder.decode(readBytes(memory, pointer + offsetOf("GhosttyClipboardWrite", "name")));
  return { location, contents, program };
}

/** Answer the request at `pointer` through its own `reply`, with a sized `GhosttyClipboardWriteReply`. */
export function replyClipboardWrite(exports: GhosttyExports, pointer: number, result: ClipboardWriteResult): void {
  const reply = exports.__indirect_function_table.get(readU32(exports.memory, pointer + offsetOf("GhosttyClipboardWrite", "reply"))) as
    | ((write: number, reply: number) => void)
    | null;
  if (!reply) return;
  const size = sizeOf("GhosttyClipboardWriteReply");
  withMemory(exports, size, (replyPointer) => {
    writeU32(exports.memory, replyPointer + offsetOf("GhosttyClipboardWriteReply", "size"), size);
    writeU32(exports.memory, replyPointer + offsetOf("GhosttyClipboardWriteReply", "result"), GhosttyClipboardWriteResult[result.toUpperCase() as keyof typeof GhosttyClipboardWriteResult]);
    // `remember` stays false (withMemory zeroes the reply): no session grants, so each write is decided again.
    reply(pointer, replyPointer);
  });
}
