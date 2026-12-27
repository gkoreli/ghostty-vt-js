import type { PasteInput, TerminalInput } from "../domain/input.ts";

/** A local action for the running program, interpreted in the session's current modes. */
export type SessionInput = TerminalInput | PasteInput;

/** The outcome of one synchronous call to TerminalSessionHost.sendInput. */
export type HostedInputResult =
  /** The PTY adapter accepted all bytes. The program may still be waiting to read them. */
  | { readonly kind: "accepted" }
  /** The terminal generated no input for this event. */
  | { readonly kind: "ignored" }
  /** Paste protection stopped the write. */
  | { readonly kind: "refused" }
  /** The PTY needs writeBytes to carry these legacy mouse coordinates. */
  | { readonly kind: "unsupported" }
  /** A synchronous callback is in progress. Nothing was queued. */
  | { readonly kind: "busy" }
  /** The program exited or the host was disposed. */
  | { readonly kind: "closed" }
  /** The adapter threw. It may already have accepted some or all of the bytes. */
  | { readonly kind: "uncertain"; readonly cause: unknown };

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * At the final UTF-8 writer, even two independent coordinates can round-trip
 * through one character. Strict decoding preserves every byte, including a
 * leading BOM, or rejects the entire packet. Never join unrelated actions.
 */
export function inputText(bytes: Uint8Array): string | undefined {
  try {
    return utf8.decode(bytes);
  } catch {
    return undefined;
  }
}
