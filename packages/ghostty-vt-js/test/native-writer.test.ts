import { expect, test } from "bun:test";
import { CommandOutputTail } from "../src/domain/command-output.ts";
import { loadEngine } from "../src/headless/index.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { GhosttyWriterLayout, GhosttyResult, GhosttyTerminalOption, LIBRARY_VERSION } from "../src/wasm/abi.ts";
import { instantiateModule } from "../src/wasm/compile.ts";
import { readOutput, withMemory } from "../src/wasm/conventions.ts";
import { readU32 } from "../src/wasm/memory.ts";
import { decodeSnapshot } from "../src/wasm/snapshot.ts";
import { writeTo } from "../src/wasm/writer.ts";

test("streamed snapshots match fixed buffers byte for byte and resume a split character", async () => {
  const engine = await loadEngine();
  const { exports: ex } = await instantiateModule(engine.module);
  let passes = 0;
  const terminal = new HeadlessTerminal(Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_snapshot_encode(...args) { passes++; return ex.ghostty_snapshot_encode(...args); },
  } }));
  const restored = engine.createTerminal();
  try {
    terminal.write("\x1b[1;35mstyled e\u0301 漢字\x1b[0m\r\n".repeat(4000));
    terminal.write(Uint8Array.of(0xf0, 0x9f));
    const bytes = terminal.snapshot();
    expect(bytes.length).toBeGreaterThan(65536);
    expect(passes).toBe(1);
    const fixed = readOutput(ex, "ghostty_snapshot_encode_buf", (ptr, len, written) =>
      ex.ghostty_snapshot_encode_buf(terminal.vt.handle, ptr, len, written), bytes.length);
    expect(Buffer.from(fixed).equals(bytes)).toBe(true);
    restored.restore(bytes);
    for (const t of [terminal, restored]) t.write(Uint8Array.of(0x98, 0x80, 33));
    expect(restored.screen()).toEqual(terminal.screen());
    expect(restored.screen().lines.at(-1)?.text).toBe("😀!");
  } finally { terminal.dispose(); restored.dispose(); }
});

test("a writer refuses a failed sink, releases it, then serves a healthy caller even after growth", async () => {
  const { exports: ex } = await instantiateModule((await loadEngine()).module);
  const produce = (writer: number) => {
    const slot = readU32(ex.memory, writer + GhosttyWriterLayout.offset.write);
    const write = ex.__indirect_function_table.get(slot) as (user: number, ptr: number, len: number) => number;
    ex.memory.grow(1);
    const value = ex.ghostty_version();
    return write(0, value, LIBRARY_VERSION.length) ? GhosttyResult.SUCCESS : GhosttyResult.IO_ERROR;
  };
  expect(() => writeTo(ex, "test", produce, () => { throw new Error("reader"); })).toThrow(/IO_ERROR/);
  const slots = ex.__indirect_function_table.length;
  const results: string[] = [];
  for (let i = 0; i < 3; i++) writeTo(ex, "test", produce, bytes => results.push(new TextDecoder().decode(bytes)));
  expect(results).toEqual(Array(3).fill(LIBRARY_VERSION));
  expect(ex.__indirect_function_table.length).toBe(slots);
});

test("a decoder cannot leak a completed terminal on a failed consumed-byte read", async () => {
  const t = (await loadEngine()).createTerminal();
  try {
    const bytes = t.snapshot();
    const ex = t.vt._ghostty.exports;
    let freed = 0;
    withMemory(ex, bytes.length, ptr => {
      const borrowed = new Uint8Array(ex.memory.buffer, ptr, bytes.length);
      borrowed.set(bytes);
      expect(() => decodeSnapshot({
        ...ex,
        ghostty_wasm_alloc(size) { ex.memory.grow(1); return ex.ghostty_wasm_alloc(size); },
        ghostty_snapshot_decoder_get() { return GhosttyResult.INVALID_VALUE; },
        ghostty_terminal_free(handle) { freed++; ex.ghostty_terminal_free(handle); },
      }, borrowed)).toThrow(/SOURCE_OFFSET/);
    });
    expect(freed).toBe(1);
    t.write("still alive");
    expect(t.screen().lines[0].text).toBe("still alive");
  } finally { t.dispose(); }
});

