// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/input-handler.ts
// Substantially rewritten since; this file is ours and does not track that project.

/**
 * InputHandler: the browser's keyboard, text input, paste and mouse events, turned into input for the pty.
 *
 * - Keys go through Ghostty's key encoder, every one of them, synced from the terminal's modes right before each
 *   encode (`KeyEncoder.encodeFor`). What a browser event means as an engine event is `keyboard.ts`'s to say
 *   (ADR-032 decision 1).
 * - Text that arrives without a key the terminal took (a mobile keyboard, dictation, an input method's commit) is
 *   sent as it is.
 * - Pastes go to `onPaste`, which hands them to the engine's paste (`wasm/paste.ts`).
 * - Mouse presses, releases, motion and wheel reports go through Ghostty's mouse encoder.
 */

import type { Ghostty, KeyEncoder, Terminal as EngineTerminal } from '../engine/ghostty.ts';
import { GHOSTTY_MODE_MOUSE_FORMAT_UTF8 } from '../wasm/abi.ts';
import { ptyString } from '../engine/encoding.ts';
import {
  boundAction,
  browserKeeps,
  type BoundAction,
  keyEventOf,
  readKeyboardLayout,
  sideOf,
  UNKNOWN_LAYOUT,
  type KeyboardLayout,
  type KeyboardPlatform,
} from './keyboard.ts';
import { mouseGoesToProgram, type MouseTracking } from './pointer.ts';
import type { IKeyEvent } from './interfaces.ts';
import { KeyAction, Mods, type KeyEvent } from '../engine/types.ts';
import { MouseAction, MouseButton, type MouseEncoder, type MouseEventInput } from '../engine/vt/mouse.ts';

/**
 * Mouse tracking configuration
 */
export interface MouseTrackingConfig extends MouseTracking {
  /**
   * Get the live wasm terminal handle, or undefined when closed. Used to sync
   * the mouse encoder's tracking mode + format from terminal state
   * (`ghostty_mouse_encoder_setopt_from_terminal`) before each encode —
   * applications toggle modes 1000/1002/1003/1005/1006/1015/1016 at runtime.
   */
  getTerminalHandle: () => number | undefined;
  /** Get cell dimensions for the encoder's pixel→cell mapping (`OPT_SIZE`) */
  getCellDimensions: () => { width: number; height: number };
  /**
   * Where a point on screen (a pointer event's clientX/clientY) is on the grid, in the same CSS pixels as the cell
   * dimensions, whatever transform the page draws the terminal under.
   */
  gridPoint: (clientX: number, clientY: number) => { x: number; y: number };
  /** Get canvas surface size in the same pixel units as cell dimensions (`OPT_SIZE`) */
  getScreenSize: () => { width: number; height: number };
}

/**
 * Where a pointer is on screen and which modifiers are held: what a mouse report needs of an event. A `MouseEvent` is
 * one; a touch's tap is one with no modifiers.
 */
export type PointerPosition = Pick<MouseEvent, 'clientX' | 'clientY' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>;

/**
 * Where input bound for the pty came from: the keyboard (keys, IME composition, a keyboard's inserted text) or a mouse
 * report. Ghostty clears the selection for typing but not for mouse reports (`keyCallback` in `src/Surface.zig`).
 */
export type InputSource = 'keyboard' | 'mouse';

/** What an {@link InputHandler} reports to, and reads from, the terminal it serves. */
export interface InputHandlerOptions {
  /** PTY input and its origin. A binary report carries one character per byte. */
  readonly onData: (data: string, source: InputSource, binary?: true) => void;
  /** The engine terminal keys are encoded for, its modes and kitty flags; null while there is none. */
  readonly terminal: () => EngineTerminal | null;
  /** What the platform's modifiers mean, read for each key so a changed option applies at once. */
  readonly platform: () => KeyboardPlatform;
  /** Every keydown, before anything else handles it (xterm.js's `onKey`). */
  readonly onKey?: (event: IKeyEvent) => void;
  /** Return true to take a keydown from the terminal; it is then `preventDefault`ed and goes nowhere else. */
  readonly customKeyEventHandler?: (event: KeyboardEvent) => boolean;
  /** A read-only viewer has local navigation but no program to receive keystrokes. */
  readonly readOnly?: () => boolean;
  readonly onPage?: (direction: -1 | 1) => void;
  /** Every paste the browser delivers (the paste event, a keyboard's `insertFromPaste`), for the engine's paste. */
  readonly onPaste?: (text: string) => void;
  /** The element that receives text input and composition: the terminal's textarea. */
  readonly inputElement?: HTMLElement;
  /** Mouse reports. Without it no mouse event is reported. */
  readonly mouse?: MouseTrackingConfig;
  /** What an input method is composing, as it changes, and null when it commits or cancels. */
  readonly onComposition?: (text: string | null) => void;
  /**
   * A key bound to one of Ghostty's actions (`boundAction`). True when the terminal ran it, which takes the key;
   * false lets the key go on to the program.
   */
  readonly onBoundAction?: (action: BoundAction) => boolean;
}

