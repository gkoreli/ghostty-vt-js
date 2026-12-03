/**
 * What a terminal tells a program about itself: its size, its color scheme and its device attributes.
 *
 * The engine encodes every answer. XTWINOPS size queries (`CSI 14/16/18/19 t`) and the first in-band size report when
 * a program sets mode 2048 call the SIZE effect, and `CSI ? 996 n` calls the COLOR_SCHEME effect
 * ({@link installEffects}). After that the engine sends mode 2048's report itself whenever the terminal is resized,
 * from the cell pixels `ghostty_terminal_resize` gave it (`terminal.h`).
 */

import { GHOSTTY_DA_CONFORMANCE_VT220, GHOSTTY_DA_DEVICE_TYPE_VT220 } from "../../wasm/abi.ts";
import { offsetOf, writeU16, writeU32 } from "../../wasm/memory.ts";
import type { RGB } from "../types.ts";

/** A terminal's size as a report gives it (`GhosttySizeReportSize`, `size_report.h`): the grid, and one cell in pixels. */
export interface TerminalSizeReport {
  rows: number;
  columns: number;
  /** One cell's width in device pixels. */
  cellWidth: number;
  /** One cell's height in device pixels. */
  cellHeight: number;
}

/** Whether a terminal is dark or light, as `CSI ? 996 n` reports it (`ESC [ ? 997 ; 1 n` dark, `2 n` light). */
export type ColorScheme = "dark" | "light";

/** Fill a `GhosttySizeReportSize` at `pointer`. */
export function writeSizeReportSize(memory: WebAssembly.Memory, pointer: number, size: TerminalSizeReport): void {
  writeU16(memory, pointer + offsetOf("GhosttySizeReportSize", "rows"), size.rows);
  writeU16(memory, pointer + offsetOf("GhosttySizeReportSize", "columns"), size.columns);
  writeU32(memory, pointer + offsetOf("GhosttySizeReportSize", "cell_width"), size.cellWidth);
  writeU32(memory, pointer + offsetOf("GhosttySizeReportSize", "cell_height"), size.cellHeight);
}

/**
 * Fill a `GhosttyDeviceAttributes` at `pointer` (zeroed by the engine) as a VT220 with `features` (`GHOSTTY_DA_FEATURE_*`):
 * DA1 answers `CSI ? 62 ; <features> c`, DA2 `CSI > 1 ; 0 ; 0 c` and DA3 unit 0, the engine's defaults but for the features.
 */
export function writeDeviceAttributes(memory: WebAssembly.Memory, pointer: number, features: readonly number[]): void {
  const primary = pointer + offsetOf("GhosttyDeviceAttributes", "primary");
  writeU16(memory, primary + offsetOf("GhosttyDeviceAttributesPrimary", "conformance_level"), GHOSTTY_DA_CONFORMANCE_VT220);
  const list = primary + offsetOf("GhosttyDeviceAttributesPrimary", "features");
  features.forEach((feature, i) => writeU16(memory, list + i * 2, feature));
  writeU32(memory, primary + offsetOf("GhosttyDeviceAttributesPrimary", "num_features"), features.length);
  const secondary = pointer + offsetOf("GhosttyDeviceAttributes", "secondary");
  writeU16(memory, secondary + offsetOf("GhosttyDeviceAttributesSecondary", "device_type"), GHOSTTY_DA_DEVICE_TYPE_VT220);
}

/** A background's scheme: dark below half of WCAG relative luminance, light from there. */
export function colorSchemeOf(background: RGB): ColorScheme {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(background.r) + 0.7152 * linear(background.g) + 0.0722 * linear(background.b);
  return luminance < 0.5 ? "dark" : "light";
}
