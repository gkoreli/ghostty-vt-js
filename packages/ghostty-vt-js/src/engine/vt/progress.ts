/**
 * The PROGRESS_REPORT effect's `GhosttyTerminalProgressReport` (`terminal.h`) as a value (`domain/progress.ts`): the
 * engine parses OSC 9;4 (`src/terminal/osc/parsers/osc9.zig`) and gives a state, and -1 when the program gave no value.
 */

import { GhosttyTerminalProgressReportLayout, GhosttyTerminalProgressState } from "../../wasm/abi.ts";
import { readU8, readU32 } from "../../wasm/memory.ts";
import type { ProgressState, TerminalProgress } from "../../domain/progress.ts";

const stateNames = new Map<number, ProgressState>(
  Object.entries(GhosttyTerminalProgressState).map(([name, value]) => [value, name.toLowerCase() as ProgressState]),
);

/** Read the `GhosttyTerminalProgressReport` at `pointer`; null for a state this module doesn't know. */
export function readProgressReport(memory: WebAssembly.Memory, pointer: number): TerminalProgress | null {
  const state = stateNames.get(readU32(memory, pointer + GhosttyTerminalProgressReportLayout.offset.state));
  if (!state) return null;
  const progress = (readU8(memory, pointer + GhosttyTerminalProgressReportLayout.offset.progress) << 24) >> 24;
  return { state, value: progress < 0 ? null : progress };
}
