/**
 * What a terminal tells a program about itself: its size, its color scheme and its device attributes.
 *
 * The engine encodes every answer. XTWINOPS size queries (`CSI 14/16/18/19 t`) and the first in-band size report when
 * a program sets mode 2048 call the SIZE effect, and `CSI ? 996 n` calls the COLOR_SCHEME effect
 * ({@link installEffects}). After that the engine sends mode 2048's report itself whenever the terminal is resized,
 * from the cell pixels `ghostty_terminal_resize` gave it (`terminal.h`).
 */

import {
  GhosttyDeviceAttributesLayout,
  GhosttyDeviceAttributesPrimaryLayout,
  GhosttyDeviceAttributesSecondaryLayout,
  GhosttySizeReportSizeLayout,
  GHOSTTY_DA_CONFORMANCE_VT220,
  GHOSTTY_DA_DEVICE_TYPE_VT220,
} from "../../wasm/abi.ts";
import { writeU16, writeU32 } from "../../wasm/memory.ts";

/** A terminal's size as a report gives it (`GhosttySizeReportSize`, `size_report.h`): the grid, and one cell in pixels. */
export interface TerminalSizeReport {
  rows: number;
  columns: number;
  /** One cell's width in device pixels. */
  cellWidth: number;
  /** One cell's height in device pixels. */
  cellHeight: number;
}

/** Fill a `GhosttySizeReportSize` at `pointer`. */
export function writeSizeReportSize(memory: WebAssembly.Memory, pointer: number, size: TerminalSizeReport): void {
  writeU16(memory, pointer + GhosttySizeReportSizeLayout.offset.rows, size.rows);
  writeU16(memory, pointer + GhosttySizeReportSizeLayout.offset.columns, size.columns);
  writeU32(memory, pointer + GhosttySizeReportSizeLayout.offset.cell_width, size.cellWidth);
  writeU32(memory, pointer + GhosttySizeReportSizeLayout.offset.cell_height, size.cellHeight);
}

/**
 * Fill a `GhosttyDeviceAttributes` at `pointer` (zeroed by the engine) as a VT220 with `features` (`GHOSTTY_DA_FEATURE_*`):
 * DA1 answers `CSI ? 62 ; <features> c`, DA2 `CSI > 1 ; 0 ; 0 c` and DA3 unit 0, the engine's defaults but for the features.
 */
export function writeDeviceAttributes(memory: WebAssembly.Memory, pointer: number, features: readonly number[]): void {
  const primary = pointer + GhosttyDeviceAttributesLayout.offset.primary;
  writeU16(memory, primary + GhosttyDeviceAttributesPrimaryLayout.offset.conformance_level, GHOSTTY_DA_CONFORMANCE_VT220);
  const list = primary + GhosttyDeviceAttributesPrimaryLayout.offset.features;
  features.forEach((feature, i) => writeU16(memory, list + i * 2, feature));
  writeU32(memory, primary + GhosttyDeviceAttributesPrimaryLayout.offset.num_features, features.length);
  const secondary = pointer + GhosttyDeviceAttributesLayout.offset.secondary;
  writeU16(memory, secondary + GhosttyDeviceAttributesSecondaryLayout.offset.device_type, GHOSTTY_DA_DEVICE_TYPE_VT220);
}