test("a decoded terminal is freed when reading its geometry runs out of memory", async () => {
  const t = (await loadEngine()).createTerminal();
  try {
    const bytes = t.snapshot();
    const ex = t.vt._ghostty.exports;
    let decoded = false;
    let freed = 0;
    const ghostty = Ghostty.fromInstance({ exports: {
      ...ex,
      ghostty_snapshot_decoder_get(...args) {
        const result = ex.ghostty_snapshot_decoder_get(...args);
        decoded = true;
        return result;
      },
      ghostty_wasm_alloc(size) { return decoded ? 0 : ex.ghostty_wasm_alloc(size); },
      ghostty_terminal_free(handle) { freed++; ex.ghostty_terminal_free(handle); },
    } });
    expect(() => ghostty.restoreTerminal(bytes)).toThrow(/OUT_OF_MEMORY/);
    expect(freed).toBe(1);
  } finally { t.dispose(); }
});

test("failed replacement frees the candidate and keeps the original terminal and listeners", async () => {
  const { exports: ex } = await instantiateModule((await loadEngine()).module);
  const freed: number[] = [];
  let fail: "decoder" | "setup" | "effects" | "resize" | undefined;
  let decodersFreed = 0;
  const ghostty = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_snapshot_decoder_set(...args) {
      return fail === "decoder" ? GhosttyResult.INVALID_VALUE : ex.ghostty_snapshot_decoder_set(...args);
    },
    ghostty_snapshot_decoder_free(decoder) {
      decodersFreed++;
      ex.ghostty_snapshot_decoder_free(decoder);
    },
    ghostty_terminal_set(handle, option, value) {
      if (value && ((fail === "setup" && option === GhosttyTerminalOption.TITLE_REPORT)
        || (fail === "effects" && option === GhosttyTerminalOption.TITLE_CHANGED))) return GhosttyResult.INVALID_VALUE;
      return ex.ghostty_terminal_set(handle, option, value);
    },
    ghostty_terminal_resize(...args) {
      return fail === "resize" ? GhosttyResult.OUT_OF_MEMORY : ex.ghostty_terminal_resize(...args);
    },
    ghostty_terminal_free(handle) { freed.push(handle); ex.ghostty_terminal_free(handle); },
  } });
  const t = new HeadlessTerminal(ghostty);
  try {
    const original = t.vt.handle;
    const snapshot = t.snapshot();
    t.write("keep");
    const replies: string[] = [];
    t.onReply(bytes => replies.push(new TextDecoder().decode(bytes)));
    let endings = 0;
    t.onActivity(event => { if (event === "end") endings++; });
    const slots = ex.__indirect_function_table;
    const start = slots.length;
    for (const phase of ["decoder", "setup", "effects", "resize"] as const) {
      fail = phase;
      expect(() => t.restore(snapshot)).toThrow(/INVALID_VALUE|OUT_OF_MEMORY/);
      expect(t.vt.handle).toBe(original);
      expect(freed).not.toContain(original);
      expect(endings).toBe(0);
      for (let i = start; i < slots.length; i++) expect(slots.get(i)).toBeNull();
      t.write("\x1b[6n");
      expect(replies.pop()).toBe("\x1b[1;5R");
      expect(t.screen().lines[0]!.text).toBe("keep");
    }
    expect(decodersFreed).toBe(4);
    expect(freed).toHaveLength(3);
    fail = "setup";
    expect(() => new HeadlessTerminal(ghostty)).toThrow(/INVALID_VALUE/);
    expect(() => t.reset()).toThrow(/INVALID_VALUE/);
    expect(freed).toHaveLength(5);
    expect(t.vt.handle).toBe(original);
    fail = undefined;
    t.restore(snapshot);
    expect(endings).toBe(1);
    expect(freed).toContain(original);
    t.write("ok\x1b[6n");
    expect(replies).toEqual(["\x1b[1;3R"]);
  } finally { t.dispose(); }
});