export class InputHandler {
  private readonly encoder: KeyEncoder;
  /** Engine mouse encoder (`vt/mouse.ts`). */
  private readonly mouseEncoder: MouseEncoder;
  private readonly container: HTMLElement;
  private readonly options: InputHandlerOptions;
  private customKeyEventHandler?: (event: KeyboardEvent) => boolean;
  private readonly listeners: Array<[EventTarget, string, EventListener, AddEventListenerOptions?]> = [];
  /** The layout the Keyboard Map API reported when the terminal last gained focus. */
  private layout: KeyboardLayout = UNKNOWN_LAYOUT;
  /** The `*_SIDE` bits of the modifier keys held on the right. */
  private sides = 0;
  /** Keys whose press the terminal took: only they send a release. */
  private readonly pressed = new Set<string>();
  private isComposing = false;
  private isDisposed = false;
  private mouseButtonsPressed = 0; // Track which buttons are pressed for motion reports
  private lastPasteData: string | null = null;
  private lastPasteTime = 0;
  private lastPasteSource: 'paste' | 'beforeinput' | null = null;
  private lastCompositionData: string | null = null;
  private lastCompositionTime = 0;
  private lastBeforeInputData: string | null = null;
  private lastBeforeInputTime = 0;
  private static readonly BEFORE_INPUT_IGNORE_MS = 100;

  /**
   * @param ghostty - The engine, for its key and mouse encoders
   * @param container - The element that receives keyboard, composition and mouse events
   * @param options - Where input goes and what it is encoded for
   */
  constructor(ghostty: Ghostty, container: HTMLElement, options: InputHandlerOptions) {
    this.encoder = ghostty.createKeyEncoder();
    this.mouseEncoder = ghostty.createMouseEncoder();
    this.container = container;
    this.options = options;
    this.customKeyEventHandler = options.customKeyEventHandler;
    this.attach();
  }

