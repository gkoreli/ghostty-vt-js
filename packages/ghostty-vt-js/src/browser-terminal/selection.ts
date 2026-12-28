/**
 * The browser terminal's selection (ADR-031): pointer gestures become the engine's selection, the renderers draw it,
 * and copy takes the formatter's text and HTML. Nothing here keeps a selection of its own: the engine holds it as
 * tracked state (`src/wasm/selection.ts`), and every read asks the engine.
 *
 * - A local primary press, drag and release go to Ghostty's selection gesture, as decided at press time
 *   (`pointer.ts`). A drag that reaches the grid's edge scrolls the displayed viewport a row every
 *   15 ms (`guides/selection.md`, "Dragging past the edge") and continues.
 * - The gesture measures positions in surface units where a cell is a whole number of units (see `surface`).
 * - A touch's long press selects the word under it, and the finger extends it by word (ADR-034 decision 4); the touch
 *   adapter (`touch.ts`) calls {@link TerminalSelection.longPress} and the two after it.
 * - A selection a press or drag made is copied when the button is released, or the finger lifted, as before, and the
 *   terminal hears then that a person finished it (`onSelectionEnd`), as Ghostty's app copies on select at the release.
 * - The browser's copy event (Ctrl+C, Cmd+C, the context menu) gets text/plain and text/html synchronously.
 */

import type { ClipboardContent } from '../domain/clipboard.ts';
import type { NativeTerminal } from '../engine/instance.ts';
import { sameRange, type ScreenCell, type ScreenRange } from '../domain/screen-range.ts';
import { selectionContents, rangeText } from '../wasm/formatter.ts';
import { SelectionGesture, selectAll, type SurfaceGeometry, type SurfacePoint } from '../wasm/selection.ts';
import { systemClipboard, writeToClipboard } from './clipboard.ts';
import type { PointerSelection } from './pointer.ts';
import type { SelectionSource } from './renderer-interface.ts';

/** The grid as it is drawn: its origin in the canvas and one cell in CSS px, its size, and the screen row at its top. */
export interface GridLayout {
  readonly originX: number;
  readonly originY: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly columns: number;
  readonly rows: number;
  readonly topRow: number;
}

/** What the selection needs of the terminal it belongs to. */
export interface SelectionHost {
  /** The engine terminal, or null before it exists. */
  terminal(): NativeTerminal | null;
  setSelection(range: ScreenRange | null): void;
  layout(): GridLayout;
  /**
   * Where a point on screen (a pointer event's clientX/clientY) is on the surface, in the CSS pixels the layout is in,
   * whatever transform the page draws the terminal under (`TerminalGeometry.surfacePoint`).
   */
  surfacePoint(clientX: number, clientY: number): { x: number; y: number };
  /** Scroll the displayed viewport by rows, negative into history, at once. */
  scrollRows(rows: number): void;
}

/** What the selection tells the terminal it belongs to. */
export interface SelectionEvents {
  /** The engine's selection changed: at every step of a drag, and for a selection the page makes. */
  change(): void;
  /** A press, drag or long press ended and left a selection: when it is copied. */
  end(): void;
  /** The browser no longer needs the input under the pointer. */
  menuClosed(): void;
}

/** Surface units per CSS px: positions keep 1/64 px, and a cell is the nearest whole number of units. */
const SURFACE_SCALE = 64;
/** Ghostty's `click-repeat-interval` default. */
const REPEAT_INTERVAL_NS = 500_000_000n;
/** How often a drag past the edge scrolls a row (`guides/selection.md`). */
const AUTOSCROLL_MS = 15;

/**
 * Where a canvas position is for the gesture: the screen cell under it (clamped to the grid, as Ghostty maps a pointer
 * past the edge), and the position in surface units. The engine takes the position inside a cell as
 * `x % cellWidth` with an integer cell width, and our cells are fractional CSS px, so each cell is mapped onto a
 * whole number of units: column × units + the fraction across it. Vertical units are plain px × 64.
 */
