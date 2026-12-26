import { terminalMemory, type ScreenMemory, type TerminalMemory } from "../domain/memory.ts";
import { GhosttyTerminalData, type GhosttyExports } from "./abi.ts";
import { withMemory } from "./conventions.ts";
import { offsetOf, readU8, readU64, sizeOf, writeU32, type FieldName } from "./memory.ts";
import { check } from "./result.ts";

/** terminal.h: MEMORY_USAGE scans all pages. Sample only between phases, outside the write loop. */
export function readTerminalMemory(ex: GhosttyExports, handle: number): TerminalMemory {
  const struct = "GhosttyTerminalMemoryUsage";
  const size = sizeOf(struct);
  return withMemory(ex, size, ptr => {
    writeU32(ex.memory, ptr + offsetOf(struct, "size"), size);
    check("ghostty_terminal_get(MEMORY_USAGE)", ex.ghostty_terminal_get(handle, GhosttyTerminalData.MEMORY_USAGE, ptr));
    const count = (field: FieldName<typeof struct>) => Number(readU64(ex.memory, ptr + offsetOf(struct, field)));
    const screen = (name: "primary" | "alternate"): ScreenMemory => ({
      pages: count(`${name}_pages`),
      residentBytes: count(`${name}_resident_bytes`),
      reservedBytes: count(`${name}_virtual_bytes`),
      compressedPages: count(`${name}_compressed_pages`),
      compressedBytes: count(`${name}_compressed_bytes`),
      imageBytes: count(`${name}_image_bytes`),
    });
    return terminalMemory(screen("primary"), screen("alternate"), readU8(ex.memory, ptr + offsetOf(struct, "compression_supported")) !== 0);
  });
}
