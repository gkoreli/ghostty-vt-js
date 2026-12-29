import { terminalMemory, type ScreenMemory, type TerminalMemory } from "../domain/memory.ts";
import * as GhosttyTerminalData from "./abi/GhosttyTerminalData.ts";
import { GhosttyTerminalMemoryUsageLayout, type GhosttyExports } from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { readU8, readU64, writeU32 } from "./memory.ts";
import { check } from "./result.ts";

/** terminal.h: MEMORY_USAGE scans all pages. Sample only between phases, outside the write loop. */
export function readTerminalMemory(ex: GhosttyExports, handle: number): TerminalMemory {
  const struct = GhosttyTerminalMemoryUsageLayout;
  const size = struct.size;
  return withMemory(ex, size, ptr => {
    writeU32(ex.memory, ptr + struct.offset.size, size);
    check("ghostty_terminal_get(MEMORY_USAGE)", ex.ghostty_terminal_get(handle, GhosttyTerminalData.MEMORY_USAGE, ptr));
    const count = (field: keyof typeof struct.offset) => Number(readU64(ex.memory, ptr + struct.offset[field]));
    const screen = (name: "primary" | "alternate"): ScreenMemory => ({
      pages: count(`${name}_pages`),
      residentBytes: count(`${name}_resident_bytes`),
      reservedBytes: count(`${name}_virtual_bytes`),
      compressedPages: count(`${name}_compressed_pages`),
      compressedBytes: count(`${name}_compressed_bytes`),
      imageBytes: count(`${name}_image_bytes`),
    });
    return terminalMemory(screen("primary"), screen("alternate"), readU8(ex.memory, ptr + struct.offset.compression_supported) !== 0);
  });
}
