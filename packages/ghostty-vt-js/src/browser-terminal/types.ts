// Portions originally derived from coder/ghostty-web (MIT — see ./LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/types.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: rewrote against vendored Ghostty C API (vendor/ghostty/include/ghostty/vt/*.h).
// All TS types here mirror C structs/enums in the headers; legacy upstream-only shapes
// (TerminalHandle, GhosttyWasmExports, GHOSTTY_CONFIG_SIZE, packed cursor struct, etc.)
// were dropped because they invented an ABI that doesn't exist in our local WASM.

/**
 * @module browser-terminal/types
 *
 * TypeScript type mirrors of Ghostty's VT C API.
 *
 * Each export here corresponds to a C type in `vendor/ghostty/include/ghostty/vt/*.h`.
 * The header citation is in JSDoc on the type. When the C ABI changes, this file
 * is the first thing to update.
 */

import {
  GHOSTTY_KITTY_KEY_ALL,
  GHOSTTY_KITTY_KEY_DISABLED,
  GHOSTTY_KITTY_KEY_DISAMBIGUATE,
  GHOSTTY_KITTY_KEY_REPORT_ALL,
  GHOSTTY_KITTY_KEY_REPORT_ALTERNATES,
  GHOSTTY_KITTY_KEY_REPORT_ASSOCIATED,
  GHOSTTY_KITTY_KEY_REPORT_EVENTS,
  GHOSTTY_MODE_ALT_SCREEN,
  GHOSTTY_MODE_ALT_SCREEN_SAVE_CURSOR_CLEAR_ENTER,
  GHOSTTY_MODE_BRACKETED_PASTE,
  GHOSTTY_MODE_CURSOR_KEYS,
  GHOSTTY_MODE_CURSOR_VISIBLE,
  GHOSTTY_MODE_FOCUS_EVENT,
  GHOSTTY_MODE_GRAPHEME_CLUSTER,
  GHOSTTY_MODE_INSERT,
  GHOSTTY_MODE_MOUSE_ALTERNATE_SCROLL,
  GHOSTTY_MODE_MOUSE_EVENT_ANY,
  GHOSTTY_MODE_MOUSE_EVENT_BUTTON,
  GHOSTTY_MODE_MOUSE_EVENT_NORMAL,
  GHOSTTY_MODE_MOUSE_FORMAT_SGR,
  GHOSTTY_MODE_SYNCHRONIZED_OUTPUT,
  GHOSTTY_MODE_WIN32_INPUT,
  GHOSTTY_MODS_ALT,
  GHOSTTY_MODS_ALT_SIDE,
  GHOSTTY_MODS_CAPS_LOCK,
  GHOSTTY_MODS_CTRL,
  GHOSTTY_MODS_CTRL_SIDE,
  GHOSTTY_MODS_NUM_LOCK,
  GHOSTTY_MODS_SHIFT,
  GHOSTTY_MODS_SHIFT_SIDE,
  GHOSTTY_MODS_SUPER,
  GHOSTTY_MODS_SUPER_SIDE,
  GhosttyCellContentTag,
  GhosttyCellWide,
  GhosttyCursorStyle,
  GhosttyKey,
  GhosttyKeyAction,
  GhosttyKeyEncoderOption,
  GhosttyPointTag,
  GhosttyRenderStateDirty,
  GhosttyStyleColorTag,
} from "../wasm/abi.ts";

// =============================================================================
// Result codes — types.h
// =============================================================================

/**
 * Result codes returned by Ghostty C API functions.
 *
 * Mirrors `GhosttyResult` from `vendor/ghostty/include/ghostty/vt/types.h`.
 */
export { GhosttyResult } from "../wasm/abi.ts";

// =============================================================================
// Color — color.h
// =============================================================================

/**
 * RGB triple matching `GhosttyColorRgb` from `color.h`.
 * Each component is 0–255.
 */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** Palette index (0–255). Mirrors `GhosttyColorPaletteIndex`. */
export type ColorPaletteIndex = number;

