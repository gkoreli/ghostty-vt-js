/**
 * Touch on the browser terminal (ADR-034): the only module that sees touch pointers. It turns them into the gesture
 * model's inputs (`../domain/touch.ts`), runs the ticks and fling frames the model asks for, and hands each intent to
 * its host. Mouse and pen pointers are not its business; they keep the selection's and the input handler's paths.
 *
 * - The root takes `touch-action: none`, so the browser neither scrolls the page nor zooms it under a finger, and
 *   no iOS callout, set through the CSSOM so a strict `style-src` holds. With the pinch left to the page
 *   ({@link PinchAction}), it takes `touch-action: pinch-zoom` instead.
 * - A touch's `pointerdown` is `preventDefault`ed, so the browser sends no compatibility mouse events: a tap is not
 *   also a mouse press. Its `click` still comes, so a tap on a link opens it as a click does. A browser may also send
 *   a `click` after a long press (Chromium's touch emulation does); {@link TerminalTouch.clickFromTap} tells the two
 *   apart by the gesture that ended, not by time.
 * - A `contextmenu` from a finger is cancelled: the long press is the selection's.
 */

import { flingStep, IDLE, nextTouch, startFling, type Fling, type TouchInput, type TouchIntent, type TouchSample, type TouchState } from '../domain/touch.ts';
import type { WheelRoute } from '../domain/wheel.ts';

/** What touch needs of the terminal it belongs to. Positions are a pointer's clientX and clientY. */
export interface TouchHost {
  /** Where a scroll goes now, by the wheel's rules (`wheelRoute`). */
  scrollRoute(): WheelRoute;
  /**
   * Scroll as a precise wheel would, by `pixels` on screen (positive shows newer output) at a point. False when it
   * could not move: the viewport at either end.
   */
  scroll(pixels: number, clientX: number, clientY: number): boolean;
  /** The farthest a fling may travel on a route, in pixels on screen. */
  flingLimit(route: WheelRoute): number;
  /** A tap at a point: a click for a program that tracks the mouse, and the keyboard. */
  tap(clientX: number, clientY: number): void;
  /** The selection a long press makes (`TerminalSelection`). */
  readonly selection: {
    longPress(clientX: number, clientY: number, timeMs: number): void;
    longPressMove(clientX: number, clientY: number): void;
    longPressEnd(clientX: number, clientY: number): void;
  };
  /** Two fingers spread or pinched by `steps` zoom steps. */
  zoom(steps: number): void;
}

/** The samples of a pointer event: its coalesced events where the browser keeps them, else the event itself. */
export function samplesOf(event: Pick<PointerEvent, 'clientX' | 'clientY' | 'timeStamp'> & { getCoalescedEvents?: () => ReadonlyArray<Pick<PointerEvent, 'clientX' | 'clientY' | 'timeStamp'>> }): TouchSample[] {
  const coalesced = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
  const events = coalesced.length > 0 ? coalesced : [event];
  return events.map((e) => ({ x: e.clientX, y: e.clientY, time: e.timeStamp }));
}

const sampleOf = (event: PointerEvent): TouchSample => ({ x: event.clientX, y: event.clientY, time: event.timeStamp });

/**
 * What a two-finger pinch on the terminal does: `'font-size'` changes the terminal's font size (`TouchHost.zoom`);
 * `'page'` leaves it to the page. The terminal then does nothing with a pinch, and its `touch-action` is
 * `pinch-zoom`: the browser may zoom the page under two fingers, one finger still scrolls the terminal, and a page
 * with a zoom of its own handles the fingers' pointer events, which reach it as before.
 */
export type PinchAction = 'font-size' | 'page';

export class TerminalTouch {
  private readonly surface: HTMLElement;
  private readonly host: TouchHost;
  private state: TouchState = IDLE;
  private tickTimer?: ReturnType<typeof setTimeout>;
  private fling?: { fling: Fling; route: WheelRoute; x: number; y: number; frame: number };
  /** The last touch gesture was a tap, and no click has claimed it yet. */
  private tapped = false;
  private readonly listeners: Array<() => void> = [];
  private pinch: PinchAction = 'font-size';

