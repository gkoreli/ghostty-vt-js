// Portions originally derived from coder/ghostty-web (MIT — see ../browser-terminal/LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/terminal.ts
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/renderer.ts
// Shared by the session mirror and browser so the program sees the same colors as the viewer.

import { colorSchemeOf, type ColorScheme, type RGB } from './color.ts';

/** A terminal's colors, each a CSS hex or `rgb()` string. */
export interface ITheme {
  foreground?: string;
  background?: string;
  cursor?: string;
  cursorAccent?: string;
  selectionBackground?: string;
  selectionForeground?: string;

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

export function themeScheme(theme?: ITheme): ColorScheme {
  return colorSchemeOf(parseColorToRgb(theme?.background) ?? parseColorToRgb(DEFAULT_THEME.background)!);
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
    foreground: parseColorToRgb(theme.foreground),
    background: parseColorToRgb(theme.background),
    cursor: parseColorToRgb(theme.cursor),
    palette: Array.from({ length: 256 }, (_, index) => parseColorToRgb(ansi[index]) ?? defaultIndexedColor(index)),
  };
}

/**
 * Parse a CSS color string to 0xRRGGBB format.
 * Returns 0 if the color is undefined or invalid.
 */
function parseColorToHex(color?: string): number {
  if (!color) return 0;

  // Handle hex colors (#RGB, #RRGGBB)
  if (color.startsWith('#')) {
    let hex = color.slice(1);
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    const value = Number.parseInt(hex, 16);
    return Number.isNaN(value) ? 0 : value;
  }

  // Handle rgb(r, g, b) format
  const match = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
  if (match) {
    const r = Number.parseInt(match[1], 10);
    const g = Number.parseInt(match[2], 10);
    const b = Number.parseInt(match[3], 10);
    return (r << 16) | (g << 8) | b;
  }

  return 0;
}

/**
 * Parse a CSS color string to `{r, g, b}` (0–255 channels). Returns `null` for
 * invalid input so callers can skip the corresponding setter.
 */
function parseColorToRgb(color?: string): RGB | null {
  if (!color) return null;
  const hex = parseColorToHex(color);
  if (hex === 0 && !color.match(/^#0{3,6}$|^rgb\(0,\s*0,\s*0\)$/)) return null;
  return { r: (hex >> 16) & 0xff, g: (hex >> 8) & 0xff, b: hex & 0xff };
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
