import { ptyString } from "../engine/encoding.ts";
import type { PtyHandle } from "./index.ts";

/** The mirror's answers to the program, on their way to the pty. */
export class QueryReplies {
  /** False while a client answers the program itself. */
  enabled = true;
  private readonly waiting: Uint8Array[] = [];
  private flushing = false;

  /** A synchronous viewer or PTY callback can end the process mid-delivery. */
  close(): void {
    this.enabled = false;
    this.waiting.length = 0;
  }

  add(bytes: Uint8Array): void {
    if (this.enabled) this.waiting.push(bytes);
  }

  /**
   * Only after the frame that carries the question has gone to every client. A synchronous pty can now emit output
   * without overtaking that frame. New replies append behind those already waiting.
   */
  flush(pty: PtyHandle): void {
    if (this.flushing || this.waiting.length === 0) return;
    this.flushing = true;
    try {
      for (const bytes of this.waiting) pty.write(ptyString(bytes));
    } finally {
      this.waiting.length = 0;
      this.flushing = false;
    }
  }
}
