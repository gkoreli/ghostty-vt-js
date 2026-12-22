/** Colors as values: what the engine reports, a theme names and a screen shows. */

/** A color's red, green and blue, each 0 to 255. */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** Whether a terminal is dark or light, as `CSI ? 996 n` reports it (`ESC [ ? 997 ; 1 n` dark, `2 n` light). */
export type ColorScheme = "dark" | "light";

/** A background's scheme: dark below half of WCAG relative luminance, light from there. */
export function colorSchemeOf(background: RGB): ColorScheme {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(background.r) + 0.7152 * linear(background.g) + 0.0722 * linear(background.b);
  return luminance < 0.5 ? "dark" : "light";
}

/** `#rrggbb`. */
export type HexColor = `#${string}`;

export const hexColor = ({ r, g, b }: RGB): HexColor => `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;

/** The colors a terminal draws with now: its theme, and over it what the program changed (OSC 4, 10, 11 and 12). */
export interface TerminalColors {
  readonly foreground: HexColor;
  readonly background: HexColor;
  /** Null when the cursor takes the color of the text under it. */
  readonly cursor: HexColor | null;
  /** 256 entries: the palette index in a `TextStyle` is an index here. */
  readonly palette: readonly HexColor[];
}
