import type { OutputFrames } from "../renderer-interface.ts";

/**
 * A transferred WebGL surface can publish without a window animation
 * callback. Use document time only to coalesce attempts. It can advance
 * without a physical paint. The terminal owns any reservation it makes.
 */
export class OffscreenFrames implements OutputFrames {
  private last?: number;
  private readonly document: Document;

  constructor(document: Document) {
    this.document = document;
  }

  available(): boolean {
    const tick = this.document.timeline?.currentTime;
    return typeof tick === "number" && tick !== this.last;
  }

  submitted(): void {
    const tick = this.document.timeline?.currentTime;
    this.last = typeof tick === "number" ? tick : undefined;
  }
}
