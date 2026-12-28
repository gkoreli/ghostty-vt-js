import type { FrameRequest, OutputFrames } from "../renderer-interface.ts";

/**
 * An OffscreenCanvas can publish without a window animation callback. Continuously
 * requesting one for each stream can delay the foreground socket after a keydown.
 * Leave the parser on its usual task. Submit once its drain and callbacks finish.
 *
 * Document time is a coalescing hint. It can advance without a physical paint.
 * Repeated updates in the same slot, visual changes, holds and retries all get
 * the ordinary window clock. Never schedule a recurring microtask.
 */
export class OffscreenFrames implements OutputFrames {
  private last?: number;
  private pending?: FrameRequestCallback;
  private readonly document: Document;

  constructor(document: Document) {
    this.document = document;
  }

  request(reason: FrameRequest, submit: FrameRequestCallback): boolean {
    if (this.pending) return true;
    if (reason === "changed") return false;
    const tick = this.document.timeline?.currentTime;
    if (typeof tick !== "number" || tick === this.last) return false;
    // A queued write reserves the next window callback only when we will
    // need one. No work or notification is due until parsing has completed.
    if (reason === "parsed") {
      this.pending = submit;
      queueMicrotask(this.flush);
    }
    return true;
  }

  submitted(): void {
    const tick = this.document.timeline?.currentTime;
    this.last = typeof tick === "number" ? tick : undefined;
  }

  private readonly flush = (): void => {
    const submit = this.pending;
    this.pending = undefined;
    submit?.(performance.now());
  };

  dispose(): void {
    this.pending = undefined;
  }
}