test("formatted byte views agree with strings across formats, partial ranges, Unicode and history", async () => {
  const t = (await loadEngine()).createTerminal({ columns: 12, rows: 4, scrollback: 2000 });
  const encoder = new TextEncoder();
  try {
    t.write("e\u0301 \x1b[1;31m漢字🧑🏼‍💻\x1b[0m   \r\n".repeat(500) + "last");
    const full = t.formatBytes({ scrollback: Infinity });
    expect(full.byteLength).toBeGreaterThan(4096);
    const y = t.screen().top;
    for (const format of ["text", "ansi", "html"] as const) {
      for (const options of [
        { format },
        { format, scrollback: Infinity, unwrap: true, palette: false },
        { format, trim: false, range: { start: { x: 0, y }, end: { x: 5, y: y + 1 }, rectangle: true } },
        { format, range: { start: { x: 65536, y }, end: { x: 1, y }, rectangle: false } },
      ]) {
        const bytes = t.formatBytes(options);
        expect(Buffer.from(bytes).equals(encoder.encode(t.format(options)))).toBe(true);
        structuredClone(bytes, { transfer: [bytes.buffer] });
      }
    }
    expect(Buffer.from(full).equals(encoder.encode(t.format({ scrollback: Infinity })))).toBe(true);
    expect(() => t.formatBytes({ scrollback: NaN })).toThrow(RangeError);
    t.write("!");
    t.dispose();
    expect(new TextDecoder().decode(full)).toEndWith("last");
    expect(() => t.formatBytes()).toThrow(/disposed/);
  } finally { t.dispose(); }
});

test("UTF-8 formatting survives an arbitrary split, even inside a grapheme", async () => {
  const { exports: ex } = await instantiateModule((await loadEngine()).module);
  const source = "😀漢字e\u0301\n";
  const bytes = new TextEncoder().encode(source);
  const t = new HeadlessTerminal(Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_formatter_format(_, writer) {
      const slot = readU32(ex.memory, writer + GhosttyWriterLayout.offset.write);
      const write = ex.__indirect_function_table.get(slot) as (user: number, ptr: number, len: number) => number;
      return withMemory(ex, 1, ptr => {
        for (const byte of bytes) {
          new Uint8Array(ex.memory.buffer)[ptr] = byte;
          if (!write(0, ptr, 1)) return GhosttyResult.IO_ERROR;
        }
        return GhosttyResult.SUCCESS;
      });
    },
  } }));
  try {
    expect(t.format()).toBe(source);
    expect(t.formatBytes()).toEqual(bytes);
  } finally { t.dispose(); }
});

test("streamed command tails agree with trimming the complete value at every scalar split", () => {
  const values = ["", "\n", "a\n\n\n", "x\n\ny\n\n", "abc😀\n漢\n\n\n😀", "\n".repeat(50) + "test", "x".repeat(100) + "\ufeffend"];
  for (const source of values) {
    for (const limit of [1, 2, 3, 4, 8, 32]) {
      const text = source.replace(/\n+$/, "");
      const expected = text.slice(-limit).replace(/^[\udc00-\udfff]/, "");
      const scalars = [...source];
      for (let cut = 0; cut <= scalars.length; cut++) {
        const tail = new CommandOutputTail(limit);
        tail.append(scalars.slice(0, cut).join(""));
        for (const scalar of scalars.slice(cut)) tail.append(scalar);
        expect(tail.empty).toBe(!text);
        expect(tail.finish(true)).toEqual({ kind: "text", text: expected, complete: text.length <= limit });
      }
    }
  }
});
