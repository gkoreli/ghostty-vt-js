// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/input-handler.ts
// Substantially rewritten since; this file is ours and does not track that project.

/**
 * InputHandler - Converts browser keyboard events to terminal input
 *
 * Handles:
 * - Keyboard event listening on a container element
 * - Mapping KeyboardEvent.code to USB HID Key codes
 * - Extracting modifier keys (Ctrl, Alt, Shift, Meta)
 * - Encoding keys using Ghostty's KeyEncoder
 * - Emitting data for Terminal to send to PTY
 *
 * Limitations:
 * - Does not handle IME/composition events (CJK input) - to be added later
 * - Captures all keyboard input (preventDefault on everything)
 */

import type { Ghostty } from './ghostty.ts';
import type { KeyEncoder } from './ghostty.ts';
import { ptyString } from './encoding.ts';
import { mouseGoesToProgram } from './pointer.ts';
import type { IKeyEvent } from './interfaces.ts';
import { Key, KeyAction, KeyEncoderOption, Mods } from './types.ts';
import { MouseAction, MouseButton, type MouseEncoder, type MouseEventInput } from './vt/mouse.ts';

/**
 * Map KeyboardEvent.code values to USB HID Key enum values
 * Based on: https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/code
 */
const KEY_MAP: Record<string, Key> = {
  // Letters
  KeyA: Key.A,
  KeyB: Key.B,
  KeyC: Key.C,
  KeyD: Key.D,
  KeyE: Key.E,
  KeyF: Key.F,
  KeyG: Key.G,
  KeyH: Key.H,
  KeyI: Key.I,
  KeyJ: Key.J,
  KeyK: Key.K,
  KeyL: Key.L,
  KeyM: Key.M,
  KeyN: Key.N,
  KeyO: Key.O,
  KeyP: Key.P,
  KeyQ: Key.Q,
  KeyR: Key.R,
  KeyS: Key.S,
  KeyT: Key.T,
  KeyU: Key.U,
  KeyV: Key.V,
  KeyW: Key.W,
  KeyX: Key.X,
  KeyY: Key.Y,
  KeyZ: Key.Z,

  // Numbers
  Digit1: Key.DIGIT_1,
  Digit2: Key.DIGIT_2,
  Digit3: Key.DIGIT_3,
  Digit4: Key.DIGIT_4,
  Digit5: Key.DIGIT_5,
  Digit6: Key.DIGIT_6,
  Digit7: Key.DIGIT_7,
  Digit8: Key.DIGIT_8,
  Digit9: Key.DIGIT_9,
  Digit0: Key.DIGIT_0,

  // Special keys
  Enter: Key.ENTER,
  Escape: Key.ESCAPE,
  Backspace: Key.BACKSPACE,
  Tab: Key.TAB,
  Space: Key.SPACE,

  // Punctuation
  Minus: Key.MINUS,
  Equal: Key.EQUAL,
  BracketLeft: Key.BRACKET_LEFT,
  BracketRight: Key.BRACKET_RIGHT,
  Backslash: Key.BACKSLASH,
  Semicolon: Key.SEMICOLON,
  Quote: Key.QUOTE,
  Backquote: Key.BACKQUOTE,
  Comma: Key.COMMA,
  Period: Key.PERIOD,
  Slash: Key.SLASH,

  // Function keys
  CapsLock: Key.CAPS_LOCK,
  F1: Key.F1,
  F2: Key.F2,
  F3: Key.F3,
  F4: Key.F4,
  F5: Key.F5,
  F6: Key.F6,
  F7: Key.F7,
  F8: Key.F8,
  F9: Key.F9,
  F10: Key.F10,
  F11: Key.F11,
  F12: Key.F12,

  // Special function keys
  PrintScreen: Key.PRINT_SCREEN,
  ScrollLock: Key.SCROLL_LOCK,
  Pause: Key.PAUSE,
  Insert: Key.INSERT,
  Home: Key.HOME,
  PageUp: Key.PAGE_UP,
  Delete: Key.DELETE,
  End: Key.END,
  PageDown: Key.PAGE_DOWN,

  // Arrow keys
  ArrowRight: Key.ARROW_RIGHT,
  ArrowLeft: Key.ARROW_LEFT,
  ArrowDown: Key.ARROW_DOWN,
  ArrowUp: Key.ARROW_UP,

  // Keypad
  NumLock: Key.NUM_LOCK,
  NumpadDivide: Key.NUMPAD_DIVIDE,
  NumpadMultiply: Key.NUMPAD_MULTIPLY,
  NumpadSubtract: Key.NUMPAD_SUBTRACT,
  NumpadAdd: Key.NUMPAD_ADD,
  NumpadEnter: Key.NUMPAD_ENTER,
  Numpad1: Key.NUMPAD_1,
  Numpad2: Key.NUMPAD_2,
  Numpad3: Key.NUMPAD_3,
  Numpad4: Key.NUMPAD_4,
  Numpad5: Key.NUMPAD_5,
  Numpad6: Key.NUMPAD_6,
  Numpad7: Key.NUMPAD_7,
  Numpad8: Key.NUMPAD_8,
  Numpad9: Key.NUMPAD_9,
  Numpad0: Key.NUMPAD_0,
  NumpadDecimal: Key.NUMPAD_DECIMAL,

  // International
  IntlBackslash: Key.INTL_BACKSLASH,
  ContextMenu: Key.CONTEXT_MENU,

  // Additional function keys
  F13: Key.F13,
  F14: Key.F14,
  F15: Key.F15,
  F16: Key.F16,
  F17: Key.F17,
  F18: Key.F18,
  F19: Key.F19,
  F20: Key.F20,
  F21: Key.F21,
  F22: Key.F22,
  F23: Key.F23,
  F24: Key.F24,
};