  constructor(surface: HTMLElement, host: TouchHost, pinch: PinchAction = 'font-size') {
    this.surface = surface;
    this.host = host;
    this.setPinch(pinch);
    surface.style.setProperty('-webkit-touch-callout', 'none');
    this.listen('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      event.preventDefault();
      this.stopFling();
      this.tapped = false;
      surface.setPointerCapture?.(event.pointerId);
      this.feed({ type: 'down', finger: event.pointerId, at: sampleOf(event) });
    });
    this.listen('pointermove', (event) => {
      if (event.pointerType !== 'touch' || this.state.phase === 'idle') return;
      this.feed({ type: 'move', finger: event.pointerId, samples: samplesOf(event) });
    });
    this.listen('pointerup', (event) => {
      if (event.pointerType !== 'touch') return;
      this.feed({ type: 'up', finger: event.pointerId, at: sampleOf(event) });
    });
    this.listen('pointercancel', (event) => {
      if (event.pointerType !== 'touch') return;
      this.feed({ type: 'cancel', finger: event.pointerId, time: event.timeStamp });
    });
    // Capture, so the selection's own context menu (a mouse's) never sees a finger's.
    this.listen('contextmenu', (event) => {
      const fromTouch = (event as Event as PointerEvent).pointerType === 'touch';
      if (!fromTouch && this.state.phase === 'idle') return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  /** Change what a pinch does ({@link PinchAction}); it holds from the next touch. */
  setPinch(pinch: PinchAction): void {
    this.pinch = pinch;
    this.surface.style.touchAction = pinch === 'page' ? 'pinch-zoom' : 'none';
  }

  /**
   * Whether a click may act as one (open a link): a mouse's or a pen's always, a finger's only after a tap. A finger's
   * click after a long press or a pan is the browser's, not the gesture's. A click that does not say its pointer type
   * is taken as a click.
   */
  clickFromTap(event: MouseEvent): boolean {
    if ((event as PointerEvent).pointerType !== 'touch') return true;
    const tapped = this.tapped;
    this.tapped = false;
    return tapped;
  }

  suspend(): void {
    clearTimeout(this.tickTimer);
    this.tickTimer = undefined;
    this.state = IDLE;
    this.tapped = false;
    this.stopFling();
  }

  dispose(): void {
    this.suspend();
    for (const remove of this.listeners.splice(0)) remove();
  }

  private feed(input: TouchInput): void {
    const step = nextTouch(this.state, input);
    this.state = step.state;
    clearTimeout(this.tickTimer);
    this.tickTimer = undefined;
    if (step.wake !== null) {
      const wake = step.wake;
      this.tickTimer = setTimeout(() => this.feed({ type: 'tick', time: Math.max(wake, performance.now()) }), Math.max(0, wake - performance.now()));
    }
    for (const intent of step.intents) this.carryOut(intent);
  }

  private carryOut(intent: TouchIntent): void {
    const { host } = this;
    switch (intent.kind) {
      case 'tap':
        this.tapped = true;
        return host.tap(intent.at.x, intent.at.y);
      case 'pan': {
        host.scroll(intent.pixels, intent.at.x, intent.at.y);
        return;
      }
      case 'fling': return this.startFling(intent.velocity, intent.at);
      case 'select-start': return host.selection.longPress(intent.at.x, intent.at.y, intent.at.time);
      case 'select-move': return host.selection.longPressMove(intent.at.x, intent.at.y);
      case 'select-end': return host.selection.longPressEnd(intent.at.x, intent.at.y);
      case 'zoom':
        if (this.pinch === 'font-size') host.zoom(intent.steps);
        return;
    }
  }

  /**
   * Keep scrolling after a lift, a frame at a time, on the route the fling began on (Termux, `TerminalView.java`
   * 197-230): it stops when the route changes, when the viewport cannot move, at the route's limit, or when a finger
   * touches the terminal.
   */
  private startFling(velocity: number, at: TouchSample): void {
    this.stopFling();
    const route = this.host.scrollRoute();
    const fling = startFling(velocity, at.time, this.host.flingLimit(route));
    const frame = requestAnimationFrame((time) => this.flingFrame(time));
    this.fling = { fling, route, x: at.x, y: at.y, frame };
  }

  private flingFrame(time: number): void {
    const current = this.fling;
    if (!current) return;
    if (this.host.scrollRoute() !== current.route) return this.stopFling();
    const { pixels, fling } = flingStep(current.fling, time);
    const moved = this.host.scroll(pixels, current.x, current.y);
    if (!fling || !moved) return this.stopFling();
    current.fling = fling;
    current.frame = requestAnimationFrame((next) => this.flingFrame(next));
  }

  private stopFling(): void {
    if (this.fling) cancelAnimationFrame(this.fling.frame);
    this.fling = undefined;
  }

  private listen(type: string, listener: (event: PointerEvent) => void, capture = false): void {
    const handler = listener as unknown as EventListener;
    this.surface.addEventListener(type, handler, { capture, passive: false });
    this.listeners.push(() => this.surface.removeEventListener(type, handler, { capture }));
  }
}
