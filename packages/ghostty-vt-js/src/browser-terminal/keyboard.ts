/**
 * The keyboard's anti-corruption layer: a browser `KeyboardEvent` becomes the engine's key event (`KeyEvent`, the
 * fields of libghostty-vt's `key/event.h`), and nothing more. The encoder decides the bytes (ADR-032 decision 1).
 *
 * Every rule here is a pure function over {@link KeyboardEventFields}, a slice of `KeyboardEvent`, so a test states it
 * with a plain object. What each field means is Ghostty's: the GTK apprt fills the same event from GDK
 * (`src/apprt/gtk/class/surface.zig`, 1390-1466), and these are the browser's answers to the same questions.
 */

import { Key, KeyAction, Mods, type KeyEvent } from './types.ts';

/** The part of a `KeyboardEvent` the rules read. */
export interface KeyboardEventFields {
  readonly code: string;
  readonly key: string;
  readonly repeat: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly isComposing: boolean;
  /** 229 while an input method processes the key (`keyCode` is deprecated, and still the only signal some IMEs give). */
  readonly keyCode: number;
  getModifierState(key: string): boolean;
}

/** Which Option keys are Alt on macOS, as Ghostty's `macos-option-as-alt`: none (they type characters), both, or one. */
export type MacOptionIsMeta = boolean | 'left' | 'right';

/** What the platform means by its modifiers. */
export interface KeyboardPlatform {
  /** macOS or iPadOS: Cmd shortcuts belong to the browser, and Option types characters unless it is Alt. */
  readonly mac: boolean;
  readonly macOptionIsMeta: MacOptionIsMeta;
}

/** What a physical key types in the current layout with no modifier, when the browser can say. */
export interface KeyboardLayout {
  unshifted(code: string): string | undefined;
}

/** A layout that knows nothing: every answer comes from the event ({@link unshiftedCodepoint}'s fallback). */
export const UNKNOWN_LAYOUT: KeyboardLayout = { unshifted: () => undefined };

/** What else a key event needs: the platform, the layout, and which side each held modifier is on (the `*_SIDE` bits of {@link Mods}). */
export interface KeyContext {
  readonly platform: KeyboardPlatform;
  readonly layout: KeyboardLayout;
  readonly sides: number;
}

/**
 * The W3C `code` of each key the engine knows. `GhosttyKey` is named after the W3C UI Events code values
 * (`key/event.h`): `KeyA` is `A`, `Digit1` is `DIGIT_1`, `NumpadEnter` is `NUMPAD_ENTER`, `F1` is `F1`. So the map is
 * the generated enum's names turned back into W3C names, and a key the engine adds is mapped with no table to keep.
 */
const KEY_BY_CODE: ReadonlyMap<string, Key> = new Map(
  Object.entries(Key).map(([name, key]) => [
    /^[A-Z]$/.test(name) ? `Key${name}` : name.split('_').map((part) => part[0] + part.slice(1).toLowerCase()).join(''),
    key,
  ]),
);

/** The engine's key for a W3C `KeyboardEvent.code`; `UNIDENTIFIED` for one it doesn't know (a virtual keyboard sends `""`). */
export function keyOf(code: string): Key {
  return KEY_BY_CODE.get(code) ?? Key.UNIDENTIFIED;
}

/**
 * The text a key typed, as `key/event.h` wants it: the character for the current layout before any Ctrl or Meta
 * transformation, which is what a browser's `event.key` holds; empty for a named key (`Enter`, `F1`, `Dead`), a
 * control character, or a macOS function-key code in U+F700-U+F8FF.
 */
export function typedText(key: string): string {
  if (key === '' || /^[A-Z][A-Za-z0-9]+$/.test(key)) return '';
  const first = key.codePointAt(0)!;
  if (first < 0x20 || (first >= 0x7f && first < 0xa0)) return '';
  if (first >= 0xf700 && first <= 0xf8ff) return '';
  return key;
}