// =============================================================================
// Point — point.h
// =============================================================================

/** Coordinate-system tag for a point in the terminal grid: `ACTIVE`, `VIEWPORT`, `SCREEN`, `HISTORY` (`point.h`). Generated from the release's manifest (`GhosttyPointTag`, wasm/abi.ts). */
export const PointTag = GhosttyPointTag;
export type PointTag = GhosttyPointTag;

/**
 * A point in the terminal grid under the chosen coordinate system.
 *
 * Mirrors `GhosttyPoint` (tagged union) from `point.h`. The `value` carries
 * x/y coordinates; the C `_padding` slot is implicit because we always
 * allocate the full struct size, `sizeOf("GhosttyPoint")` from the generated ABI.
 */
export interface Point {
  tag: PointTag;
  /** Column (0-indexed). */
  x: number;
  /** Row (0-indexed). May exceed page size for SCREEN/HISTORY tags. */
  y: number;
}

// =============================================================================
// Modes — modes.h
// =============================================================================

/**
 * Packed 16-bit terminal mode value.
 *
 * Mirrors `GhosttyMode` from `modes.h`. Bits 0–14 are the mode value (e.g.
 * `1006` for SGR mouse), bit 15 is the ANSI flag (1 = ANSI mode, 0 = DEC
 * private mode).
 */
export type VtMode = number;

/**
 * Construct a packed mode value.
 *
 * Mirrors the inline `ghostty_mode_new(value, ansi)` from `modes.h`. Replicated
 * in TS because the C function is `static inline` and not exported by the WASM.
 */
export function vtMode(value: number, ansi: boolean): VtMode {
  return (value & 0x7fff) | (ansi ? 0x8000 : 0);
}

/** Extract the numeric mode value. Mirrors `ghostty_mode_value`. */
export function vtModeValue(mode: VtMode): number {
  return mode & 0x7fff;
}

/** Check whether a mode is an ANSI mode. Mirrors `ghostty_mode_ansi`. */
export function vtModeIsAnsi(mode: VtMode): boolean {
  return (mode & 0x8000) !== 0;
}

/**
 * Named ANSI / DEC private modes that are commonly read by browser-terminal.
 *
 * Each value is computed via {@link vtMode} and matches the corresponding
 * `GHOSTTY_MODE_*` macro in `modes.h`.
 */
export const VtModes = {
  /** ANSI mode 4 — insert. */
  INSERT: GHOSTTY_MODE_INSERT,

  /** DEC private mode 1 — DECCKM (cursor key application). */
  DECCKM: GHOSTTY_MODE_CURSOR_KEYS,
  /** DEC private mode 25 — DECTCEM (cursor visible). */
  CURSOR_VISIBLE: GHOSTTY_MODE_CURSOR_VISIBLE,
  /** DEC private mode 1000 — normal mouse tracking. */
  MOUSE_NORMAL: GHOSTTY_MODE_MOUSE_EVENT_NORMAL,
  /** DEC private mode 1002 — button-event mouse tracking. */
  MOUSE_BUTTON: GHOSTTY_MODE_MOUSE_EVENT_BUTTON,
  /** DEC private mode 1003 — any-event mouse tracking. */
  MOUSE_ANY: GHOSTTY_MODE_MOUSE_EVENT_ANY,
  /** DEC private mode 1004 — focus in/out events. */
  FOCUS_EVENT: GHOSTTY_MODE_FOCUS_EVENT,
  /** DEC private mode 1006 — SGR mouse format. */
  MOUSE_SGR: GHOSTTY_MODE_MOUSE_FORMAT_SGR,
  /** DEC private mode 1007 — alternate scroll: the wheel sends cursor keys on the alternate screen. */
  ALTERNATE_SCROLL: GHOSTTY_MODE_MOUSE_ALTERNATE_SCROLL,
  /** DEC private mode 1047 — alternate screen (legacy). */
  ALT_SCREEN: GHOSTTY_MODE_ALT_SCREEN,
  /** DEC private mode 1049 — alt screen + save cursor + clear. */
  ALT_SCREEN_SAVE: GHOSTTY_MODE_ALT_SCREEN_SAVE_CURSOR_CLEAR_ENTER,
  /** DEC private mode 2004 — bracketed paste. */
  BRACKETED_PASTE: GHOSTTY_MODE_BRACKETED_PASTE,
  /** DEC private mode 2026 — synchronized output. */
  SYNC_OUTPUT: GHOSTTY_MODE_SYNCHRONIZED_OUTPUT,
  /** DEC private mode 2027 — grapheme clustering: text measured by grapheme cluster (`graphemeWidthMethod`). */
  GRAPHEME_CLUSTER: GHOSTTY_MODE_GRAPHEME_CLUSTER,
  /** DEC private mode 9001. The encoder still requires explicit KeyEncoderOption.WIN32_INPUT. */
  WIN32_INPUT: GHOSTTY_MODE_WIN32_INPUT,
} as const;

