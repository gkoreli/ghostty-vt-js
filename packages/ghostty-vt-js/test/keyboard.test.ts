// The keyboard's rules (src/browser-terminal/keyboard.ts) and what the engine encodes from them (ADR-032 decision 1).
import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ghostty, type KeyEncoder, type Terminal } from '../src/engine/ghostty.ts';
import {
  boundAction,
  browserKeeps,
  composing,
  keyEventOf,
  sideOf,
  UNKNOWN_LAYOUT,
  type KeyboardEventFields,
  type KeyboardLayout,
  type KeyboardPlatform,
  type KeyContext,
} from '../src/browser-terminal/keyboard.ts';
import { ptyString } from '../src/engine/encoding.ts';
import { keyOf, parseKey, typedText } from '../src/engine/keys.ts';
import { Key, KeyAction, KeyEncoderOption, Mods, VtModes } from '../src/engine/types.ts';
import { compileFromBytes, instantiateModule } from '../src/wasm/compile.ts';

type Held = 'Shift' | 'Control' | 'Alt' | 'Meta' | 'AltGraph' | 'CapsLock';

/** A keydown as a browser reports it: the code, the key value, and the modifiers held. */
function press(code: string, key: string, held: readonly Held[] = [], extra: Partial<KeyboardEventFields> = {}): KeyboardEventFields {
  return {
    code,
    key,
    repeat: false,
    shiftKey: held.includes('Shift'),
    ctrlKey: held.includes('Control'),
    altKey: held.includes('Alt'),
    metaKey: held.includes('Meta'),
    isComposing: false,
    keyCode: 0,
    getModifierState: (name) => (held as readonly string[]).includes(name),
    ...extra,
  };
}

const LINUX: KeyboardPlatform = { mac: false, macOptionIsMeta: false };
const MAC: KeyboardPlatform = { mac: true, macOptionIsMeta: false };
const US: KeyboardLayout = { unshifted: (code) => ({ KeyA: 'a', KeyB: 'b', Digit1: '1', Minus: '-', Semicolon: ';' })[code] };
const context = (platform: KeyboardPlatform = LINUX, layout: KeyboardLayout = US, sides = 0): KeyContext => ({ platform, layout, sides });