/**
 * InputHandler class
 * Attaches keyboard event listeners to a container and converts
 * keyboard events to terminal input data
 */
/**
 * Mouse tracking configuration
 */
export interface MouseTrackingConfig {
  /** Check if any mouse tracking mode is enabled (cheap guard for event handlers + preventDefault decisions) */
  hasMouseTracking: () => boolean;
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
 * Where input bound for the pty came from: the keyboard (keys, IME composition, a keyboard's inserted text) or a mouse
 * report. Ghostty clears the selection for typing but not for mouse reports (`keyCallback` in `src/Surface.zig`).
 */
export type InputSource = 'keyboard' | 'mouse';

export class InputHandler {
  private encoder: KeyEncoder;
  /** Engine mouse encoder (`vt/mouse.ts`) — replaces hand-rolled SGR/X10 encoding. */
  private mouseEncoder: MouseEncoder;
  private container: HTMLElement;
  private inputElement?: HTMLElement;
  private onDataCallback: (data: string, source: InputSource) => void;
  private onBellCallback: () => void;
  private onKeyCallback?: (keyEvent: IKeyEvent) => void;
  private customKeyEventHandler?: (event: KeyboardEvent) => boolean;
  private getModeCallback?: (mode: number) => boolean;
  private onPasteCallback?: (text: string) => void;
  private mouseConfig?: MouseTrackingConfig;
  private keydownListener: ((e: KeyboardEvent) => void) | null = null;
  private keypressListener: ((e: KeyboardEvent) => void) | null = null;
  private pasteListener: ((e: ClipboardEvent) => void) | null = null;
  private beforeInputListener: ((e: InputEvent) => void) | null = null;
  private compositionStartListener: ((e: CompositionEvent) => void) | null = null;
  private compositionUpdateListener: ((e: CompositionEvent) => void) | null = null;
  private compositionEndListener: ((e: CompositionEvent) => void) | null = null;
  private mousedownListener: ((e: MouseEvent) => void) | null = null;
  private mouseupListener: ((e: MouseEvent) => void) | null = null;
  private mousemoveListener: ((e: MouseEvent) => void) | null = null;
  private wheelListener: ((e: WheelEvent) => void) | null = null;
  private isComposing = false;
  private isDisposed = false;
  private mouseButtonsPressed = 0; // Track which buttons are pressed for motion reporting
  private lastKeyDownData: string | null = null;
  private lastKeyDownTime = 0;
  private lastPasteData: string | null = null;
  private lastPasteTime = 0;
  private lastPasteSource: 'paste' | 'beforeinput' | null = null;
  private lastCompositionData: string | null = null;
  private lastCompositionTime = 0;
  private lastBeforeInputData: string | null = null;
  private lastBeforeInputTime = 0;
  private static readonly BEFORE_INPUT_IGNORE_MS = 100;

  /**
   * Create a new InputHandler
   * @param ghostty - Ghostty instance (for creating KeyEncoder)
   * @param container - DOM element to attach listeners to
   * @param onData - Receives input bound for the pty (escape sequences and text) and where it came from
   * @param onBell - Callback for bell/beep event
   * @param onKey - Optional callback for raw key events
   * @param customKeyEventHandler - Optional custom key event handler
   * @param getMode - Optional callback to query terminal mode state (for application cursor mode)
   * @param onPaste - Receives every paste the browser delivers (the paste event, a keyboard's insertFromPaste) for the engine
   * @param inputElement - Optional input element for beforeinput events
   * @param mouseConfig - Optional mouse tracking configuration
   */
  constructor(
    ghostty: Ghostty,
    container: HTMLElement,
    onData: (data: string, source: InputSource) => void,
    onBell: () => void,
    onKey?: (keyEvent: IKeyEvent) => void,
    customKeyEventHandler?: (event: KeyboardEvent) => boolean,
    getMode?: (mode: number) => boolean,
    onPaste?: (text: string) => void,
    inputElement?: HTMLElement,
    mouseConfig?: MouseTrackingConfig
  ) {
    this.encoder = ghostty.createKeyEncoder();
    this.mouseEncoder = ghostty.createMouseEncoder();
    this.container = container;
    this.inputElement = inputElement;
    this.onDataCallback = onData;
    this.onBellCallback = onBell;
    this.onKeyCallback = onKey;
    this.customKeyEventHandler = customKeyEventHandler;
    this.getModeCallback = getMode;
    this.onPasteCallback = onPaste;
    this.mouseConfig = mouseConfig;

    // Attach event listeners
    this.attach();
  }

  /**
   * Set custom key event handler (for runtime updates)
   */
  setCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this.customKeyEventHandler = handler;
  }

  /**
   * Attach keyboard event listeners to container
   */
  private attach(): void {
    // Make container focusable so it can receive keyboard events (browser only)
    if (
      typeof this.container.hasAttribute === 'function' &&
      typeof this.container.setAttribute === 'function'
    ) {
      if (!this.container.hasAttribute('tabindex')) {
        this.container.setAttribute('tabindex', '0');
      }

      // Add visual focus indication (only if style exists - for browser environments)
      if (this.container.style) {
        this.container.style.outline = 'none'; // Remove default outline
      }
    }

    this.keydownListener = this.handleKeyDown.bind(this);
    this.container.addEventListener('keydown', this.keydownListener);

    this.pasteListener = this.handlePaste.bind(this);
    this.container.addEventListener('paste', this.pasteListener);
    if (this.inputElement && this.inputElement !== this.container) {
      this.inputElement.addEventListener('paste', this.pasteListener);
    }

    if (this.inputElement) {
      this.beforeInputListener = this.handleBeforeInput.bind(this);
      this.inputElement.addEventListener('beforeinput', this.beforeInputListener);
    }

    this.compositionStartListener = this.handleCompositionStart.bind(this);
    this.container.addEventListener('compositionstart', this.compositionStartListener);

    this.compositionUpdateListener = this.handleCompositionUpdate.bind(this);
    this.container.addEventListener('compositionupdate', this.compositionUpdateListener);

    this.compositionEndListener = this.handleCompositionEnd.bind(this);
    this.container.addEventListener('compositionend', this.compositionEndListener);

    // Mouse event listeners (for terminal mouse tracking)
    this.mousedownListener = this.handleMouseDown.bind(this);
    this.container.addEventListener('mousedown', this.mousedownListener);

    this.mouseupListener = this.handleMouseUp.bind(this);
    this.container.addEventListener('mouseup', this.mouseupListener);

    this.mousemoveListener = this.handleMouseMove.bind(this);
    this.container.addEventListener('mousemove', this.mousemoveListener);

    this.wheelListener = this.handleWheel.bind(this);
    this.container.addEventListener('wheel', this.wheelListener, { passive: false });
  }

  /**
   * Map KeyboardEvent.code to USB HID Key enum value
   * @param code - KeyboardEvent.code value
   * @returns Key enum value or null if unmapped
   */
  private mapKeyCode(code: string): Key | null {
    return KEY_MAP[code] ?? null;
  }

  /**
   * Extract modifier flags from KeyboardEvent
   * @param event - KeyboardEvent
   * @returns Mods flags
   */
  private extractModifiers(event: KeyboardEvent): Mods {
    let mods = Mods.NONE;

    if (event.shiftKey) mods |= Mods.SHIFT;
    if (event.ctrlKey) mods |= Mods.CTRL;
    if (event.altKey) mods |= Mods.ALT;
    if (event.metaKey) mods |= Mods.SUPER;

    // Note: CapsLock and NumLock are not in KeyboardEvent modifiers
    // They would need to be tracked separately if needed
    // For now, we don't set CAPSLOCK or NUMLOCK flags

    return mods;
  }

  /**
   * Check if this is a printable character with no special modifiers
   * @param event - KeyboardEvent
   * @returns true if printable character
   */
  private isPrintableCharacter(event: KeyboardEvent): boolean {
    // If Ctrl, Alt, or Meta (Cmd on Mac) is pressed, it's not a simple printable character
    // Exception: AltGr (Ctrl+Alt on some keyboards) can produce printable characters
    if (event.ctrlKey && !event.altKey) return false;
    if (event.altKey && !event.ctrlKey) return false;
    if (event.metaKey) return false; // Cmd key on Mac

    // If key produces a single printable character
    return event.key.length === 1;
  }

  /**
   * Handle keydown event
   * @param event - KeyboardEvent
   */
  private handleKeyDown(event: KeyboardEvent): void {
    if (this.isDisposed) return;

    // Ignore keydown events during composition
    // Note: Some browsers send keyCode 229 for all keys during composition
    if (this.isComposing || event.isComposing || event.keyCode === 229) {
      return;
    }

    // Emit onKey event first (before any processing)
    if (this.onKeyCallback) {
      this.onKeyCallback({ key: event.key, domEvent: event });
    }

    // Check custom key event handler
    if (this.customKeyEventHandler) {
      const handled = this.customKeyEventHandler(event);
      if (handled) {
        // Custom handler consumed the event
        event.preventDefault();
        return;
      }
    }

    // Allow Ctrl+V and Cmd+V to trigger paste event (don't preventDefault)
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyV') {
      // Let the browser's native paste event fire
      return;
    }

    // Cmd+C copies on macOS: the browser's copy event fires and the selection fills it (selection.ts).
    // Ctrl+C sends the interrupt (0x03) on every platform.
    if (event.metaKey && event.code === 'KeyC') {
      return;
    }

    // For printable characters without modifiers, send the character directly
    // This handles: a-z, A-Z (with shift), 0-9, punctuation, etc.
    if (this.isPrintableCharacter(event)) {
      event.preventDefault();
      this.onDataCallback(event.key, 'keyboard');
      this.recordKeyDownData(event.key);
      return;
    }

    // Map the physical key code
    const key = this.mapKeyCode(event.code);
    if (key === null) {
      // Unknown key - ignore it
      return;
    }

    // Extract modifiers
    const mods = this.extractModifiers(event);

    // Handle simple special keys that produce standard sequences
    if (mods === Mods.NONE || mods === Mods.SHIFT) {
      let simpleOutput: string | null = null;

      switch (key) {
        case Key.ENTER:
          simpleOutput = '\r'; // Carriage return
          break;
        case Key.TAB:
          if (mods === Mods.SHIFT) {
            simpleOutput = '\x1b[Z'; // Backtab
          } else {
            simpleOutput = '\t'; // Tab
          }
          break;
        case Key.BACKSPACE:
          simpleOutput = '\x7F'; // DEL (most terminals use 0x7F for backspace)
          break;
        case Key.ESCAPE:
          simpleOutput = '\x1B'; // ESC
          break;
        // Arrow keys are handled by the encoder (respects application cursor mode)
        // Navigation keys
        case Key.HOME:
          simpleOutput = '\x1B[H';
          break;
        case Key.END:
          simpleOutput = '\x1B[F';
          break;
        case Key.INSERT:
          simpleOutput = '\x1B[2~';
          break;
        case Key.DELETE:
          simpleOutput = '\x1B[3~';
          break;
        case Key.PAGE_UP:
          simpleOutput = '\x1B[5~';
          break;
        case Key.PAGE_DOWN:
          simpleOutput = '\x1B[6~';
          break;
        // Function keys
        case Key.F1:
          simpleOutput = '\x1BOP';
          break;
        case Key.F2:
          simpleOutput = '\x1BOQ';
          break;
        case Key.F3:
          simpleOutput = '\x1BOR';
          break;
        case Key.F4:
          simpleOutput = '\x1BOS';
          break;
        case Key.F5:
          simpleOutput = '\x1B[15~';
          break;
        case Key.F6:
          simpleOutput = '\x1B[17~';
          break;
        case Key.F7:
          simpleOutput = '\x1B[18~';
          break;
        case Key.F8:
          simpleOutput = '\x1B[19~';
          break;
        case Key.F9:
          simpleOutput = '\x1B[20~';
          break;
        case Key.F10:
          simpleOutput = '\x1B[21~';
          break;
        case Key.F11:
          simpleOutput = '\x1B[23~';
          break;
        case Key.F12:
          simpleOutput = '\x1B[24~';
          break;
      }

      if (simpleOutput !== null) {
        event.preventDefault();
        this.onDataCallback(simpleOutput, 'keyboard');
        this.recordKeyDownData(simpleOutput);
        return;
      }
    }

    // Determine action (we only care about PRESS for now, not RELEASE or REPEAT)
    const action = KeyAction.PRESS;

    // For non-printable keys or keys with modifiers, encode using Ghostty
    try {
      // Sync encoder options with terminal mode state
      // Mode 1 (DECCKM) controls whether arrow keys send CSI or SS3 sequences
      if (this.getModeCallback) {
        const appCursorMode = this.getModeCallback(1);
        this.encoder.setOption(KeyEncoderOption.CURSOR_KEY_APPLICATION, appCursorMode);
      }

      // For letter/number keys, even with modifiers, pass the base character
      // This helps the encoder produce correct control sequences (e.g., Ctrl+A = 0x01)
      // For special keys (Enter, Arrow keys, etc.), don't pass utf8
      const utf8 =
        event.key.length === 1 && event.key.charCodeAt(0) < 128
          ? event.key.toLowerCase() // Use lowercase for consistency
          : undefined;

      const encoded = this.encoder.encode({
        action,
        key,
        mods,
        utf8,
      });

      const data = ptyString(encoded);

      // Prevent default browser behavior
      event.preventDefault();
      event.stopPropagation();

      // Emit the data
      if (data.length > 0) {
        this.onDataCallback(data, 'keyboard');
        this.recordKeyDownData(data);
      }
    } catch (error) {
      // Encoding failed - log but don't crash
      console.warn('Failed to encode key:', event.code, error);
    }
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

    this.onPasteCallback?.(text);
    this.recordPasteData(text, 'paste');
  }