// =============================================================================
// Style — style.h
// =============================================================================

/** Style color tag: `NONE`, `PALETTE`, `RGB` (`style.h`). Generated from the release's manifest (`GhosttyStyleColorTag`, wasm/abi.ts). */
export const StyleColorTag = GhosttyStyleColorTag;
export type StyleColorTag = GhosttyStyleColorTag;

/** Style color (tagged union). Mirrors `GhosttyStyleColor` from `style.h`. */
export type StyleColor =
  | { tag: typeof StyleColorTag.NONE }
  | { tag: typeof StyleColorTag.PALETTE; palette: ColorPaletteIndex }
  | { tag: typeof StyleColorTag.RGB; rgb: RGB };

/**
 * Resolved cell style.
 *
 * Mirrors `GhosttyStyle` from `style.h`. The `underline` field uses the same
 * values as `GhosttySgrUnderline` from `sgr.h`.
 */
export interface Style {
  fgColor: StyleColor;
  bgColor: StyleColor;
  underlineColor: StyleColor;
  bold: boolean;
  italic: boolean;
  faint: boolean;
  blink: boolean;
  inverse: boolean;
  invisible: boolean;
  strikethrough: boolean;
  overline: boolean;
  underline: number;
}

/**
 * A flat boolean bitmask over the {@link Style} flags, used by the canvas
 * renderer for fast per-cell flag checks. The bit positions match the legacy
 * upstream `CellFlags` enum so the renderer's flag tests don't need rewriting.
 *
 * VT_NOTE: this is a renderer-side convenience; it is not part of the C ABI.
 * Build it from {@link Style} via {@link styleToFlags}.
 */
export const CellFlags = {
  BOLD: 1 << 0,
  ITALIC: 1 << 1,
  UNDERLINE: 1 << 2,
  STRIKETHROUGH: 1 << 3,
  INVERSE: 1 << 4,
  INVISIBLE: 1 << 5,
  BLINK: 1 << 6,
  FAINT: 1 << 7,
} as const;
export type CellFlags = number;

export function styleToFlags(style: Style): number {
  let flags = 0;
  if (style.bold) flags |= CellFlags.BOLD;
  if (style.italic) flags |= CellFlags.ITALIC;
  if (style.underline > 0) flags |= CellFlags.UNDERLINE;
  if (style.strikethrough) flags |= CellFlags.STRIKETHROUGH;
  if (style.inverse) flags |= CellFlags.INVERSE;
  if (style.invisible) flags |= CellFlags.INVISIBLE;
  if (style.blink) flags |= CellFlags.BLINK;
  if (style.faint) flags |= CellFlags.FAINT;
  return flags;
}

// =============================================================================
// Screen — screen.h
// =============================================================================

/** Cell content classification (`screen.h`). Generated from the release's manifest (`GhosttyCellContentTag`, wasm/abi.ts). */
export const CellContentTag = GhosttyCellContentTag;
export type CellContentTag = GhosttyCellContentTag;

