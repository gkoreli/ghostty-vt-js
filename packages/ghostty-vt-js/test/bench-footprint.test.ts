import { expect, test } from "bun:test";
import { terminalMemory } from "../scripts/bench-footprint.ts";
import { Ghostty } from "../src/browser-terminal/ghostty.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";
import { GhosttyTerminalCompressionMode, GhosttyTerminalCompressionResult } from "../src/wasm/abi.ts";
import { getScalar } from "../src/wasm/conventions.ts";

test("footprint separates primary history, alternate pages and compression support", async () => {
  const engine = Ghostty.fromInstance(await instantiateEmulator());
  const ex = engine.exports;
  const terminal = engine.createTerminal({ cols: 120, rows: 32, maxScrollback: 1000 });
  const sample = () => terminalMemory(ex, terminal.handle);
  try {
    const initial = sample();
    expect(initial.primary.residentBytes).toBeGreaterThan(0);
    expect(initial.alternate).toEqual({
      pages: 0, residentBytes: 0, reservedBytes: 0, compressedPages: 0, compressedBytes: 0, imageBytes: 0,
    });

    terminal.write("history\r\n".repeat(2048));
    const history = sample();
    expect(history.primary.pages).toBeGreaterThan(initial.primary.pages);
    expect(history.primary.residentBytes).toBeGreaterThan(initial.primary.residentBytes);
    expect(history.primary.reservedBytes).toBeGreaterThanOrEqual(history.primary.residentBytes);
    expect(history.alternate).toEqual(initial.alternate);

    terminal.write("\x1b[?1049h");
    const switched = sample();
    expect(switched.primary).toEqual(history.primary);
    expect(switched.alternate.residentBytes).toBeGreaterThan(0);
    terminal.write("\x1b[?1049l");

    const result = getScalar(ex, "ghostty_terminal_compress", "u32", ptr =>
      ex.ghostty_terminal_compress(terminal.handle, GhosttyTerminalCompressionMode.INCREMENTAL, ptr));
    expect(history.compressionSupported).toBe(result !== GhosttyTerminalCompressionResult.UNSUPPORTED);
    if (!history.compressionSupported) {
      const { primary } = sample();
      expect(primary.compressedPages).toBe(0);
      expect(primary.compressedBytes).toBe(0);
    }
  } finally {
    terminal.dispose();
  }
});
