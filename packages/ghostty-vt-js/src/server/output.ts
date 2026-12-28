import { bytesToWire, type TerminalServerFrame } from "../protocol/index.ts";

type OutputFrame = Extract<TerminalServerFrame, { kind: "output" }>;
const empty = new Uint8Array(0);

/**
 * The previous three bytes are enough to resume any unfinished UTF-8 code
 * point. Discard the text they produce, keeping only the decoder's state.
 * Ignore the BOM convention so a program's U+FEFF survives at every boundary.
 */
function decoderAfter(tail: Uint8Array): TextDecoder {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  if (tail.length) decoder.decode(tail, { stream: true });
  return decoder;
}

/** Keep a bounded copy even when the last output filled a large PTY buffer. */
function nextTail(before: Uint8Array, bytes: Uint8Array): Uint8Array {
  if (!bytes.length) return before;
  if (bytes[bytes.length - 1]! < 0x80) return empty;
  if (bytes.length >= 3 || !before.length) return new Uint8Array(bytes.subarray(-3));
  const tail = new Uint8Array(Math.min(3, before.length + bytes.length));
  tail.set(before.subarray(bytes.length - tail.length));
  tail.set(bytes, tail.length - bytes.length);
  return tail;
}

/**
 * A packet may wait behind a synchronous callback that has already advanced
 * the stream. Keep its own boundary and encode each requested form only once.
 */
export class ProcessOutput {
  private readonly data: string | Uint8Array;
  private readonly before: Uint8Array;
  private exact?: OutputFrame;
  private text?: OutputFrame;

  constructor(data: string | Uint8Array, before: Uint8Array) {
    this.data = data;
    this.before = before;
  }

  frame(bytes: boolean): OutputFrame {
    const { data } = this;
    if (bytes) {
      return (this.exact ??= Object.freeze(
        typeof data === "string"
          ? { kind: "output", data }
          : { kind: "output", data: bytesToWire(data), encoding: "base64" },
      ));
    }
    if (this.text) return this.text;
    const decoder = decoderAfter(this.before);
    // The first byte of a nonempty string starts a new character. Finish any
    // incomplete byte sequence before passing through the existing text.
    const text = typeof data === "string" ? decoder.decode() + data : decoder.decode(data, { stream: true });
    return (this.text = Object.freeze({ kind: "output", data: text }));
  }
}

/** Text compatibility follows the PTY stream even when nobody is watching. */
export class OutputStream {
  private tail: Uint8Array = empty;

  /** A legacy snapshot with this prefix would see it twice when a whole character follows. */
  get partial(): boolean {
    return this.tail.length > 0 && decoderAfter(this.tail).decode().length > 0;
  }

  append(data: string | Uint8Array): OutputFrame | ProcessOutput {
    const before = this.tail;
    if (typeof data === "string") {
      if (!data || !before.length) return { kind: "output", data };
      this.tail = empty;
    } else {
      this.tail = nextTail(before, data);
    }
    return new ProcessOutput(data, before);
  }
}
