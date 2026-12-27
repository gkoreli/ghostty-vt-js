import type { PasteInput, TerminalInput } from "../domain/input.ts";
import { ptyString } from "../engine/encoding.ts";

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

/** Text for a UTF-8 PTY, or undefined when the action needs a byte writer. */
export function inputText(input: SessionInput, bytes: Uint8Array): string | undefined {
  if ((input.type === "mouse" || input.type === "wheel") && bytes[2] === 0x4d) {
    // A wheel batch repeats the same coordinates once per step. UTF-8 coordinates
    // above ASCII always expand the six-byte report (CSI M, button, x, y), even
    // if the two legacy coordinates happen to form valid UTF-8 together. A mode
    // flag alone can be stale after a program resets a different mouse format.
    const count = input.type === "mouse" ? 1 : Math.abs(input.rows ?? 0) + Math.abs(input.columns ?? 0);
    if (bytes.length === count * 6 && (bytes[3] >= 128 || bytes[4] >= 128 || bytes[5] >= 128)) return undefined;
  }
  return ptyString(bytes);
}
