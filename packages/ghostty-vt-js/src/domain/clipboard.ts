/**
 * A program's request to write the clipboard, as a value. "A write is a request, not a command"
 * (`guides/effects.md`, "Clipboard writes"): whoever hosts the terminal decides.
 */

/** `standard` is the system clipboard; `selection` and `primary` are the X11 selections a program can name. */
export type ClipboardLocation = "standard" | "selection" | "primary";

/** The answer to a write. OSC 5522 passes it on to the program; the other sequences have no answer. */
export type ClipboardWriteResult = "success" | "denied" | "unsupported" | "busy" | "invalid_data" | "io_error";

/** One representation of the value: OSC 52 and OSC 1337 send `text/plain`; OSC 5522 may send several. */
export interface ClipboardContent {
  readonly mime: string;
  /** Decoded bytes. */
  readonly data: Uint8Array;
}

/** A program's clipboard write. */
export interface ClipboardWrite {
  readonly location: ClipboardLocation;
  /** Every representation of one value, to be written together. Empty asks to clear the clipboard. */
  readonly contents: readonly ClipboardContent[];
  /** The writing program's name when the protocol carries one, else "". */
  readonly program: string;
}