/** The modifiers held: Shift, Ctrl, Alt, Super (Cmd, Windows), Caps Lock, Num Lock, and the sides the caller tracked. */
export function heldMods(event: KeyboardEventFields, sides: number): number {
  let mods = sides;
  if (event.shiftKey) mods |= Mods.SHIFT;
  if (event.ctrlKey) mods |= Mods.CTRL;
  if (event.altKey) mods |= Mods.ALT;
  if (event.metaKey) mods |= Mods.SUPER;
  if (event.getModifierState('CapsLock')) mods |= Mods.CAPS_LOCK;
  if (event.getModifierState('NumLock')) mods |= Mods.NUM_LOCK;
  return mods;
}

/** Whether the Option key held is Alt: `macOptionIsMeta` claims both, or the side that is held. */
function optionIsAlt(platform: KeyboardPlatform, sides: number): boolean {
  const right = (sides & Mods.ALT_SIDE) !== 0;
  switch (platform.macOptionIsMeta) {
    case true: return true;
    case false: return false;
    case 'left': return !right;
    case 'right': return right;
  }
}

/** Whether macOS Option changed what the key typed: held, on macOS, and not claimed as Alt. */
function optionTypes(event: KeyboardEventFields, context: KeyContext): boolean {
  return context.platform.mac && event.altKey && !optionIsAlt(context.platform, context.sides);
}

/**
 * Whether AltGr made the text. Linux reports AltGr as no modifier at all; Windows reports it as Ctrl and Alt, which no
 * one pressed, so they are left out of the event (Ghostty, on GTK, never sees them either).
 */
function altGraphTypes(event: KeyboardEventFields, text: string): boolean {
  return text !== '' && event.getModifierState('AltGraph');
}

/** The base character a W3C code names on any layout's key caps: a letter key's letter, a digit key's digit. */
function baseCharacter(code: string): string | undefined {
  const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
  if (!match) return undefined;
  return match[1] ? match[1].toLowerCase() : match[2];
}

/**
 * The codepoint the key types with no modifier (`unshifted_codepoint`), 0 when unknown. The layout says, where the
 * browser has the Keyboard Map API. Otherwise: the text itself when neither Shift nor Option changed it, a letter
 * lowercased, a letter or digit key's base character, and 0 for the rest (ADR-032 judgment call 1).
 */
export function unshiftedCodepoint(event: KeyboardEventFields, text: string, context: KeyContext): number {
  const fromLayout = context.layout.unshifted(event.code);
  if (fromLayout) return fromLayout.codePointAt(0)!;
  const single = text !== '' && [...text].length === 1;
  if (single && !optionTypes(event, context) && !altGraphTypes(event, text)) {
    // Without Shift the text is the unshifted character (lowercased, for Caps Lock); with it, a letter's lowercase is,
    // and Shift leaves a blank as it is.
    const lower = text.toLowerCase();
    if (!event.shiftKey || lower !== text || text.trim() === '') return lower.codePointAt(0)!;
  }
  const base = baseCharacter(event.code);
  return base ? base.codePointAt(0)! : 0;
}

/**
 * The modifiers used up to make the text (`consumed_mods`), as GDK reports them to Ghostty: Shift when it changed the
 * text (or, with nothing to compare, whenever the key typed something other than blanks), and Alt when macOS Option
 * typed a character.
 */
export function consumedMods(event: KeyboardEventFields, text: string, unshifted: number, context: KeyContext): number {
  if (text === '') return 0;
  let consumed = 0;
  if (event.shiftKey) {
    const changed = unshifted > 0 ? text !== String.fromCodePoint(unshifted) : text.trim() !== '';
    if (changed) consumed |= Mods.SHIFT;
  }
  if (optionTypes(event, context)) consumed |= Mods.ALT;
  return consumed;
}

/**
 * Whether the key is still being composed: an input method has it (`isComposing`, or `keyCode` 229 from IMEs that
 * set nothing else, `Process` on Windows), or it is a dead key waiting for the next one. Its keydown is the input
 * method's, and the text arrives with `compositionend` or `beforeinput`.
 */
export function composing(event: KeyboardEventFields): boolean {
  return event.isComposing || event.keyCode === 229 || event.key === 'Dead' || event.key === 'Process';
}

/**
 * The shortcuts the browser keeps, so their keydown is left alone: on macOS every Cmd shortcut (copy, paste, find,
 * close; Ghostty's legacy encoder never types Cmd+key on macOS either, `src/input/key_encode.zig`), elsewhere Ctrl+V
 * and Ctrl+Shift+V, which paste (ADR-032 judgment call 4).
 */
