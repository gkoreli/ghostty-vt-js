/**
 * ViewportScroller — scrollback viewport position + smooth-scroll animation.
 *
 * Extracted from `terminal.ts` (which had grown monolithic) as the owner of
 * one cohesive piece of state: **where the viewport is** in the scrollback
 * buffer, and how it animates between positions.
 *
 * ## Coordinate model
 *
 * `y` counts lines *up* from the live screen: `0` = at bottom (following
 * output), `scrollbackLength` = at the very top of history. It can be
 * fractional mid-animation — consumers that index buffers must
 * `Math.floor()` it (the renderer and hit-testing already do).
 *
 * ## Smooth scrolling
 *
 * Asymptotic ease-out (move a fixed fraction of the remaining distance per
 * frame), matching the feel of native terminal scrolling. Re-targeting while
 * an animation is in flight does NOT restart it — the running animation
 * simply steers toward the new target, which is what makes continuous wheel
 * input feel smooth instead of choppy.
 *
 * ## Write anchoring
 *
 * A write can add a row and prune an entire page. The caller tracks the
 * first visible cell and gives `reanchor()` its new distance from live.
 * Shift an in-flight animation by the same displacement so it does not
 * undo the correction. See coder/ghostty-web#150.
 */

/** Dependencies injected by {@link Terminal} — kept as closures so the scroller owns no Terminal reference. */
export interface ViewportScrollerDeps {
  /** Current scrollback length in lines (also the max scroll position). */
  getScrollbackLength: () => number;
  /** Visible rows (for page-sized scrolling). */
  getRows: () => number;
  /** Smooth-scroll duration in ms; 0 = jump instantly. */
  getSmoothScrollDuration: () => number;
  /** Fired on every position change with the floored (integer) position. */
  onScroll: (y: number) => void;
  /** Ask the host to show its scrollbar affordance (auto-hide is the host's concern). */
  showScrollbar: () => void;
}

export class ViewportScroller {
  /** Viewport position in lines above the live screen. Fractional during animation. */
  private _y = 0;
  private targetY = 0;
  private animating = false;
  private animationFrame?: number;

  private readonly deps: ViewportScrollerDeps;

  constructor(deps: ViewportScrollerDeps) {
    this.deps = deps;
  }

  /** Current position (fractional mid-animation — floor before indexing buffers). */
  get y(): number {
    return this._y;
  }

  /**
   * The position scrolling is heading toward: the animation target while one
   * is in flight, else the current position. Wheel input accumulates against
   * this (not `y`) so successive wheel ticks compound instead of fighting
   * the animation.
   */
  get currentTarget(): number {
    return this.animating ? this.targetY : this._y;
  }

  /** Scroll by lines (positive = down toward live output, negative = up into history). */
  scrollLines(amount: number): void {
    const maxScroll = this.deps.getScrollbackLength();
    const newY = Math.max(0, Math.min(maxScroll, this._y - amount));
    this.jumpTo(newY, maxScroll > 0);
  }

  /** Scroll by pages (one page = visible rows). */
  scrollPages(amount: number): void {
    this.scrollLines(amount * this.deps.getRows());
  }

  scrollToTop(): void {
    const maxScroll = this.deps.getScrollbackLength();
    this.jumpTo(maxScroll, maxScroll > 0);
  }

  scrollToBottom(): void {
    this.jumpTo(0, this.deps.getScrollbackLength() > 0);
  }

  /** Jump to an absolute line (0 = bottom, scrollbackLength = top), clamped. */
  scrollToLine(line: number): void {
    const maxScroll = this.deps.getScrollbackLength();
    this.jumpTo(Math.max(0, Math.min(maxScroll, line)), maxScroll > 0);
  }

  /**
   * Animate toward `targetY` (clamped). Respects the host's smooth-scroll
   * duration; 0 jumps. Retargeting mid-flight steers the running animation.
   */
  smoothScrollTo(targetY: number): void {
    const maxScroll = this.deps.getScrollbackLength();
    this.targetY = Math.max(0, Math.min(maxScroll, targetY));
    if (this.moveRatio === 1) {
      this.jumpTo(this.targetY, maxScroll > 0, /* force */ true);
      return;
    }
    if (this.animating) return; // steer, don't restart
    this.animating = true;
    this.animate();
  }

  /** Restore a tracked row after output or reflow, shifting any in-flight animation by the actual displacement. */
  reanchor(distance: number): void {
    if (this._y === 0) return;
    const max = this.deps.getScrollbackLength();
    const next = Math.max(0, Math.min(max, distance));
    const delta = next - this._y;
    if (this.animating) {
      if (next === 0) this.cancelAnimation();
      else this.targetY = Math.max(0, Math.min(max, this.targetY + delta));
    }
    if (delta === 0) return;
    this._y = next;
    this.deps.onScroll(Math.floor(next));
  }

  /** True when the viewport is scrolled up into history. */
  get scrolledUp(): boolean {
    return this._y !== 0;
  }

  /** Stop at the current position, including when called by a scroll listener. */
  cancelAnimation(): void {
    this.animating = false;
    if (this.animationFrame !== undefined) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = undefined;
    }
  }

  private jumpTo(newY: number, showScrollbar: boolean, force = false): void {
    this.cancelAnimation();
    if (newY === this._y && !force) return;
    this._y = newY;
    this.deps.onScroll(Math.floor(this._y));
    if (showScrollbar) this.deps.showScrollbar();
  }

  /** Below two nominal frames the easing can stall or reverse. Finish those scrolls in one step. */
  private get moveRatio(): number {
    const frames = (this.deps.getSmoothScrollDuration() / 1000) * 60;
    return Number.isFinite(frames) && frames >= 2 ? 1 - (1 / frames) ** 2 : 1;
  }

  private readonly animate = (): void => {
    if (!this.animating) return;
    this.animationFrame = undefined;
    const distance = this.targetY - this._y;
    const ratio = this.moveRatio;
    if (ratio === 1 || Math.abs(distance) < 0.01) {
      this.jumpTo(this.targetY, this.deps.getScrollbackLength() > 0, /* force */ true);
      return;
    }

    this._y += distance * ratio;
    this.deps.onScroll(Math.floor(this._y));

    // A listener can jump, cancel or start a different animation while handling this step.
    if (this.animating && this.animationFrame === undefined) {
      if (this.deps.getScrollbackLength() > 0) this.deps.showScrollbar();
      this.animationFrame = requestAnimationFrame(this.animate);
    }
  };
}
