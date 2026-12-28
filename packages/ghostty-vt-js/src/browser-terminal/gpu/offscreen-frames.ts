import type { OutputFrames } from "../renderer-interface.ts";

/**
 * A transferred WebGL surface can publish without a window animation
 * callback. Use document time only to coalesce attempts. It can advance
 * without a physical paint. The terminal owns any reservation it makes.
 */
export class OffscreenFrames implements OutputFrames {
  private last?: number;
  private revised = false;
  private readonly document: Document;

  constructor(document: Document) {
    this.document = document;
  }

  available(): boolean {
    const tick = this.document.timeline?.currentTime;
    // A second drain can replace the first image before the browser
    // presents it. More output at this time shares the window callback.
    return typeof tick === "number" && Number.isFinite(tick) && (tick !== this.last || !this.revised);
  }

  submitted(): void {
    const tick = this.document.timeline?.currentTime;
    this.revised = tick === this.last;
    this.last = typeof tick === "number" ? tick : undefined;
  }
}
