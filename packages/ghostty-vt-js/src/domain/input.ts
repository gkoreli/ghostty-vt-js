/**
 * Input to the program in a terminal, as values (ADR-033 decision 2): a key, a mouse action, a change of focus. They
 * say what the person or the agent did, in cells and W3C key names. `HeadlessTerminal.encode` makes the bytes, since
 * those depend on the modes the program set.
 */

export type Modifier = "shift" | "ctrl" | "alt" | "super";

/** A key on the keyboard. `parseKey("ctrl+c")` makes one from its name. */
export interface KeyInput {
  readonly type: "key";
  /** The physical key, as W3C UI Events names it (`KeyboardEvent.code`): `KeyC`, `Enter`, `ArrowUp`, `F5`. */
  readonly code: string;
  /** Default `press`. A program hears of a release only if it asked for one (kitty's keyboard protocol). */
  readonly action?: "press" | "repeat" | "release";
  readonly modifiers?: readonly Modifier[];
  /**
   * What the key types in the person's layout, Shift applied and Ctrl not (`KeyboardEvent.key`). Without it, what it
   * types on a US keyboard.
   */
  readonly text?: string;
}

export type MouseButtonName = "left" | "middle" | "right" | "wheel-up" | "wheel-down" | "wheel-left" | "wheel-right";

/** The mouse over a cell of the screen. `x` and `y` count from 0 at the top left of the live screen. */
export interface MouseInput {
  readonly type: "mouse";
  /** A wheel step is a `press` of a wheel button. */
  readonly action: "press" | "release" | "move";
  /** The button pressed or released, or the one held during a `move`. */
  readonly button?: MouseButtonName;
  readonly x: number;
  readonly y: number;
  readonly modifiers?: readonly Modifier[];
}

/** One wheel event at a zero-based cell. Positive rows scroll down and positive columns scroll right.
 * Travel is in whole cells. Each axis defaults to zero and can span up to 65,535 cells. */
export interface WheelInput {
  readonly type: "wheel";
  readonly x: number;
  readonly y: number;
  readonly rows?: number;
  readonly columns?: number;
  readonly modifiers?: readonly Modifier[];
}

/** The terminal gained or lost the keyboard focus. */
export interface FocusInput {
  readonly type: "focus";
  readonly focused: boolean;
}

export type TerminalInput = KeyInput | MouseInput | WheelInput | FocusInput;

/** Text to paste. Permission to bypass paste protection belongs to the caller. */
export interface PasteInput {
  readonly type: "paste";
  readonly text: string;
}

/** What each key of a US keyboard types, plain and with Shift, by W3C code. Letters and digits follow from their codes. */
const US_KEYS: Readonly<Record<string, readonly [string, string]>> = {
  Space: [" ", " "],
  Backquote: ["`", "~"], Minus: ["-", "_"], Equal: ["=", "+"], BracketLeft: ["[", "{"], BracketRight: ["]", "}"],
  Backslash: ["\\", "|"], Semicolon: [";", ":"], Quote: ["'", '"'], Comma: [",", "<"], Period: [".", ">"], Slash: ["/", "?"],
  NumpadAdd: ["+", "+"], NumpadSubtract: ["-", "-"], NumpadMultiply: ["*", "*"], NumpadDivide: ["/", "/"], NumpadDecimal: [".", "."],
  NumpadEqual: ["=", "="], NumpadComma: [",", ","],
  ...Object.fromEntries([...")!@#$%^&*("].map((shifted, digit) => [`Digit${digit}`, [String(digit), shifted]])),
  ...Object.fromEntries([..."0123456789"].map((digit) => [`Numpad${digit}`, [digit, digit]])),
  ...Object.fromEntries([..."abcdefghijklmnopqrstuvwxyz"].map((letter) => [`Key${letter.toUpperCase()}`, [letter, letter.toUpperCase()]])),
};

/** What a key types on a US keyboard, or undefined for one that types nothing (`Enter`, `F1`, `ShiftLeft`). */
export function usText(code: string, shift: boolean): string | undefined {
  return US_KEYS[code]?.[shift ? 1 : 0];
}

// Only character-to-key conversion needs this index. Encoding an event already has its physical code.
let keysByText: ReadonlyMap<string, string> | undefined;
function usKeysByText(): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  for (const [code, [plain, shifted]] of Object.entries(US_KEYS)) {
    if (code.startsWith("Numpad")) continue;
    keys.set(plain, code);
    keys.set(shifted, code);
  }
  return keys;
}

/** The key that types `text` on a US keyboard, and whether it needs Shift. Undefined for a character it has no key for. */
export function usKey(text: string): { readonly code: string; readonly shift: boolean } | undefined {
  const code = (keysByText ??= usKeysByText()).get(text);
  return code === undefined ? undefined : { code, shift: usText(code, false) !== text };
}