  /**
   * Set custom key event handler (for runtime updates)
   */
  setCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this.customKeyEventHandler = handler;
  }

  private listen<E extends Event>(target: EventTarget, type: string, listener: (event: E) => void, options?: AddEventListenerOptions): void {
    const bound = listener.bind(this) as EventListener;
    target.addEventListener(type, bound, options);
    this.listeners.push([target, type, bound, options]);
  }

  private attach(): void {
    // Make container focusable so it can receive keyboard events (browser only)
    if (typeof this.container.hasAttribute === 'function' && typeof this.container.setAttribute === 'function') {
      if (!this.container.hasAttribute('tabindex')) this.container.setAttribute('tabindex', '0');
      if (this.container.style) this.container.style.outline = 'none';
    }

    const input = this.options.inputElement;
    this.listen(this.container, 'keydown', this.handleKeyDown);
    this.listen(this.container, 'keyup', this.handleKeyUp);
    this.listen(this.container, 'focusin', this.handleFocusIn);
    this.listen(this.container, 'focusout', this.handleFocusOut);
    this.listen(this.container, 'paste', this.handlePaste);
    if (input && input !== this.container) this.listen(input, 'paste', this.handlePaste);
    if (input) this.listen(input, 'beforeinput', this.handleBeforeInput);
    this.listen(this.container, 'compositionstart', this.handleCompositionStart);
    this.listen(this.container, 'compositionupdate', this.handleCompositionUpdate);
    this.listen(this.container, 'compositionend', this.handleCompositionEnd);
    this.listen(this.container, 'mousedown', this.handleMouseDown);
    this.listen(this.container, 'mouseup', this.handleMouseUp);
    this.listen(this.container, 'mousemove', this.handleMouseMove);
    this.refreshLayout();
  }

  /** Read the layout again: the person may have switched it while the terminal was not focused. */
  private refreshLayout(): void {
    void readKeyboardLayout(globalThis.navigator).then((layout) => {
      if (!this.isDisposed) this.layout = layout;
    });
  }

  private handleFocusIn(): void {
    this.refreshLayout();
  }

  /** Keys released while the terminal is not focused never send keyup to it, so nothing is held any more. */
  private handleFocusOut(): void {
    this.sides = 0;
    this.pressed.clear();
  }

  /** Track which side each held modifier is on, for `macOptionIsMeta: 'left' | 'right'`. */
  private trackSide(event: KeyboardEvent, down: boolean): void {
    const side = sideOf(event.code);
    if (side) this.sides = down ? this.sides | side : this.sides & ~side;
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.isDisposed) return;
    this.trackSide(event, true);

    // While composing, keys are the input method's; the text arrives with compositionend.
    if (this.isComposing) return;

    this.options.onKey?.({ key: event.key, domEvent: event });

    if (this.customKeyEventHandler?.(event)) {
      event.preventDefault();
      return;
    }

    const platform = this.options.platform();
    const bound = boundAction(event, platform);
    if (bound && this.options.onBoundAction?.(bound)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (browserKeeps(event, platform)) return;

    // Leave Tab, reverse Tab and host shortcuts to the page. A log viewer can page through
    // history with or without Shift. Never steal modified window or browser shortcuts.
    if (this.options.readOnly?.()) {
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing &&
          (event.key === 'PageUp' || event.key === 'PageDown') && this.options.onPage) {
        this.options.onPage(event.key === 'PageUp' ? -1 : 1);
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    const keyEvent = keyEventOf(event, event.repeat ? KeyAction.REPEAT : KeyAction.PRESS, {
      platform,
      layout: this.layout,
      sides: this.sides,
    });
    // An input method or a dead key has it.
    if (!keyEvent) return;

    if (this.send(keyEvent)) {
      // Taking the keydown also keeps the browser from firing beforeinput for it.
      event.preventDefault();
      event.stopPropagation();
      this.pressed.add(event.code);
    }
  }

  private handleKeyUp(event: KeyboardEvent): void {
    if (this.isDisposed) return;
    this.trackSide(event, false);
    if (!this.pressed.delete(event.code)) return;
    const keyEvent = keyEventOf(event, KeyAction.RELEASE, {
      platform: this.options.platform(),
      layout: this.layout,
      sides: this.sides,
    });
    if (keyEvent && this.send(keyEvent)) event.preventDefault();
  }

  /**
   * Encode a key event for the terminal as it is now and send what it gives: nothing for a release the program did not
   * ask for. False when there is no terminal or the encoder refused the event, so the browser keeps the key.
   */
  private send(keyEvent: KeyEvent): boolean {
    const terminal = this.options.terminal();
    if (!terminal) return false;
    let bytes: Uint8Array;
    try {
      bytes = this.encoder.encodeFor(terminal, keyEvent);
    } catch (error) {
      console.warn('browser-terminal: the key encoder refused a key', keyEvent, error);
      return false;
    }
    if (bytes.length > 0) this.options.onData(ptyString(bytes), 'keyboard');
    return true;
  }

  /**
   * Handle paste event from clipboard
   * @param event - ClipboardEvent
   */
  private handlePaste(event: ClipboardEvent): void {
    if (this.isDisposed) return;

    // Prevent default paste behavior
    event.preventDefault();
    event.stopPropagation();

    // Get clipboard data
    const clipboardData = event.clipboardData;
    if (!clipboardData) {
      console.warn('No clipboard data available');
      return;
    }

    // Get text from clipboard
    const text = clipboardData.getData('text/plain');
    if (!text) {
      console.warn('No text in clipboard');
      return;
    }

    if (this.shouldIgnorePasteEvent(text, 'paste')) {
      return;
    }

    this.options.onPaste?.(text);
    this.recordPasteData(text, 'paste');
  }

  /**
   * Text input that did not come from a key the terminal took: a mobile keyboard, dictation, an emoji picker. A key the
   * terminal took was `preventDefault`ed, so no `beforeinput` follows it.
   */
  private handleBeforeInput(event: InputEvent): void {
    if (this.isDisposed) return;

    if (this.isComposing || event.isComposing) {
      return;
    }

    const inputType = event.inputType;
    const data = event.data ?? '';
    let output: string | null = null;

    switch (inputType) {
      case 'insertText':
      case 'insertReplacementText':
        output = data.length > 0 ? data.replace(/\n/g, '\r') : null;
        break;
      case 'insertLineBreak':
      case 'insertParagraph':
        output = '\r';
        break;
      case 'deleteContentBackward':
        output = '\x7F';
        break;
      case 'deleteContentForward':
        output = '\x1B[3~';
        break;
      case 'insertFromPaste':
        if (!data) {
          return;
        }
        if (this.shouldIgnorePasteEvent(data, 'beforeinput')) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.options.onPaste?.(data);
        this.recordPasteData(data, 'beforeinput');
        return;
      default:
        return;
    }

    if (!output) {
      return;
    }

    if (data && this.shouldIgnoreBeforeInputFromComposition(data)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.options.onData(output, 'keyboard');
    if (data) {
      this.recordBeforeInputData(data);
    }
  }

  private handleCompositionStart(event: CompositionEvent): void {
    if (this.isDisposed) return;
    this.isComposing = true;
    this.options.onComposition?.(event.data);
  }

  private handleCompositionUpdate(event: CompositionEvent): void {
    if (this.isDisposed) return;
    this.options.onComposition?.(event.data);
  }

  private handleCompositionEnd(event: CompositionEvent): void {
    if (this.isDisposed) return;
    this.isComposing = false;
    this.options.onComposition?.(null);

    const data = event.data;
    if (data && data.length > 0) {
      if (this.shouldIgnoreCompositionEnd(data)) {
        this.cleanupCompositionTextNodes();
        return;
      }
      this.options.onData(data, 'keyboard');
      this.recordCompositionData(data);
    }

    this.cleanupCompositionTextNodes();
  }

  /**
   * Cleanup text nodes in container after composition
   */
  private cleanupCompositionTextNodes(): void {
    // When the container is contenteditable, the browser might insert text nodes upon composition end. Remove them to
    // prevent duplicate display.
    if (this.container && this.container.childNodes) {
      for (let i = this.container.childNodes.length - 1; i >= 0; i--) {
        const node = this.container.childNodes[i];
        // Node.TEXT_NODE === 3
        if (node.nodeType === 3) {
          this.container.removeChild(node);
        }
      }
    }
  }

  // ==========================================================================
  // Mouse Event Handling (for terminal mouse tracking)
  // ==========================================================================

  /**
   * Convert a browser MouseEvent position to surface-space pixels — the
   * coordinate system `GhosttyMousePosition` expects (`mouse/event.h`). The
   * engine maps pixels → cells itself using the `OPT_SIZE` geometry we sync
   * in {@link sendMouseEvent}, including viewport clamping and out-of-bounds
   * suppression (`input/mouse_encode.zig`).
   */
  private surfacePixels(event: PointerPosition): { x: number; y: number } | null {
    if (!this.options.mouse) return null;
    return this.options.mouse.gridPoint(event.clientX, event.clientY);
  }

  /**
   * Build the `GhosttyMods` bitmask for a mouse event. Same layout as key
   * mods (`key.h`); the *engine* translates these into the protocol's wire
   * bits (shift+4 / meta+8 / ctrl+16).
   */
  private getMouseMods(event: PointerPosition): Mods {
    let mods = Mods.NONE;
    if (event.shiftKey) mods |= Mods.SHIFT;
    if (event.ctrlKey) mods |= Mods.CTRL;
    if (event.altKey) mods |= Mods.ALT;
    if (event.metaKey) mods |= Mods.SUPER;
    return mods;
  }

  /**
   * Map `MouseEvent.button` to `GhosttyMouseButton` (`mouse/event.h`).
   * Browser: 0=left, 1=middle, 2=right, 3=back, 4=forward.
   */
  private static readonly BROWSER_BUTTON_MAP: readonly MouseButton[] = [
    MouseButton.LEFT,
    MouseButton.MIDDLE,
    MouseButton.RIGHT,
    MouseButton.EIGHT, // back — xterm buttons 8+ (encode as 128+)
    MouseButton.NINE, // forward
  ];

  /** The engine button currently held, for motion reports (first pressed wins, matching legacy behavior). */
  private pressedEngineButton(): MouseButton | null {
    for (let i = 0; i < InputHandler.BROWSER_BUTTON_MAP.length; i++) {
      if (this.mouseButtonsPressed & (1 << i)) return InputHandler.BROWSER_BUTTON_MAP[i];
    }
    return null;
  }

  /**
   * Encode and send one mouse event through the engine encoder.
   *
   * Flow per `mouse.h` "Encoding with Terminal State": sync tracking mode +
   * format from the live terminal (`setopt_from_terminal` — two enum reads),
   * refresh surface geometry, then encode. The engine decides *whether* the
   * event is reported at all (tracking off, motion filtering, same-cell
   * dedup, out-of-viewport) — `encode()` returns `null` for "don't send".
   */
  private sendMouseEvent(input: MouseEventInput): void {
    const mouse = this.options.mouse;
    const terminalHandle = mouse?.getTerminalHandle();
    if (!mouse || terminalHandle === undefined) return;

    this.mouseEncoder.syncFromTerminal(terminalHandle);

    const dims = mouse.getCellDimensions();
    const screen = mouse.getScreenSize();
    if (dims.width <= 0 || dims.height <= 0) return;
    this.mouseEncoder.setSize({
      screenWidth: Math.max(1, Math.round(screen.width)),
      screenHeight: Math.max(1, Math.round(screen.height)),
      cellWidth: Math.max(1, Math.round(dims.width)),
      cellHeight: Math.max(1, Math.round(dims.height)),
    });
    this.mouseEncoder.setAnyButtonPressed(this.mouseButtonsPressed !== 0);

    const report = this.mouseEncoder.encode(input);
    if (!report) return;
    // Only the engine's mouse encoder reaches here. X10 encodes CSI M + three raw bytes.
    // Mode 1005 uses the same prefix with UTF-8 coordinates, even for a six-byte event.
    if (report.length === 6 && report[2] === 0x4d && !this.options.terminal()?.getMode(GHOSTTY_MODE_MOUSE_FORMAT_UTF8)) {
      this.options.onData(String.fromCharCode(...report), 'mouse', true);
    } else {
      this.options.onData(ptyString(report), 'mouse');
    }
  }

  private tracksMouse(event: MouseEvent): boolean {
    return mouseGoesToProgram(event, this.options.mouse);
  }

  private handleMouseDown(event: MouseEvent): void {
    if (this.isDisposed) return;
    if (!this.tracksMouse(event)) return;

    const pos = this.surfacePixels(event);
    if (!pos) return;

    const button = InputHandler.BROWSER_BUTTON_MAP[event.button];
    if (button === undefined) return;

    // Track pressed buttons for motion reports (browser button index bits)
    this.mouseButtonsPressed |= 1 << event.button;

    this.sendMouseEvent({ action: MouseAction.PRESS, button, mods: this.getMouseMods(event), x: pos.x, y: pos.y });

    // No preventDefault: the press still focuses the terminal. The selection leaves it alone (pointer.ts).
  }

  private handleMouseUp(event: MouseEvent): void {
    if (this.isDisposed) return;
    // Clear the button first, whoever the release goes to, so ANY_BUTTON_PRESSED stays true to the hardware.
    this.mouseButtonsPressed &= ~(1 << event.button);
    if (!this.tracksMouse(event)) return;

    const pos = this.surfacePixels(event);
    if (!pos) return;

    const button = InputHandler.BROWSER_BUTTON_MAP[event.button];
    if (button === undefined) return;

    // Releases are always reported regardless of position (mouse_encode.zig);
    // legacy formats encode release as button 3 — the engine handles both.
    this.sendMouseEvent({ action: MouseAction.RELEASE, button, mods: this.getMouseMods(event), x: pos.x, y: pos.y });
  }

  /**
   * Motion filtering lives in the engine (`shouldReport`, input/mouse_encode.zig): normal mode (1000) reports no
   * motion, button mode (1002) requires a held button (via `OPT_ANY_BUTTON_PRESSED`), any mode (1003) reports all,
   * plus same-cell dedup via `OPT_TRACK_LAST_CELL`.
   */
  private handleMouseMove(event: MouseEvent): void {
    if (this.isDisposed) return;
    if (!this.tracksMouse(event)) return;

    const pos = this.surfacePixels(event);
    if (!pos) return;

    this.sendMouseEvent({
      action: MouseAction.MOTION,
      // null = motion with no pressed button (engine encodes button code 3)
      button: this.pressedEngineButton(),
      mods: this.getMouseMods(event),
      x: pos.x,
      y: pos.y,
    });
  }

  /**
   * Report a wheel's rows to the program as Ghostty does (`scrollCallback`, `src/Surface.zig`): one button 4 or 5
   * press per row, up or down, and one button 6 or 7 press per column, left or right, at the pointer. The terminal
   * decides that the wheel goes to the program and how many rows it moved (`domain/wheel.ts`).
   */
  reportWheel(event: PointerPosition, rows: number, columns: number): void {
    if (this.isDisposed) return;
    const pos = this.surfacePixels(event);
    if (!pos) return;
    const mods = this.getMouseMods(event);
    const press = (button: MouseButton, count: number) => {
      for (let i = 0; i < count; i++) this.sendMouseEvent({ action: MouseAction.PRESS, button, mods, x: pos.x, y: pos.y });
    };
    press(rows < 0 ? MouseButton.FOUR : MouseButton.FIVE, Math.abs(rows));
    press(columns < 0 ? MouseButton.SIX : MouseButton.SEVEN, Math.abs(columns));
  }

  /**
   * Report a left click to a program that tracks the mouse: a press and a release at the point, as Termux reports a tap
   * (ADR-034 decision 3). The engine decides whether the program hears it, as for any mouse event.
   */
  reportClick(event: PointerPosition): void {
    if (this.isDisposed) return;
    const pos = this.surfacePixels(event);
    if (!pos) return;
    const mods = this.getMouseMods(event);
    this.mouseButtonsPressed |= 1;
    this.sendMouseEvent({ action: MouseAction.PRESS, button: MouseButton.LEFT, mods, x: pos.x, y: pos.y });
    this.mouseButtonsPressed &= ~1;
    this.sendMouseEvent({ action: MouseAction.RELEASE, button: MouseButton.LEFT, mods, x: pos.x, y: pos.y });
  }

  /**
   * Record paste data for beforeinput de-duplication
   */
  private recordPasteData(data: string, source: 'paste' | 'beforeinput'): void {
    this.lastPasteData = data;
    this.lastPasteTime = this.getNow();
    this.lastPasteSource = source;
  }

  /**
   * Check if beforeinput text should be ignored due to a recent composition end
   */
  private shouldIgnoreBeforeInputFromComposition(data: string): boolean {
    if (!this.lastCompositionData) {
      return false;
    }
    const now = this.getNow();
    const isDuplicate =
      now - this.lastCompositionTime < InputHandler.BEFORE_INPUT_IGNORE_MS &&
      this.lastCompositionData === data;
    if (isDuplicate) {
      this.lastCompositionData = null;
    }
    return isDuplicate;
  }

  /**
   * Check if composition end should be ignored due to a recent beforeinput text
   */
  private shouldIgnoreCompositionEnd(data: string): boolean {
    if (!this.lastBeforeInputData) {
      return false;
    }
    const now = this.getNow();
    const isDuplicate =
      now - this.lastBeforeInputTime < InputHandler.BEFORE_INPUT_IGNORE_MS &&
      this.lastBeforeInputData === data;
    if (isDuplicate) {
      this.lastBeforeInputData = null;
    }
    return isDuplicate;
  }

  /**
   * Record beforeinput text for composition de-duplication
   */
  private recordBeforeInputData(data: string): void {
    this.lastBeforeInputData = data;
    this.lastBeforeInputTime = this.getNow();
  }

  /**
   * Record composition end data for beforeinput de-duplication
   */
  private recordCompositionData(data: string): void {
    this.lastCompositionData = data;
    this.lastCompositionTime = this.getNow();
  }

  /**
   * Check if paste should be ignored due to a recent paste event from another source
   */
  private shouldIgnorePasteEvent(data: string, source: 'paste' | 'beforeinput'): boolean {
    if (!this.lastPasteData) {
      return false;
    }
    if (this.lastPasteSource === source) {
      return false;
    }
    const now = this.getNow();
    const isDuplicate =
      now - this.lastPasteTime < InputHandler.BEFORE_INPUT_IGNORE_MS && this.lastPasteData === data;
    if (isDuplicate) {
      this.lastPasteData = null;
      this.lastPasteSource = null;
    }
    return isDuplicate;
  }

  /**
   * Get current time in milliseconds
   */
  private getNow(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  /**
   * Dispose the InputHandler and remove event listeners
   */
  dispose(): void {
    if (this.isDisposed) return;
    for (const [target, type, listener, options] of this.listeners) target.removeEventListener(type, listener, options);
    this.listeners.length = 0;
    this.encoder.dispose();
    this.mouseEncoder.dispose();
    this.isDisposed = true;
  }

  /**
   * Check if handler is disposed
   */
  isActive(): boolean {
    return !this.isDisposed;
  }
}