export function surface(layout: GridLayout, cssX: number, cssY: number): { cell: ScreenCell; at: SurfacePoint; geometry: SurfaceGeometry } {
  const units = Math.max(1, Math.round(layout.cellWidth * SURFACE_SCALE));
  const x = (cssX - layout.originX) / layout.cellWidth;
  const y = (cssY - layout.originY) / layout.cellHeight;
  const column = Math.min(Math.max(Math.floor(x), 0), layout.columns - 1);
  const row = Math.min(Math.max(Math.floor(y), 0), layout.rows - 1);
  const across = Math.min(Math.max(x - column, 0), 1);
  return {
    cell: { x: column, y: layout.topRow + row },
    at: { x: column * units + Math.min(units - 1, Math.round(across * units)), y: (cssY - layout.originY) * SURFACE_SCALE },
    geometry: { columns: layout.columns, cellWidth: units, height: Math.round(layout.rows * layout.cellHeight * SURFACE_SCALE) },
  };
}

export class TerminalSelection implements SelectionSource, PointerSelection {
  private readonly host: SelectionHost;
  /** The terminal root receives the local context menu even when the canvas is replaced. */
  private readonly surface: HTMLElement;
  private readonly textarea: HTMLTextAreaElement;
  private readonly container: HTMLElement;
  private readonly events: SelectionEvents;
  private gesture?: { readonly terminal: NativeTerminal; readonly gesture: SelectionGesture };
  /** The press being dragged: its pointer (or a touch's long press), where it last was, and whether it made a selection. */
  private press?: { readonly pointer: 'mouse' | 'long-press'; x: number; y: number; altKey: boolean; made: boolean };
  private autoscrollTimer?: ReturnType<typeof setInterval>;
  private closeMenu?: () => void;
  private readonly listeners: Array<() => void> = [];

  constructor(host: SelectionHost, elements: { surface: HTMLElement; textarea: HTMLTextAreaElement; container: HTMLElement }, events: SelectionEvents) {
    this.host = host;
    this.surface = elements.surface;
    this.textarea = elements.textarea;
    this.container = elements.container;
    this.events = events;
    this.listen(this.surface, 'contextmenu', (event) => this.contextMenu(event as MouseEvent));
    this.listen(this.container, 'copy', (event) => this.copyEvent(event as ClipboardEvent));
    // A press anywhere else on the page clears the selection, as before.
    this.listen(this.container.ownerDocument, 'pointerdown', (event) => {
      if (!this.container.contains(event.target as Node)) this.select(null);
    });
  }

  /** The engine's selection, or null. */
  current(): ScreenRange | null {
    return this.host.terminal()?.getSelectionRange() ?? null;
  }

  /** Make `range` the selection, or clear it with null. */
  select(range: ScreenRange | null): void {
    const terminal = this.host.terminal();
    if (terminal === null || sameRange(terminal.getSelectionRange(), range)) return;
    this.host.setSelection(range);
    this.events.change();
  }

  /** Select everything, scrollback included (`ghostty_terminal_select_all`). */
  selectAll(): void {
    const terminal = this.host.terminal();
    if (terminal !== null) this.select(selectAll(terminal._ghostty.exports, terminal.handle));
  }

  /** The selection's text as Ghostty copies it, or "" without one. */
  text(): string {
    const terminal = this.host.terminal();
    const range = terminal?.getSelectionRange();
    return terminal === null || !range ? '' : rangeText(terminal._ghostty.exports, terminal.handle, range);
  }

  /** Copy the selection to the system clipboard as text and HTML. False when there is nothing to copy. */
  copy(): boolean {
    const contents = this.contents();
    const clipboard = systemClipboard();
    if (!contents || !clipboard) return contents !== null;
    void writeToClipboard(clipboard, contents);
    return true;
  }

  /**
   * A touch's long press at a point on screen (a pointer's clientX and clientY): the engine's gesture selects the word
   * under it and extends by word from there (`GHOSTTY_SELECTION_GESTURE_BEHAVIOR_WORD`). It selects whether or not the
   * program tracks the mouse, as Termux does: a finger has no Shift to ask for it.
   */
  longPress(clientX: number, clientY: number, timeMs: number): void {
    const terminal = this.host.terminal();
    if (terminal === null) return;
    this.stopAutoscroll();
    const { x, y } = this.host.surfacePoint(clientX, clientY);
    const { cell, at, geometry } = surface(this.host.layout(), x, y);
    const timeNs = BigInt(Math.round(timeMs * 1e6));
    const range = this.gestureFor(terminal).press(terminal.handle, cell, at, timeNs, { intervalNs: REPEAT_INTERVAL_NS, distance: geometry.cellWidth }, 'word');
    this.press = { pointer: 'long-press', x, y, altKey: false, made: range !== null };
    this.select(range);
  }