export function browserKeeps(event: KeyboardEventFields, platform: KeyboardPlatform): boolean {
  if (platform.mac) return event.metaKey;
  return event.ctrlKey && !event.altKey && !event.metaKey && event.code === 'KeyV';
}

/** An action of Ghostty's that a key runs in the terminal instead of reaching the program. */
export type BoundAction = { readonly action: 'jump_to_prompt'; readonly delta: -1 | 1 };

/**
 * The action Ghostty's default keybinds give a keydown, or null for a key the program gets. Ghostty binds
 * `jump_to_prompt` to Ctrl+Shift+Up and Down, and on macOS to Cmd+Shift+Up and Down and to Cmd+Up and Down, "matches
 * Terminal.app" (`src/config/Config.zig` 7000-7010, 7218-7228 and 7337-7347), with no other modifier held
 * (ADR-035 decision 4).
 */
export function boundAction(event: KeyboardEventFields, platform: KeyboardPlatform): BoundAction | null {
  const delta = event.code === 'ArrowUp' ? -1 : event.code === 'ArrowDown' ? 1 : 0;
  if (delta === 0 || event.altKey) return null;
  const held = platform.mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && event.shiftKey && !event.metaKey;
  return held ? { action: 'jump_to_prompt', delta } : null;
}

/**
 * The engine's key event for a browser one, or `null` while it is being composed.
 *
 * With macOS Option claimed as Alt, the text is what the key types without Option (the layout's, or the key's base
 * character), so the encoder prefixes it with ESC as for any Alt.
 */
export function keyEventOf(event: KeyboardEventFields, action: KeyAction, context: KeyContext): KeyEvent | null {
  if (composing(event)) return null;
  let text = typedText(event.key);
  const unshifted = unshiftedCodepoint(event, text, context);
  if (context.platform.mac && event.altKey && !optionTypes(event, context) && unshifted > 0) {
    const plain = String.fromCodePoint(unshifted);
    text = event.shiftKey ? plain.toUpperCase() : plain;
  }
  const held = heldMods(event, context.sides);
  return {
    action,
    key: keyOf(event.code),
    mods: altGraphTypes(event, text) ? held & ~(Mods.CTRL | Mods.ALT) : held,
    consumedMods: consumedMods(event, text, unshifted, context),
    utf8: text,
    unshiftedCodepoint: unshifted,
    composing: false,
  };
}

/** The side bit (`*_SIDE` in {@link Mods}) a modifier key's code sets while held, or 0 for any other key. */
export function sideOf(code: string): number {
  switch (code) {
    case 'ShiftRight': return Mods.SHIFT_SIDE;
    case 'ControlRight': return Mods.CTRL_SIDE;
    case 'AltRight': return Mods.ALT_SIDE;
    case 'MetaRight': return Mods.SUPER_SIDE;
    default: return 0;
  }
}

/** Whether the page runs on macOS or iPadOS, where Cmd and Option mean what {@link KeyboardPlatform} says. */
export function runsOnMac(nav: { readonly platform?: string; readonly userAgentData?: { readonly platform?: string } } | undefined): boolean {
  if (!nav) return false;
  const platform = nav.userAgentData?.platform ?? nav.platform ?? '';
  return /^(macOS|Mac|iPhone|iPad|iPod)/.test(platform);
}

/**
 * The current layout from the Keyboard Map API (`navigator.keyboard.getLayoutMap()`, Chromium, secure contexts, and
 * iframes the `keyboard-map` permission policy allows), or {@link UNKNOWN_LAYOUT} where there is none or it is refused.
 */
export async function readKeyboardLayout(nav: unknown): Promise<KeyboardLayout> {
  const keyboard = (nav as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } } | undefined)?.keyboard;
  if (typeof keyboard?.getLayoutMap !== 'function') return UNKNOWN_LAYOUT;
  try {
    const map = await keyboard.getLayoutMap();
    return { unshifted: (code) => map.get(code) };
  } catch {
    return UNKNOWN_LAYOUT;
  }
}
