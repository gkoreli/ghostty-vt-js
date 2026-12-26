import { MouseAction, MouseButton } from '../engine/vt/mouse.ts';

/** Mouse state read at the event, shared by selection and the input handler. */
export interface MouseTracking {
  hasMouseTracking(): boolean;
  /** XTSHIFTESCAPE, or null before the program sets it. */
  mouseShiftCapture?(): boolean | null;
}

/**
 * Ghostty's mouseButtonCallback and mouseShiftCapture (src/Surface.zig). Shift selects text by default.
 * While tracking, the program can request shifted events too. A press goes to exactly one handler.
 */
export function mouseGoesToProgram(event: { readonly shiftKey: boolean }, mouse: MouseTracking | undefined): boolean {
  return !!mouse?.hasMouseTracking() && (!event.shiftKey || mouse.mouseShiftCapture?.() === true);
}

/** Local left-button actions. A cancellation ends the drag without committing a copy. */
export interface PointerSelection {
  mouseDown(event: MouseEvent, toProgram: boolean): void;
  mouseMove(event: MouseEvent): void;
  mouseUp(event: MouseEvent): void;
  cancelMouse(): void;
}

// MouseEvent.buttons is NOT 1 << MouseEvent.button for the middle and right buttons.
const buttons = [
  { bit: 1, button: MouseButton.LEFT },
  { bit: 4, button: MouseButton.MIDDLE },
  { bit: 2, button: MouseButton.RIGHT },
  { bit: 8, button: MouseButton.EIGHT },
  { bit: 16, button: MouseButton.NINE },
];

interface PointerHost {
  tracking?: MouseTracking;
  readOnly?(): boolean;
  readonly selection?: PointerSelection;
  report(event: MouseEvent, action: MouseAction, button: MouseButton | null): boolean;
}

/**
 * Decide ownership once per button. Mouse events give each button its own down and up, even in
 * a chord. Touch handles pointerdown separately and suppresses compatibility mouse events.
 * Only the terminal that received a press follows its drag outside the host.
 */
export class MouseGestures {
  private readonly element: HTMLElement;
  private readonly host: PointerHost;
  private readonly listeners = new AbortController();
  private drag?: AbortController;
  private program = 0;
  private selecting = false;
  private programMenu = false;

  constructor(element: HTMLElement, host: PointerHost) {
    this.element = element;
    this.host = host;
    const { signal } = this.listeners;
    element.addEventListener('mousedown', this.down, { signal });
    element.addEventListener('mousemove', this.hover, { signal });
    // The menu can arrive before or after mouseup. A keyboard request always belongs to the browser.
    element.addEventListener('keydown', e => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) this.programMenu = false;
    }, { capture: true, signal });
    element.addEventListener('contextmenu', event => {
      if (!this.programMenu) return;
      this.programMenu = false;
      if ((event as PointerEvent).pointerType === 'touch') return;
      event.preventDefault();
    }, { capture: true, signal });
  }

  get pressed(): boolean { return this.program !== 0; }

  /** Tracking can end while the pointer stays still. A later program cannot inherit that drag. */
  afterWrite(): void {
    if (this.program && !this.host.tracking?.hasMouseTracking()) {
      this.program = 0;
      this.endIfIdle();
    }
  }

  private readonly down = (event: MouseEvent): void => {
    const entry = buttons[event.button];
    if (!entry) return;
    const { bit, button } = entry;
    // A second down for the same button means its earlier release never reached this document.
    this.program &= ~bit;
    if (event.button === 0 && this.selecting) this.cancelSelection();
    const app = !this.host.readOnly?.() && mouseGoesToProgram(event, this.host.tracking);
    this.programMenu = app && (event.button === 2 || (event.button === 0 && event.ctrlKey));
    if (!app && event.button !== 0) return this.endIfIdle();
    if (app) this.program |= bit;
    if (event.button === 0) this.selecting = !app;
    this.follow();
    if (event.button === 0) this.host.selection?.mouseDown(event, app);
    // The encoder can reject a press, e.g. a legacy coordinate beyond column 223.
    if (app && (this.program & bit) && !this.host.report(event, MouseAction.PRESS, button)) {
      this.program &= ~bit;
      this.endIfIdle();
    }
  };

  private follow(): void {
    if (this.drag) return;
    this.drag = new AbortController();
    const options = { capture: true, signal: this.drag.signal };
    const doc = this.element.ownerDocument;
    const target = doc ?? this.element;
    target.addEventListener('mousemove', this.move, options);
    target.addEventListener('mouseup', this.up, options);
    this.element.addEventListener('pointercancel', this.cancelPointer, options);
    this.element.addEventListener('lostpointercapture', this.cancelPointer, options);
    doc?.defaultView?.addEventListener('blur', this.reset, options);
  }

  private readonly hover = (event: MouseEvent): void => {
    // A button pressed in a different pane is never a hover or a drag in this one.
    if (this.drag || event.buttons || this.host.readOnly?.()) return;
    if (mouseGoesToProgram(event, this.host.tracking)) this.host.report(event, MouseAction.MOTION, null);
  };

  private readonly move = (event: MouseEvent): void => {
    // Recover when a release happened outside the document. Never invent its location.
    this.program &= event.buttons;
    if (this.selecting && !(event.buttons & 1)) this.cancelSelection();
    this.endIfIdle();
    if (this.selecting) this.host.selection?.mouseMove(event);
    // Preserve the existing left, middle, right priority for chords.
    for (const { bit, button } of buttons) {
      if (this.program & bit) {
        this.host.report(event, MouseAction.MOTION, button);
        break;
      }
    }
  };

  private readonly up = (event: MouseEvent): void => {
    const entry = buttons[event.button];
    if (this.selecting && event.button === 0) {
      this.selecting = false;
      this.endIfIdle();
      this.host.selection?.mouseUp(event);
    } else if (entry && (this.program & entry.bit)) {
      this.program &= ~entry.bit;
      this.endIfIdle();
      this.host.report(event, MouseAction.RELEASE, entry.button);
    }
  };

  private endIfIdle(): void {
    if (this.program || this.selecting) return;
    this.drag?.abort();
    this.drag = undefined;
  }

  private cancelSelection(): void {
    this.selecting = false;
    this.host.selection?.cancelMouse();
  }

  private readonly cancelPointer = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch') this.reset();
  };

  readonly reset = (): void => {
    this.programMenu = false;
    this.program = 0;
    if (this.selecting) this.cancelSelection();
    this.endIfIdle();
  };

  dispose(): void {
    this.reset();
    this.listeners.abort();
  }
}