  /** The finger after a long press moved to a point on screen: extend the selection there, by word. */
  longPressMove(clientX: number, clientY: number): void {
    if (this.press?.pointer !== 'long-press') return;
    Object.assign(this.press, this.host.surfacePoint(clientX, clientY));
    this.drag();
  }

  /** The finger after a long press lifted at a point on screen: end the gesture and copy what it selected. */
  longPressEnd(clientX: number, clientY: number): void {
    if (this.press?.pointer !== 'long-press') return;
    this.release(this.host.surfacePoint(clientX, clientY));
  }

  /**
   * Let go of the engine terminal before it is freed: the gesture holds tracked state in it. The next gesture is made
   * for the terminal that replaces it.
   */
  detachTerminal(): void {
    this.stopAutoscroll();
    this.press = undefined;
    this.gesture?.gesture.free(this.gesture.terminal.handle);
    this.gesture = undefined;
  }

  dispose(): void {
    this.closeMenu?.();
    this.detachTerminal();
    for (const remove of this.listeners.splice(0)) remove();
  }

  private contents(): ClipboardContent[] | null {
    const terminal = this.host.terminal();
    const range = terminal?.getSelectionRange();
    if (terminal === null || !range) return null;
    return selectionContents(terminal._ghostty.exports, terminal.handle, range);
  }

  private gestureFor(terminal: NativeTerminal): SelectionGesture {
    if (this.gesture?.terminal !== terminal) {
      this.detachTerminal();
      this.gesture = { terminal, gesture: new SelectionGesture(terminal._ghostty.exports) };
    }
    return this.gesture.gesture;
  }

  /** A native gesture belongs to exactly one engine terminal, even if a handle is reused. */
  private activeGesture() {
    const active = this.gesture;
    return active && active.terminal === this.host.terminal() ? active : undefined;
  }

  /** Where the pointer is on the surface, in its own CSS pixels, whatever transform the page draws it under. */
  private position(event: MouseEvent): { x: number; y: number } {
    return this.host.surfacePoint(event.clientX, event.clientY);
  }

  mouseDown(event: MouseEvent, toProgram: boolean): void {
    const terminal = this.host.terminal();
    if (terminal === null) return;
    const { x, y } = this.position(event);
    const gesture = this.gestureFor(terminal);
    if (toProgram) {
      // The program handles the press; Ghostty clears the selection and forgets the click sequence.
      gesture.reset(terminal.handle);
      this.select(null);
      return;
    }
    const { cell, at, geometry } = surface(this.host.layout(), x, y);
    const timeNs = BigInt(Math.round(event.timeStamp * 1e6));
    const range = gesture.press(terminal.handle, cell, at, timeNs, { intervalNs: REPEAT_INTERVAL_NS, distance: geometry.cellWidth });
    this.press = { pointer: 'mouse', x, y, altKey: event.altKey, made: range !== null };
    this.select(range);
  }

  mouseMove(event: MouseEvent): void {
    if (this.press?.pointer !== 'mouse') return;
    const { x, y } = this.position(event);
    Object.assign(this.press, { x, y, altKey: event.altKey });
    this.drag();
  }

  mouseUp(event: MouseEvent): void {
    if (this.press?.pointer !== 'mouse') return;
    this.release(this.position(event));
  }

  cancelMouse(): void {
    if (this.press?.pointer !== 'mouse') return;
    this.stopAutoscroll();
    this.press = undefined;
    if (this.gesture) this.gesture.gesture.reset(this.gesture.terminal.handle);
  }

  /**
   * End the press at a surface position: the gesture records the release, and what the press selected is copied and
   * reported finished.
   */
  private release({ x, y }: { x: number; y: number }): void {
    const press = this.press;
    if (!press) return;
    this.press = undefined;
    this.stopAutoscroll();
    const active = this.activeGesture();
    if (!active) return;
    active.gesture.release(active.terminal.handle, surface(this.host.layout(), x, y).cell);
    if (press.made) this.copy();
    if (press.made && this.current() !== null) this.events.end();
  }