/** Cell width: `NARROW`, `WIDE`, `SPACER_TAIL`, `SPACER_HEAD` (`screen.h`). Generated from the release's manifest (`GhosttyCellWide`, wasm/abi.ts). */
export const CellWide = GhosttyCellWide;
export type CellWide = GhosttyCellWide;

// =============================================================================
// Render State — render.h
// =============================================================================

/**
 * Render-state dirty kind (`GhosttyRenderStateDirty`, `render.h`). The C enumerator for "not dirty" is
 * `GHOSTTY_RENDER_STATE_DIRTY_FALSE`; this package has always called it `NONE`.
 */
export const RenderStateDirty = {
  NONE: GhosttyRenderStateDirty.FALSE,
  PARTIAL: GhosttyRenderStateDirty.PARTIAL,
  FULL: GhosttyRenderStateDirty.FULL,
} as const;
export type RenderStateDirty = GhosttyRenderStateDirty;

/** Cursor visual style: `BAR`, `BLOCK`, `UNDERLINE`, `BLOCK_HOLLOW` (`types.h`, one cursor style enum since 1.0). Generated from the release's manifest (`GhosttyCursorStyle`, wasm/abi.ts). */
export const CursorVisualStyle = GhosttyCursorStyle;
export type CursorVisualStyle = GhosttyCursorStyle;

/**
 * Effective render-state colors snapshot.
 *
 * Mirrors `GhosttyRenderStateColors` from `render.h`. Filled by
 * `ghostty_render_state_colors_get`. The palette is a flat `RGB[256]` indexed
 * 0–255.
 */
export interface RenderStateColors {
  background: RGB;
  foreground: RGB;
  /** Only valid when `cursorHasValue` is true. */
  cursor: RGB;
  cursorHasValue: boolean;
  palette: RGB[]; // length 256
}

/**
 * Cursor data derived from a render-state snapshot.
 *
 * Built from the keyed reads:
 * - `GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_HAS_VALUE`
 * - `GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_X`
 * - `GHOSTTY_RENDER_STATE_DATA_CURSOR_VIEWPORT_Y`
 * - `GHOSTTY_RENDER_STATE_DATA_CURSOR_VISIBLE`
 * - `GHOSTTY_RENDER_STATE_DATA_CURSOR_BLINKING`
 * - `GHOSTTY_RENDER_STATE_DATA_CURSOR_VISUAL_STYLE`
 *
 * (See `render.h` for the full set of cursor data kinds.)
 */
export interface RenderStateCursor {
  /** Whether the cursor sits inside the viewport — if false, x/y are undefined. */
  hasValue: boolean;
  /** Cursor column (0-indexed) within the viewport. */
  x: number;
  /** Cursor row (0-indexed) within the viewport. */
  y: number;
  visible: boolean;
  blinking: boolean;
  visualStyle: CursorVisualStyle;
}

// =============================================================================
// Render Cell — derived from render-state row cells API
// =============================================================================

/**
 * A flattened per-cell snapshot used by the canvas renderer.
 *
 * This is NOT a 1:1 mirror of any C struct — it's a JS-side convenience that
 * pre-resolves what the renderer needs into one object. Each field is built
 * from a specific row-cells data kind:
 *
 * | Field          | Source                                                      |
 * |----------------|-------------------------------------------------------------|
 * | `codepoint`    | `ghostty_cell_get(rawCell, GHOSTTY_CELL_DATA_CODEPOINT)`    |
 * | `width`        | `ghostty_cell_get(rawCell, GHOSTTY_CELL_DATA_WIDE)`         |
 * | `fg`           | `GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR` (resolved)   |
 * | `bg`           | `GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR` (resolved)   |
 * | `flags`        | `GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE` → bit-packed    |
 * | `hyperlinkId`  | 1 if cell has a hyperlink, else 0 (uri lookup is on-demand) |
 * | `graphemeLen`  | `GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_LEN` minus 1 |
 *
 * VT_NOTE: hyperlinkId is intentionally a 0/1 flag in this port. Stable
 * unique-per-URI ids would require either a JS-side intern table or an ABI
 * extension. We don't have either yet, and the renderer's hover-grouping
 * degrades to "all hyperlinked cells highlight together" for now.
 */