  /**
   * Handle beforeinput event (mobile/IME input)
   * @param event - InputEvent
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
        this.onPasteCallback?.(data);
        this.recordPasteData(data, 'beforeinput');
        return;
      default:
        return;
    }

    if (!output) {
      return;
    }

    if (this.shouldIgnoreBeforeInput(output)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (data && this.shouldIgnoreBeforeInputFromComposition(data)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.onDataCallback(output, 'keyboard');
    if (data) {
      this.recordBeforeInputData(data);
    }
  }

  /**
   * Handle compositionstart event
   */
  private handleCompositionStart(_event: CompositionEvent): void {
    if (this.isDisposed) return;
    this.isComposing = true;
  }

  /**
   * Handle compositionupdate event
   */
  private handleCompositionUpdate(_event: CompositionEvent): void {
    if (this.isDisposed) return;
    // We could track the current composition string here if we wanted to
    // display it in a custom way, but for now we rely on the browser's
    // input method editor UI.
  }

  /**
   * Handle compositionend event
   */
  private handleCompositionEnd(event: CompositionEvent): void {
    if (this.isDisposed) return;
    this.isComposing = false;

    const data = event.data;
    if (data && data.length > 0) {
      if (this.shouldIgnoreCompositionEnd(data)) {
        this.cleanupCompositionTextNodes();
        return;
      }
      this.onDataCallback(data, 'keyboard');
      this.recordCompositionData(data);
    }

    this.cleanupCompositionTextNodes();
  }

