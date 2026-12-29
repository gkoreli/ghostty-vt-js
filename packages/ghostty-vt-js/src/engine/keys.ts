/**
 * Keys by name: the engine's keys under the two names people give them, W3C's (`KeyboardEvent.code`) and Ghostty's
 * (`keybind`), and a key as a value made into the event the encoder takes (`key/event.h`).
 */

import { usKey, usText, type KeyInput, type Modifier } from "../domain/input.ts";
import { Key, KeyAction, Mods, type KeyEvent } from "./types.ts";

/**
 * The W3C `code` of each key the engine knows. `GhosttyKey` is named after the W3C UI Events code values
 * (`key/event.h`): `KeyA` is `A`, `Digit1` is `DIGIT_1`, `NumpadEnter` is `NUMPAD_ENTER`, `F1` is `F1`. So the map is
 * the generated enum's names turned back into W3C names, and a key the engine adds is mapped with no table to keep.
 */
let physicalKeys: ReadonlyMap<string, Key> | undefined;
function keysByCode(): ReadonlyMap<string, Key> {
  if (physicalKeys) return physicalKeys;
  const keys = new Map<string, Key>();
  for (const name of Object.keys(Key) as (keyof typeof Key)[]) {
    const code = /^[A-Z]$/.test(name)
      ? `Key${name}`
      : name.split("_").map(part => part[0] + part.slice(1).toLowerCase()).join("");
    keys.set(code, Key[name]);
  }
  physicalKeys = keys;
  return keys;
}

/** The engine's key for a W3C `KeyboardEvent.code`; `UNIDENTIFIED` for one it doesn't know (a virtual keyboard sends `""`). */
export function keyOf(code: string): Key {
  return keysByCode().get(code) ?? Key.UNIDENTIFIED;
}

/**
 * The text a key typed, as `key/event.h` wants it: the character for the current layout before any Ctrl or Meta
 * transformation, which is what a browser's `event.key` holds; empty for a named key (`Enter`, `F1`, `Dead`), a
 * control character, or a macOS function-key code in U+F700-U+F8FF.
 */
export function typedText(key: string): string {
  if (key === "" || /^[A-Z][A-Za-z0-9]+$/.test(key)) return "";
  const first = key.codePointAt(0)!;
  if (first < 0x20 || (first >= 0x7f && first < 0xa0)) return "";
  if (first >= 0xf700 && first <= 0xf8ff) return "";
  return key;
}

const MOD_BITS: Readonly<Record<Modifier, number>> = { shift: Mods.SHIFT, ctrl: Mods.CTRL, alt: Mods.ALT, super: Mods.SUPER };

/** The engine's modifier bits. */
export function modBits(modifiers: readonly Modifier[] = []): number {
  return modifiers.reduce((bits, modifier) => bits | MOD_BITS[modifier], 0);
}

const ACTIONS = { press: KeyAction.PRESS, repeat: KeyAction.REPEAT, release: KeyAction.RELEASE } as const;

/** The engine's event for a key. What the input leaves out is what a US keyboard would give. */
export function keyEvent(input: KeyInput): KeyEvent {
  const shift = input.modifiers?.includes("shift") ?? false;
  const text = input.text === undefined ? usText(input.code, shift) ?? "" : typedText(input.text);
  // The key's own character, before Shift: a given text says it for the person's layout, unless only Shift makes it.
  const lower = text.toLowerCase();
  const given = input.text !== undefined && [...text].length === 1 && (!shift || lower !== text);
  const unshifted = given ? lower : usText(input.code, false) ?? "";
  return {
    action: ACTIONS[input.action ?? "press"],
    key: keyOf(input.code),
    mods: modBits(input.modifiers),
    consumedMods: shift && text !== "" && text !== unshifted ? Mods.SHIFT : 0,
    utf8: text,
    unshiftedCodepoint: unshifted.codePointAt(0) ?? 0,
  };
}

/** Ghostty's names for modifiers (`src/input/key_mods.zig`). */
const MODIFIERS: ReadonlyMap<string, Modifier> = /* @__PURE__ */ new Map([
  ["shift", "shift"], ["ctrl", "ctrl"], ["control", "ctrl"], ["alt", "alt"], ["opt", "alt"], ["option", "alt"],
  ["super", "super"], ["cmd", "super"], ["command", "super"],
]);

/** W3C codes by Ghostty's key names (`arrow_up`, `key_a`), and the arrows' short names, which `keybind` also takes. */
let keyNames: ReadonlyMap<string, string> | undefined;
function codesByName(): ReadonlyMap<string, string> {
  // A browser already receives KeyboardEvent.code. Build this reverse index on the first parseKey.
  if (keyNames) return keyNames;
  const codes = new Map([["up", "ArrowUp"], ["down", "ArrowDown"], ["left", "ArrowLeft"], ["right", "ArrowRight"]]);
  for (const code of keysByCode().keys()) {
    if (code !== "Unidentified") codes.set(code.replace(/(?<=.)(?=[A-Z])|(?<=[a-z])(?=\d)/g, "_").toLowerCase(), code);
  }
  keyNames = codes;
  return codes;
}

/**
 * A key by its name, as Ghostty's `keybind` writes it: modifiers and a key joined with `+`. The key is one of
 * Ghostty's names (`enter`, `escape`, `arrow_up`, `f5`), a W3C code (`ArrowUp`, `KeyA`), or the character it types.
 *
 * ```ts
 * parseKey("ctrl+c"); parseKey("shift+tab"); parseKey("alt+arrow_left"); parseKey("Q"); parseKey("ctrl++");
 * ```
 *
 * A character that takes Shift on a US keyboard brings it along, so `parseKey("Q")` types a capital Q. With another
 * modifier a letter's case says nothing, as in Ghostty: `ctrl+C` is `ctrl+c`.
 *
 * @throws {Error} When the name has no key, two keys, a modifier twice, or a name Ghostty doesn't know.
 */
export function parseKey(name: string): KeyInput {
  const fail = (reason: string): never => {
    throw new Error(`"${name}" is not a key: ${reason}. Write it as Ghostty's keybind does, such as "ctrl+c", "enter" or "arrow_up".`);
  };
  const modifiers = new Set<Modifier>();
  let key: { readonly code: string; readonly text?: string } | undefined;
  // "ctrl++" is Ctrl and the plus key: a plus that no name comes before is the key itself.
  for (const [part] of name.matchAll(/(?:^|(?<=\+))(?:\+|[^+]+)/g)) {
    const modifier = MODIFIERS.get(part.toLowerCase());
    if (modifier) {
      if (modifiers.has(modifier)) fail(`${part} is there twice`);
      modifiers.add(modifier);
      continue;
    }
    if (key) fail("it names more than one key");
    const code = codesByName().get(part) ?? (keysByCode().has(part) && part !== "Unidentified" ? part : undefined);
    if (code !== undefined) key = { code };
    else if ([...part].length === 1) key = characterKey(part, modifiers);
    else fail(`there is no key "${part}"`);
  }
  if (!key) return fail("it names no key");
  return { type: "key", ...key, ...(modifiers.size > 0 ? { modifiers: [...modifiers] } : {}) };
}

/** The key for a character, adding Shift to `held` when the character takes it. */
function characterKey(character: string, held: Set<Modifier>): { readonly code: string; readonly text?: string } {
  const key = usKey(character);
  // No key of a US keyboard types it: send the text, as an input method would.
  if (!key) return { code: "", text: character };
  const letter = key.code.startsWith("Key");
  if (key.shift && !(letter && held.size > 0)) held.add("shift");
  return { code: key.code };
}