export interface RenderCell {
  /** Primary Unicode codepoint, 0 if the cell has no text. */
  codepoint: number;
  /** Foreground color (default-resolved) or `null` if the cell wants the terminal default. */
  fg: RGB | null;
  /** Background color (default-resolved) or `null` if the cell wants the terminal default. */
  bg: RGB | null;
  /** Bit-packed style flags ({@link CellFlags}). */
  flags: number;
  /** Cell width: 0=spacer, 1=narrow, 2=wide. */
  width: number;
  /** 0 = no hyperlink, non-zero = has hyperlink. See VT_NOTE on this type. */
  hyperlinkId: number;
  /** Extra grapheme codepoints beyond the base codepoint. */
  graphemeLen: number;
}

// =============================================================================
// Key — key/event.h + key/encoder.h
// =============================================================================

/** Key action: `RELEASE`, `PRESS`, `REPEAT` (`key/event.h`). Generated from the release's manifest (`GhosttyKeyAction`, wasm/abi.ts). */
export const KeyAction = GhosttyKeyAction;
export type KeyAction = GhosttyKeyAction;

/** Modifier mask (`GhosttyMods`, uint16_t): the `GHOSTTY_MODS_*` bits of `key/event.h`. */
export const Mods = {
  NONE: 0,
  SHIFT: GHOSTTY_MODS_SHIFT,
  CTRL: GHOSTTY_MODS_CTRL,
  ALT: GHOSTTY_MODS_ALT,
  SUPER: GHOSTTY_MODS_SUPER,
  CAPS_LOCK: GHOSTTY_MODS_CAPS_LOCK,
  NUM_LOCK: GHOSTTY_MODS_NUM_LOCK,
  SHIFT_SIDE: GHOSTTY_MODS_SHIFT_SIDE,
  CTRL_SIDE: GHOSTTY_MODS_CTRL_SIDE,
  ALT_SIDE: GHOSTTY_MODS_ALT_SIDE,
  SUPER_SIDE: GHOSTTY_MODS_SUPER_SIDE,
} as const;
export type Mods = number;

/** Physical key code (`key/event.h`), named as the W3C UI Events `code` values a browser `KeyboardEvent` carries. Generated from the release's manifest (`GhosttyKey`, wasm/abi.ts). */
export const Key = GhosttyKey;
export type Key = GhosttyKey;

/** Key encoder option (`key/encoder.h`). Generated from the release's manifest (`GhosttyKeyEncoderOption`, wasm/abi.ts). */
export const KeyEncoderOption = GhosttyKeyEncoderOption;
export type KeyEncoderOption = GhosttyKeyEncoderOption;

/** Kitty keyboard protocol flags (`GhosttyKittyKeyFlags`): the `GHOSTTY_KITTY_KEY_*` bits of `key/encoder.h`. */
export const KittyKeyFlags = {
  DISABLED: GHOSTTY_KITTY_KEY_DISABLED,
  DISAMBIGUATE: GHOSTTY_KITTY_KEY_DISAMBIGUATE,
  REPORT_EVENTS: GHOSTTY_KITTY_KEY_REPORT_EVENTS,
  REPORT_ALTERNATES: GHOSTTY_KITTY_KEY_REPORT_ALTERNATES,
  REPORT_ALL: GHOSTTY_KITTY_KEY_REPORT_ALL,
  REPORT_ASSOCIATED: GHOSTTY_KITTY_KEY_REPORT_ASSOCIATED,
  ALL: GHOSTTY_KITTY_KEY_ALL,
} as const;
export type KittyKeyFlags = number;

/**
 * Key event input shape passed to `KeyEncoder.encode()`.
 *
 * This is a JS-friendly surface; the underlying `GhosttyKeyEvent` opaque
 * handle is owned by `KeyEncoder.encode()` for the duration of one call.
 *
 * Field-by-field this maps to the setters in `key/event.h`.
 */