describe('the rules', () => {
  test('every key the engine knows maps from its W3C code, and back', () => {
    for (const [name, key] of Object.entries(Key)) {
      if (key === Key.UNIDENTIFIED) continue;
      const code = /^[A-Z]$/.test(name) ? `Key${name}` : name.split('_').map((p) => p[0] + p.slice(1).toLowerCase()).join('');
      expect([code, keyOf(code)]).toEqual([code, key]);
      expect(parseKey(code).code).toBe(code);
    }
    expect(keyOf('KeyA')).toBe(Key.A);
    expect(keyOf('Digit1')).toBe(Key.DIGIT_1);
    expect(keyOf('F12')).toBe(Key.F12);
    expect(keyOf('NumpadEnter')).toBe(Key.NUMPAD_ENTER);
    expect(keyOf('LaunchApp1')).toBe(Key.LAUNCH_APP_1);
    expect(keyOf('')).toBe(Key.UNIDENTIFIED);
  });

  test('text is a character, never a named key, a control or a macOS function-key code', () => {
    expect(['a', 'A', ' ', 'é', '日', '👍🏽', '!'].map(typedText)).toEqual(['a', 'A', ' ', 'é', '日', '👍🏽', '!']);
    expect(['Enter', 'F1', 'Dead', 'Unidentified', 'Shift', '\x1b', '\x7f', '\uf700', '\uf8ff', ''].map(typedText)).toEqual(Array(10).fill(''));
  });

  test('an input method and a dead key keep their keydown', () => {
    expect(composing(press('KeyA', 'a', [], { isComposing: true }))).toBe(true);
    expect(composing(press('KeyA', 'Process', [], { keyCode: 229 }))).toBe(true);
    expect(composing(press('BracketLeft', 'Dead'))).toBe(true);
    expect(composing(press('KeyA', 'a'))).toBe(false);
    expect(keyEventOf(press('BracketLeft', 'Dead'), KeyAction.PRESS, context())).toBeNull();
  });

  test('the browser keeps Cmd on macOS, and Ctrl+V elsewhere', () => {
    expect(browserKeeps(press('KeyC', 'c', ['Meta']), MAC)).toBe(true);
    expect(browserKeeps(press('KeyA', 'a', ['Meta']), MAC)).toBe(true);
    expect(browserKeeps(press('KeyV', 'v', ['Control']), MAC)).toBe(false);
    expect(browserKeeps(press('KeyV', 'v', ['Control']), LINUX)).toBe(true);
    expect(browserKeeps(press('KeyV', 'V', ['Control', 'Shift']), LINUX)).toBe(true);
    expect(browserKeeps(press('KeyV', 'v', ['Control', 'Alt']), LINUX)).toBe(false);
    expect(browserKeeps(press('KeyC', 'c', ['Control']), LINUX)).toBe(false);
  });

  test('Ghostty binds jump_to_prompt to Ctrl+Shift+Up and Down, Cmd+Shift and Cmd on macOS, with nothing else held', () => {
    expect(boundAction(press('ArrowUp', 'ArrowUp', ['Control', 'Shift']), LINUX)).toEqual({ action: 'jump_to_prompt', delta: -1 });
    expect(boundAction(press('ArrowDown', 'ArrowDown', ['Control', 'Shift']), LINUX)).toEqual({ action: 'jump_to_prompt', delta: 1 });
    expect(boundAction(press('ArrowUp', 'ArrowUp', ['Meta', 'Shift']), MAC)).toEqual({ action: 'jump_to_prompt', delta: -1 });
    expect(boundAction(press('ArrowDown', 'ArrowDown', ['Meta']), MAC)).toEqual({ action: 'jump_to_prompt', delta: 1 });
    expect(boundAction(press('ArrowUp', 'ArrowUp', ['Control', 'Shift']), MAC)).toBeNull();
    expect(boundAction(press('ArrowUp', 'ArrowUp', ['Meta', 'Alt']), MAC)).toBeNull();
    expect(boundAction(press('ArrowUp', 'ArrowUp', ['Meta', 'Shift']), LINUX)).toBeNull();
    expect(boundAction(press('ArrowUp', 'ArrowUp', ['Control', 'Shift', 'Alt']), LINUX)).toBeNull();
    expect(boundAction(press('ArrowUp', 'ArrowUp', ['Control']), LINUX)).toBeNull();
    expect(boundAction(press('ArrowLeft', 'ArrowLeft', ['Control', 'Shift']), LINUX)).toBeNull();
  });

  test('the event: unshifted codepoint and consumed modifiers', () => {
    const of = (event: KeyboardEventFields, ctx = context()) => {
      const e = keyEventOf(event, KeyAction.PRESS, ctx)!;
      return { key: e.key, mods: e.mods, consumed: e.consumedMods, utf8: e.utf8, unshifted: e.unshiftedCodepoint };
    };
    expect(of(press('KeyA', 'A', ['Shift']))).toEqual({ key: Key.A, mods: Mods.SHIFT, consumed: Mods.SHIFT, utf8: 'A', unshifted: 97 });
    expect(of(press('Digit1', '!', ['Shift', 'Control']))).toEqual({ key: Key.DIGIT_1, mods: Mods.SHIFT | Mods.CTRL, consumed: Mods.SHIFT, utf8: '!', unshifted: 49 });
    // Shift does not change a space, so it is not consumed (GDK leaves it too).
    expect(of(press('Space', ' ', ['Shift']))).toEqual({ key: Key.SPACE, mods: Mods.SHIFT, consumed: 0, utf8: ' ', unshifted: 32 });
    // Caps Lock types a capital with nothing consumed; the unshifted codepoint is still the lowercase letter.
    expect(of(press('KeyA', 'A', ['CapsLock']), context(LINUX, UNKNOWN_LAYOUT))).toEqual({ key: Key.A, mods: Mods.CAPS_LOCK, consumed: 0, utf8: 'A', unshifted: 97 });
    // Windows reports AltGr as Ctrl+Alt, which no one pressed: German AltGr+Q types @ with no modifier, as on Linux.
    expect(of(press('KeyQ', '@', ['Control', 'Alt', 'AltGraph']), context(LINUX, UNKNOWN_LAYOUT))).toEqual({ key: Key.Q, mods: 0, consumed: 0, utf8: '@', unshifted: 113 });
    expect(of(press('KeyQ', '@', ['AltGraph']), context(LINUX, UNKNOWN_LAYOUT))).toEqual({ key: Key.Q, mods: 0, consumed: 0, utf8: '@', unshifted: 113 });
    // Without a layout: a shifted digit key's base digit; shifted punctuation is unknown, and Shift counted as consumed.
    expect(of(press('Digit1', '!', ['Shift']), context(LINUX, UNKNOWN_LAYOUT))).toEqual({ key: Key.DIGIT_1, mods: Mods.SHIFT, consumed: Mods.SHIFT, utf8: '!', unshifted: 49 });
    expect(of(press('Minus', '_', ['Shift']), context(LINUX, UNKNOWN_LAYOUT))).toEqual({ key: Key.MINUS, mods: Mods.SHIFT, consumed: Mods.SHIFT, utf8: '_', unshifted: 0 });
    // macOS Option types a character, and is consumed doing it; claimed as Alt, the key's own character goes with Alt.
    expect(of(press('KeyB', '∫', ['Alt']), context(MAC))).toEqual({ key: Key.B, mods: Mods.ALT, consumed: Mods.ALT, utf8: '∫', unshifted: 98 });
    expect(of(press('KeyB', '∫', ['Alt']), context({ mac: true, macOptionIsMeta: true }))).toEqual({ key: Key.B, mods: Mods.ALT, consumed: 0, utf8: 'b', unshifted: 98 });
    expect(of(press('KeyB', '∫', ['Alt']), context({ mac: true, macOptionIsMeta: 'right' }, US, sideOf('AltRight')))).toEqual({ key: Key.B, mods: Mods.ALT | Mods.ALT_SIDE, consumed: 0, utf8: 'b', unshifted: 98 });
    expect(of(press('KeyB', '∫', ['Alt']), context({ mac: true, macOptionIsMeta: 'right' }))).toEqual({ key: Key.B, mods: Mods.ALT, consumed: Mods.ALT, utf8: '∫', unshifted: 98 });
    // Linux Alt is Alt.
    expect(of(press('KeyB', 'b', ['Alt']))).toEqual({ key: Key.B, mods: Mods.ALT, consumed: 0, utf8: 'b', unshifted: 98 });
  });
});

