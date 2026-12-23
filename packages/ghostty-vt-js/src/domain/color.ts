/** Colors as values: what the engine reports, a theme names and a screen shows. */

/** A color's red, green and blue, each 0 to 255. */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** A color and how much of it covers what is behind it, 0 to 1. */
export interface RGBA extends RGB {
  a: number;
}

/**
 * A CSS color in the forms a theme uses: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()` with commas or
 * spaces, and `transparent`. Null for anything else, such as a name: what one means is the browser's to know, and a
 * server has none.
 */
export function parseCssColor(color: string | undefined): RGBA | null {
  if (!color) return null;
  const text = color.trim().toLowerCase();
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];
  if (hex) {
    const [r, g, b, a = 255] = (hex.length < 6 ? [...hex].map((digit) => digit + digit) : hex.match(/../g)!).map((pair) => Number.parseInt(pair, 16));
    return { r: r!, g: g!, b: b!, a: a / 255 };
  }
  const parts = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(text);
  if (!parts) return null;
  const channel = (value: string) => Math.min(255, Math.round(Number(value)));
  const alpha = parts[4] === undefined ? 1 : Number(parts[4]) / (parts[5] ? 100 : 1);
  return { r: channel(parts[1]!), g: channel(parts[2]!), b: channel(parts[3]!), a: Math.min(1, alpha) };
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