  /**
   * Cleanup text nodes in container after composition
   */
  private cleanupCompositionTextNodes(): void {
    // Cleanup text nodes in container (fix for duplicate text display)
    // When the container is contenteditable, the browser might insert text nodes
    // upon composition end. We need to remove them to prevent duplicate display.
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
  private surfacePixels(event: MouseEvent): { x: number; y: number } | null {
    if (!this.mouseConfig) return null;
    return this.mouseConfig.gridPoint(event.clientX, event.clientY);
  }

  /**
   * Build the `GhosttyMods` bitmask for a mouse event. Same layout as key
   * mods (`key.h`); the *engine* translates these into the protocol's wire
   * bits (shift+4 / meta+8 / ctrl+16) — the old hand-rolled encoder baked
   * the wire bits directly and silently dropped Alt.
   */
  private getMouseMods(event: MouseEvent): Mods {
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
    const terminalHandle = this.mouseConfig?.getTerminalHandle();
    if (terminalHandle === undefined) return;

    this.mouseEncoder.syncFromTerminal(terminalHandle);

    const dims = this.mouseConfig!.getCellDimensions();
    const screen = this.mouseConfig!.getScreenSize();
    if (dims.width <= 0 || dims.height <= 0) return;
    this.mouseEncoder.setSize({
      screenWidth: Math.max(1, Math.round(screen.width)),
      screenHeight: Math.max(1, Math.round(screen.height)),
      cellWidth: Math.max(1, Math.round(dims.width)),
      cellHeight: Math.max(1, Math.round(dims.height)),
    });
    this.mouseEncoder.setAnyButtonPressed(this.mouseButtonsPressed !== 0);

    const report = this.mouseEncoder.encode(input);
    if (report) this.onDataCallback(ptyString(report), 'mouse');
  }

  /**
   * Handle mousedown event
   */
  private handleMouseDown(event: MouseEvent): void {
    if (this.isDisposed) return;
    if (!mouseGoesToProgram(event, this.mouseConfig?.hasMouseTracking() ?? false)) return;

    const pos = this.surfacePixels(event);
    if (!pos) return;

    const button = InputHandler.BROWSER_BUTTON_MAP[event.button];
    if (button === undefined) return;

    // Track pressed buttons for motion reports (browser button index bits)
    this.mouseButtonsPressed |= 1 << event.button;

    this.sendMouseEvent({
      action: MouseAction.PRESS,
      button,
      mods: this.getMouseMods(event),
      x: pos.x,
      y: pos.y,
    });

    // No preventDefault: the press still focuses the terminal. The selection leaves it alone (pointer.ts).
  }

  /**
   * Handle mouseup event
   */
  private handleMouseUp(event: MouseEvent): void {
    if (this.isDisposed) return;
    // Clear the button first, whoever the release goes to, so ANY_BUTTON_PRESSED stays true to the hardware.
    this.mouseButtonsPressed &= ~(1 << event.button);
    if (!mouseGoesToProgram(event, this.mouseConfig?.hasMouseTracking() ?? false)) return;

    const pos = this.surfacePixels(event);
    if (!pos) return;

    const button = InputHandler.BROWSER_BUTTON_MAP[event.button];
    if (button === undefined) return;

    // Releases are always reported regardless of position (mouse_encode.zig);
    // legacy formats encode release as button 3 — the engine handles both.
    this.sendMouseEvent({
      action: MouseAction.RELEASE,
      button,
      mods: this.getMouseMods(event),
      x: pos.x,
      y: pos.y,
    });
  }

  /**
   * Handle mousemove event
   *
   * Motion filtering lives in the engine (`shouldReport`,
   * input/mouse_encode.zig): normal mode (1000) reports no motion, button
   * mode (1002) requires a held button (via `OPT_ANY_BUTTON_PRESSED`), any
   * mode (1003) reports all — plus same-cell dedup via `OPT_TRACK_LAST_CELL`.
   * No JS-side mode queries needed.
   */
  private handleMouseMove(event: MouseEvent): void {
    if (this.isDisposed) return;
    if (!mouseGoesToProgram(event, this.mouseConfig?.hasMouseTracking() ?? false)) return;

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
   * Handle wheel event (scroll)
   */
  private handleWheel(event: WheelEvent): void {
    if (this.isDisposed) return;
    if (!this.mouseConfig?.hasMouseTracking()) return;

    const pos = this.surfacePixels(event);
    if (!pos) return;

    // Wheel = buttons four/five (engine encodes as 64/65 per xterm ctlseqs)
    const button = event.deltaY < 0 ? MouseButton.FOUR : MouseButton.FIVE;

    this.sendMouseEvent({
      action: MouseAction.PRESS,
      button,
      mods: this.getMouseMods(event),
      x: pos.x,
      y: pos.y,
    });

    // Prevent default scrolling when mouse tracking is active
    event.preventDefault();
  }

  /**
   * Record keydown data for beforeinput de-duplication
   */
  private recordKeyDownData(data: string): void {
    this.lastKeyDownData = data;
    this.lastKeyDownTime = this.getNow();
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
   * Check if beforeinput should be ignored due to a recent keydown
   */
  private shouldIgnoreBeforeInput(data: string): boolean {
    if (!this.lastKeyDownData) {
      return false;
    }
    const now = this.getNow();
    const isDuplicate =
      now - this.lastKeyDownTime < InputHandler.BEFORE_INPUT_IGNORE_MS &&
      this.lastKeyDownData === data;
    this.lastKeyDownData = null;
    return isDuplicate;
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

    if (this.keydownListener) {
      this.container.removeEventListener('keydown', this.keydownListener);
      this.keydownListener = null;
    }

    if (this.keypressListener) {
      this.container.removeEventListener('keypress', this.keypressListener);
      this.keypressListener = null;
    }

    if (this.pasteListener) {
      this.container.removeEventListener('paste', this.pasteListener);
      if (this.inputElement && this.inputElement !== this.container) {
        this.inputElement.removeEventListener('paste', this.pasteListener);
      }
      this.pasteListener = null;
    }

    if (this.beforeInputListener && this.inputElement) {
      this.inputElement.removeEventListener('beforeinput', this.beforeInputListener);
      this.beforeInputListener = null;
    }

    if (this.compositionStartListener) {
      this.container.removeEventListener('compositionstart', this.compositionStartListener);
      this.compositionStartListener = null;
    }

    if (this.compositionUpdateListener) {
      this.container.removeEventListener('compositionupdate', this.compositionUpdateListener);
      this.compositionUpdateListener = null;
    }

    if (this.compositionEndListener) {
      this.container.removeEventListener('compositionend', this.compositionEndListener);
      this.compositionEndListener = null;
    }

    if (this.mousedownListener) {
      this.container.removeEventListener('mousedown', this.mousedownListener);
      this.mousedownListener = null;
    }

    if (this.mouseupListener) {
      this.container.removeEventListener('mouseup', this.mouseupListener);
      this.mouseupListener = null;
    }

    if (this.mousemoveListener) {
      this.container.removeEventListener('mousemove', this.mousemoveListener);
      this.mousemoveListener = null;
    }

    if (this.wheelListener) {
      this.container.removeEventListener('wheel', this.wheelListener);
      this.wheelListener = null;
    }

    // Free the WASM encoder handles. The KeyEncoder was historically never
    // disposed here — a per-terminal-close handle leak in WASM memory.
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