  /** Continue the drag from where the pointer is now; start or stop scrolling as the gesture asks. */
  private drag(): void {
    const press = this.press;
    const active = this.activeGesture();
    if (!press || !active) return;
    const { gesture, terminal } = active;
    const { cell, at, geometry } = surface(this.host.layout(), press.x, press.y);
    const range = gesture.drag(terminal.handle, cell, at, geometry, press.altKey);
    if (range) press.made = true;
    this.select(range);
    // A synchronous selection listener can cancel the press, resize, replace
    // or close this terminal. Continue only for the original live gesture.
    if (this.press !== press || this.activeGesture() !== active) return;
    if (gesture.autoscroll(terminal.handle) === 'none') this.stopAutoscroll();
    else this.autoscrollTimer ??= setInterval(() => this.autoscrollTick(), AUTOSCROLL_MS);
  }

  /**
   * Scroll the displayed viewport one row the way the drag asks, then continue it from the same pointer position.
   * This is what the engine's autoscroll tick does, against the viewport that is on screen (ADR-031 decision 7).
   */
  private autoscrollTick(): void {
    const active = this.activeGesture();
    if (!active) return this.stopAutoscroll();
    const direction = active.gesture.autoscroll(active.terminal.handle);
    if (direction === 'none') return this.stopAutoscroll();
    this.host.scrollRows(direction === 'up' ? -1 : 1);
    this.drag();
  }

  private stopAutoscroll(): void {
    clearInterval(this.autoscrollTimer);
    this.autoscrollTimer = undefined;
  }

  /** Fill the browser's copy with the selection, if there is one; otherwise the browser copies what it would. */
  private copyEvent(event: ClipboardEvent): void {
    const contents = this.contents();
    if (!contents || !event.clipboardData) return;
    const decoder = new TextDecoder();
    for (const content of contents) event.clipboardData.setData(content.mime, decoder.decode(content.data));
    event.preventDefault();
  }

  get menuOpen(): boolean {
    return this.closeMenu !== undefined;
  }

  /**
   * Put the hidden textarea under the pointer, holding the selection's text, so the browser's own context menu offers
   * Copy and Paste for it. Its copy event comes back through {@link copyEvent}. Restored once the menu closes.
   */
  private contextMenu(event: MouseEvent): void {
    if (event.defaultPrevented) return;
    this.closeMenu?.();
    const textarea = this.textarea;
    const text = this.text();
    const { position, left, top, zIndex, pointerEvents } = textarea.style;
    const listeners = new AbortController();
    const restore = this.closeMenu = () => {
      listeners.abort();
      this.closeMenu = undefined;
      Object.assign(textarea.style, { position, left, top, zIndex, pointerEvents });
      textarea.value = '';
      this.events.menuClosed();
    };
    // Capture on the document has already passed for this event. A second menu can safely replace
    // this one without a timer racing the next focus change or outliving the terminal.
    const options = { capture: true, signal: listeners.signal };
    const page = textarea.ownerDocument;
    for (const name of ['click', 'contextmenu', 'keydown']) page.addEventListener(name, restore, options);
    // Native menu actions need not deliver a click or a keydown. The copy handler reads
    // the terminal selection, and paste reads the event's clipboardData. Close before
    // those handlers and before an interrupted preedit can reposition the fixed input.
    textarea.addEventListener('blur', restore, options);
    for (const name of ['copy', 'paste', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend']) {
      this.container.addEventListener(name, restore, options);
    }
    Object.assign(textarea.style, { position: 'fixed', left: `${event.clientX}px`, top: `${event.clientY}px`, zIndex: '1000', pointerEvents: 'auto' });
    textarea.value = text;
    if (text) textarea.setSelectionRange(0, text.length);
    textarea.focus({ preventScroll: true });
  }

  private listen(target: EventTarget, type: string, listener: (event: Event) => void): void {
    target.addEventListener(type, listener);
    this.listeners.push(() => target.removeEventListener(type, listener));
  }
}
