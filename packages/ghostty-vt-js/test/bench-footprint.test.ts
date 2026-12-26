import { expect, test } from "bun:test";
import { loadEngine } from "../src/headless/index.ts";
import { TerminalSessionHost } from "../src/server/index.ts";
import { terminalMemory } from "../src/domain/memory.ts";
import { readTerminalMemory } from "../src/wasm/terminal-memory.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";
import { GhosttyTerminalCompressionMode, GhosttyTerminalCompressionResult } from "../src/wasm/abi.ts";
import { getScalar } from "../src/wasm/conventions.ts";

test("footprint separates primary history, alternate pages and compression support", async () => {
  const engine = Ghostty.fromInstance(await instantiateEmulator());
  const ex = engine.exports;
  const terminal = engine.createTerminal({ cols: 120, rows: 32, maxScrollback: 1000 });
  const sample = () => readTerminalMemory(ex, terminal.handle);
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

test("one native memory value counts images once and excludes spare capacity", () => {
  const screen = { pages: 2, residentBytes: 200, reservedBytes: 800, compressedPages: 1, compressedBytes: 40, imageBytes: 5 };
  const value = terminalMemory(screen, { ...screen, residentBytes: 300, imageBytes: 10 }, true);
  expect(value.totalBytes).toBe(515);
});

test("a headless terminal and session mirror report their own memory only when asked", async () => {
  const engine = await loadEngine();
  const terminal = engine.createTerminal({ columns: 120, rows: 32, scrollback: 1000 });
  const host = await TerminalSessionHost.create({
    engine, initialGeometry: { cols: 120, rows: 32 }, sessionId: "test",
    pty: { write() {}, resize() {}, kill() {} },
  });
  try {
    const before = terminal.memoryUsage();
    expect(before).toEqual(host.memoryUsage());
    const rows = "log\r\n".repeat(2000);
    terminal.write(rows);
    expect(host.memoryUsage()).toEqual(before);
    host.ingest(rows);
    const full = terminal.memoryUsage();
    expect(full).toEqual(host.memoryUsage());
    expect(full.totalBytes).toBeGreaterThan(before.totalBytes);
    terminal.setScrollbackBytes(0);
    expect(terminal.memoryUsage().totalBytes).toBeLessThan(full.totalBytes);
    expect(host.memoryUsage()).toEqual(full);
    host.setMirrorScrollbackBytes(0);
    expect(terminal.memoryUsage()).toEqual(host.memoryUsage());
    terminal.reset();
    expect(terminal.memoryUsage()).toEqual(before);
  } finally {
    host.dispose();
    terminal.dispose();
  }
  expect(() => terminal.memoryUsage()).toThrow(/disposed/);
  expect(() => host.memoryUsage()).toThrow(/disposed/);
});