export interface KeyEvent {
  action: KeyAction;
  key: Key;
  mods: Mods;
  consumedMods?: Mods;
  composing?: boolean;
  utf8?: string;
  unshiftedCodepoint?: number;
}

// =============================================================================
// Link detection — JS-side abstractions used by providers (NOT mirrors)
// =============================================================================

/** Coordinate in the absolute terminal buffer (scrollback + viewport). */
export interface IBufferCellPosition {
  /** Column. */
  x: number;
  /** Absolute row (0 = oldest scrollback). */
  y: number;
}

/** Range across the absolute buffer. May span multiple lines. */
export interface IBufferRange {
  start: IBufferCellPosition;
  end: IBufferCellPosition;
}

/** A detected link surfaced to the consumer for click handling. */
export interface ILink {
  text: string;
  range: IBufferRange;
  activate(event: MouseEvent): void;
  hover?(isHovered: boolean): void;
  dispose?(): void;
}

/** Provider that emits links for a given row. */
export interface ILinkProvider {
  provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void;
  dispose?(): void;
}

// =============================================================================
// Disposable / Event — JS conventions, not C ABI
// =============================================================================

export type IEvent<T> = (listener: (data: T) => void) => IDisposable;

export interface IDisposable {
  dispose(): void;
}


// =============================================================================
// Legacy packed cell shape — for the canvas renderer's hot path
// =============================================================================

/**
 * Compact, packed-RGB cell shape used by the canvas renderer.
 *
 * VT_NOTE: this is NOT a 1:1 mirror of any C struct. It is a JS-side
 * convenience type that pre-resolves what the renderer needs into a flat
 * object with primitive fields — fast iteration, no allocations per cell.
 *
 * Each instance is built from a {@link RenderCell} via {@link toGhosttyCell}.
 * The renderer reads `fg_r/fg_g/fg_b` etc. directly because per-pixel
 * tight loops can't afford a per-cell `cell.fg.r` indirection.
 */
export interface GhosttyCell {
  /** First Unicode codepoint of the cell's grapheme. 0 = empty. */
  codepoint: number;
  fg_r: number;
  fg_g: number;
  fg_b: number;
  bg_r: number;
  bg_g: number;
  bg_b: number;
  /** {@link CellFlags} bitmask. */
  flags: number;
  /** 0 = spacer, 1 = narrow, 2 = wide. */
  width: number;
  /** 0 = no hyperlink. See VT_NOTE on {@link RenderCell} for current semantics. */
  hyperlink_id: number;
  /** Number of additional grapheme codepoints beyond `codepoint`. */
  grapheme_len: number;
}

/**
 * Convert a {@link RenderCell} into the legacy packed-RGB {@link GhosttyCell} shape.
 *
 * `null` `fg` / `bg` from the WASM render state mean "no explicit color, use the
 * terminal default". Those defaults live on the `Terminal` (set via
 * `setForegroundColor` / `setBackgroundColor` and read back via `getColors()`)
 * and must be threaded in here — otherwise we'd have to invent a fallback,
 * which is theme-incorrect on anything but the legacy dark palette.
 *
 * @param cell - The render-state cell to convert.
 * @param defaultFg - Theme foreground (`Terminal.getColors().foreground`).
 * @param defaultBg - Theme background (`Terminal.getColors().background`).
 */
export function toGhosttyCell(cell: RenderCell, defaultFg: RGB, defaultBg: RGB): GhosttyCell {
  const fg = cell.fg ?? defaultFg;
  const bg = cell.bg ?? defaultBg;
  return {
    codepoint: cell.codepoint,
    fg_r: fg.r,
    fg_g: fg.g,
    fg_b: fg.b,
    bg_r: bg.r,
    bg_g: bg.g,
    bg_b: bg.b,
    flags: cell.flags,
    width: cell.width,
    hyperlink_id: cell.hyperlinkId,
    grapheme_len: cell.graphemeLen,
  };
}
