/**
 * Paste, as the terminal's state decides it: `ghostty_terminal_paste()` (`paste.h`, `guides/input.md`, "Paste").
 *
 * The terminal writes the text through the WRITE_PTY effect, so one must be installed. Unsafe control bytes become
 * spaces; under mode 2004 the text is bracketed, without it newlines become carriage returns. Text that could inject
 * commands is refused and nothing is written: a newline or carriage return when the paste is not bracketed, the
 * bracket terminator `ESC[201~` when it is. The caller asks the person and pastes again with `allowUnsafe`.
 *
 * Kitty paste events (mode 5522) need a clipboard read callback, which nothing installs yet, so a paste is always
 * written as text.
 */

import {
  GhosttyMimeReaderLayout,
  GhosttyPasteLayout,
  GhosttyStringLayout,
  GhosttyWriterLayout,
  GhosttyClipboardLocation,
  GhosttyPasteSource,
  GhosttyResult,
  type GhosttyExports,
} from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { fnTableFor } from "./fn-table.ts";
import { readU32, readU8, writeU32, writeU8 } from "./memory.ts";
import { check } from "./result.ts";

/** What a paste did: wrote the text, found nothing to write, or refused text that could inject commands. */
export type PasteOutcome = "pasted" | "empty" | "refused";

export interface PasteRequest {
  readonly text: string;
  /** `clipboard` for a paste the person made (a key, a menu); `text` for text inserted otherwise (drag and drop). */
  readonly source: "clipboard" | "text";
  /** Write text that could inject commands. Only after the person confirmed it. */
  readonly allowUnsafe: boolean;
}

const MIME = new TextEncoder().encode("text/plain");

/**
 * The reader of an instance: one table slot, made on first use, streaming whatever text the current paste holds into
 * the writer the engine hands it (`GhosttyMimeReaderFn`, `io.h`). The engine calls it at most once per paste.
 */
const readers = new WeakMap<WebAssembly.Table, { readonly index: number; text: Uint8Array }>();

function readerFor(exports: GhosttyExports): { readonly index: number; text: Uint8Array } {
  const table = exports.__indirect_function_table;
  let reader = readers.get(table);
  if (!reader) {
    const state = { index: 0, text: new Uint8Array() };
    state.index = fnTableFor(exports).installCallback("GhosttyMimeReaderFn", (_userdata, _mime, writerPointer) => {
      const memory = exports.memory;
      const writer = writerPointer as number;
      const write = table.get(readU32(memory, writer + GhosttyWriterLayout.offset.write)) as (userdata: number, data: number, length: number) => number;
      const userdata = readU32(memory, writer + GhosttyWriterLayout.offset.userdata);
      const text = state.text;
      return withMemory(exports, text.length, (data) => {
        new Uint8Array(exports.memory.buffer, data, text.length).set(text);
        return write(userdata, data, text.length) ? 1 : 0;
      });
    }).index;
    reader = state;
    readers.set(table, reader);
  }
  return reader;
}

/** Paste `request.text` into the terminal, as its modes say. */
export function pasteText(exports: GhosttyExports, terminal: number, request: PasteRequest): PasteOutcome {
  const text = new TextEncoder().encode(request.text);
  if (text.length === 0) return "empty";
  const reader = readerFor(exports);
  reader.text = text;
  const pasteSize = GhosttyPasteLayout.size;
  const stringSize = GhosttyStringLayout.size;
  try {
    return withMemory(exports, pasteSize + stringSize + MIME.length + 1, (paste) => {
      const memory = exports.memory;
      const mime = paste + pasteSize;
      const mimeBytes = mime + stringSize;
      const pasted = mimeBytes + MIME.length;
      new Uint8Array(memory.buffer, mimeBytes, MIME.length).set(MIME);
      writeU32(memory, mime + GhosttyStringLayout.offset.ptr, mimeBytes);
      writeU32(memory, mime + GhosttyStringLayout.offset.len, MIME.length);
      writeU32(memory, paste + GhosttyPasteLayout.offset.size, pasteSize);
      writeU32(memory, paste + GhosttyPasteLayout.offset.location, GhosttyClipboardLocation.STANDARD);
      writeU32(memory, paste + GhosttyPasteLayout.offset.source, request.source === "clipboard" ? GhosttyPasteSource.CLIPBOARD : GhosttyPasteSource.TEXT);
      writeU32(memory, paste + GhosttyPasteLayout.offset.mimes, mime);
      writeU32(memory, paste + GhosttyPasteLayout.offset.mimes_len, 1);
      writeU32(memory, paste + GhosttyPasteLayout.offset.reader + GhosttyMimeReaderLayout.offset.read, reader.index);
      writeU8(memory, paste + GhosttyPasteLayout.offset.allow_unsafe, request.allowUnsafe ? 1 : 0);
      const result = exports.ghostty_terminal_paste(terminal, paste, pasted);
      if (result === GhosttyResult.REJECTED) return "refused";
      check("ghostty_terminal_paste", result);
      return readU8(exports.memory, pasted) !== 0 ? "pasted" : "empty";
    });
  } finally {
    reader.text = new Uint8Array();
  }
}

/**
 * Whether text is safe to paste whatever the terminal's state (`ghostty_paste_is_safe`): false if it holds a newline,
 * a carriage return or the bracketed paste terminator. Conservative; {@link pasteText} applies the actual modes.
 */
export function pasteIsSafe(exports: GhosttyExports, text: string): boolean {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length === 0) return true;
  return withMemory(exports, bytes.length, (pointer) => {
    new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
    return exports.ghostty_paste_is_safe(pointer, bytes.length) !== 0;
  });
}