describe('what the engine sends', () => {
  let ghostty: Ghostty;
  let encoder: KeyEncoder;
  let terminal: Terminal;

  beforeAll(async () => {
    const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, '../wasm/ghostty-vt.wasm'))));
    ghostty = Ghostty.fromInstance({ exports: instance.exports as never });
    encoder = ghostty.createKeyEncoder();
    terminal = ghostty.createTerminal({ cols: 80, rows: 24 });
  });

  /** Reset the terminal, put it in the modes `setup` writes, and encode each event as the input handler does. */
  function send(setup: string, events: readonly KeyboardEventFields[], ctx = context(), action: KeyAction = KeyAction.PRESS): string[] {
    terminal.write('\x1bc' + setup);
    return events.map((event) => ptyString(encoder.encodeFor(terminal, keyEventOf(event, action, ctx)!)));
  }

  test('legacy: text, Ctrl, Alt with its ESC prefix, and the named keys', () => {
    expect(send('', [press('KeyA', 'a'), press('KeyA', 'A', ['Shift']), press('KeyA', 'a', ['Control']), press('KeyA', 'a', ['Alt']), press('KeyB', 'B', ['Alt', 'Shift'])]))
      .toEqual(['a', 'A', '\x01', '\x1ba', '\x1bB']);
    expect(send('', [press('Enter', 'Enter'), press('Tab', 'Tab'), press('Tab', 'Tab', ['Shift']), press('Backspace', 'Backspace'), press('Escape', 'Escape'), press('F5', 'F5'), press('Delete', 'Delete'), press('ArrowUp', 'ArrowUp', ['Control'])]))
      .toEqual(['\r', '\t', '\x1b[Z', '\x7f', '\x1b', '\x1b[15~', '\x1b[3~', '\x1b[1;5A']);
  });

  test('legacy: the program decides cursor keys (DECCKM) and Alt prefix (mode 1036)', () => {
    expect(send('\x1b[?1h', [press('ArrowUp', 'ArrowUp')])).toEqual(['\x1bOA']);
    expect(send('', [press('ArrowUp', 'ArrowUp')])).toEqual(['\x1b[A']);
    expect(send('\x1b[?1036l', [press('KeyA', 'a', ['Alt'])])).toEqual(['a']);
  });

  test('mode 9001 is tracked but a host must opt in to Windows records after syncing', () => {
    const event = press('KeyA', 'a');
    expect(send('\x1b[?9001h', [event])).toEqual(['a']);
    expect(terminal.getMode(VtModes.WIN32_INPUT)).toBe(true);
    const key = keyEventOf(event, KeyAction.PRESS, context())!;
    encoder.setOption(KeyEncoderOption.WIN32_INPUT, true);
    expect(ptyString(encoder.encode(key))).toBe('\x1b[65;30;97;1;0;1_');
    expect(ptyString(encoder.encodeFor(terminal, key))).toBe('a');
  });

  test('macOS Option types its character unless it is Alt', () => {
    expect(send('', [press('KeyB', '∫', ['Alt'])], context(MAC))).toEqual(['∫']);
    expect(send('', [press('KeyB', '∫', ['Alt'])], context({ mac: true, macOptionIsMeta: true }))).toEqual(['\x1bb']);
    expect(send('', [press('KeyB', 'ı', ['Alt', 'Shift'])], context({ mac: true, macOptionIsMeta: true }))).toEqual(['\x1bB']);
  });

  test('AltGr types its character', () => {
    expect(send('', [press('KeyQ', '@', ['Control', 'Alt', 'AltGraph'])], context(LINUX, UNKNOWN_LAYOUT))).toEqual(['@']);
  });

  test('kitty protocol: disambiguate (flag 1)', () => {
    expect(send('\x1b[>1u', [press('Escape', 'Escape'), press('KeyA', 'a'), press('KeyA', 'A', ['Shift']), press('KeyA', 'a', ['Control']), press('Digit1', '!', ['Control', 'Shift'])]))
      .toEqual(['\x1b[27u', 'a', 'A', '\x1b[97;5u', '\x1b[49;6u']);
  });

  test('kitty protocol: every key as an escape code (flag 8), and release events (flag 2)', () => {
    expect(send('\x1b[>8u', [press('KeyA', 'a'), press('Enter', 'Enter')])).toEqual(['\x1b[97u', '\x1b[13u']);
    expect(send('\x1b[>3u', [press('KeyA', 'a')], context(), KeyAction.RELEASE)).toEqual(['\x1b[97;1:3u']);
    // A repeat of plain text is text, as Ghostty sends it; with a modifier it is an escape code.
    expect(send('\x1b[>3u', [press('KeyA', 'a', [], { repeat: true })], context(), KeyAction.REPEAT)).toEqual(['a']);
    expect(send('\x1b[>3u', [press('KeyA', 'a', ['Control'], { repeat: true })], context(), KeyAction.REPEAT)).toEqual(['\x1b[97;5:2u']);
    // A release the program did not ask for sends nothing.
    expect(send('\x1b[>1u', [press('KeyA', 'a')], context(), KeyAction.RELEASE)).toEqual(['']);
    expect(send('', [press('KeyA', 'a')], context(), KeyAction.RELEASE)).toEqual(['']);
  });
});
