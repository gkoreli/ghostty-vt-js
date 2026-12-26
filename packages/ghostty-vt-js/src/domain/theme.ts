// Portions originally derived from coder/ghostty-web (MIT — see ../browser-terminal/LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/terminal.ts
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/renderer.ts
// Shared by the session mirror and browser so the program sees the same colors as the viewer.

import { colorSchemeOf, parseCssColor, type ColorScheme, type RGB } from './color.ts';

/** A terminal's colors, each a CSS hex, `rgb()` or `rgba()` string. */
export interface ITheme {
  foreground?: string;
  /**
   * With transparency (`#1e1e2ecc`, `rgba(255, 255, 255, 0)`) the page behind the terminal shows through. Give the
   * color it has there: programs that ask for it are told that color, and whether it is dark or light.
   */
  background?: string;
  cursor?: string;
  cursorAccent?: string;
  selectionBackground?: string;
  selectionForeground?: string;
  searchForeground?: string;
  searchBackground?: string;
  searchSelectedForeground?: string;
  searchSelectedBackground?: string;

  // ANSI colors (0-15)
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
}

export const DEFAULT_THEME: Required<ITheme> = {
  foreground: '#d4d4d4',
  // Black, matching the wasm terminal's own built-in default. This constant is
  // pushed INTO the wasm terminal (one authority for 'default background', so
  // grid and gutter can never disagree) — keeping it identical to what the
  // engine would choose alone means adopting the resolved default is not a
  // visual change for anyone.
  background: '#000000',
  cursor: '#ffffff',
  cursorAccent: '#000000',
  // Selection colors: solid colors that replace cell bg/fg when selected
  // Using Ghostty's approach: selection bg = default fg, selection fg = default bg
  selectionBackground: '#d4d4d4',
  selectionForeground: '#000000',
  searchForeground: '#000000',
  searchBackground: '#ffe082',
  searchSelectedForeground: '#000000',
  searchSelectedBackground: '#f2a57e',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#ffffff',
};

/** How much of the page a theme's background covers, 0 to 1. */
export function themeOpacity(theme?: ITheme): number {
  return parseCssColor(theme?.background)?.a ?? 1;
}

export function themeScheme(theme?: ITheme): ColorScheme {
  return colorSchemeOf(opaque(theme?.background) ?? opaque(DEFAULT_THEME.background)!);
}

/** The colors a theme gives a terminal: its defaults and all 256 palette entries. */
export interface ThemeColors {
  readonly foreground: RGB | null;
  readonly background: RGB | null;
  readonly cursor: RGB | null;
  readonly palette: RGB[];
}

/** A theme over the default one, as colors. A palette entry no theme names is xterm's. */
export function themeColors(overrides?: ITheme): ThemeColors {
  const theme = { ...DEFAULT_THEME, ...overrides };
  const ansi = [
    theme.black, theme.red, theme.green, theme.yellow,
    theme.blue, theme.magenta, theme.cyan, theme.white,
    theme.brightBlack, theme.brightRed, theme.brightGreen, theme.brightYellow,
    theme.brightBlue, theme.brightMagenta, theme.brightCyan, theme.brightWhite,
  ];
  return {
    foreground: opaque(theme.foreground),
    background: opaque(theme.background),
    cursor: opaque(theme.cursor),
    palette: Array.from({ length: 256 }, (_, index) => opaque(ansi[index]) ?? defaultIndexedColor(index)),
  };
}

/** What the engine draws and reports with. It has no transparency: that is between the renderer and the page. */
function opaque(color: string | undefined): RGB | null {
  const parsed = parseCssColor(color);
  return parsed && { r: parsed.r, g: parsed.g, b: parsed.b };
}

/**
 * Standard xterm 256-color fallback for palette slots not supplied by a theme.
 * Themes normally define only ANSI 0-15; indexed SGR still needs 16-255.
 */
export function defaultIndexedColor(index: number): RGB {
  if (index < 16) return { r: 0, g: 0, b: 0 };
  if (index < 232) {
    const cube = [0, 95, 135, 175, 215, 255];
    const offset = index - 16;
    return {
      r: cube[Math.floor(offset / 36)],
      g: cube[Math.floor(offset / 6) % 6],
      b: cube[offset % 6],
    };
  }
  const channel = 8 + (index - 232) * 10;
  return { r: channel, g: channel, b: channel };
}
