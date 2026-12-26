import { expect, test } from "bun:test";
import { loadEngine } from "../src/headless/index.ts";
import { GhosttyReaderLayout } from "../src/wasm/abi.ts";
import { STAGING_BYTES } from "../src/wasm/alloc.ts";
import { withMemory } from "../src/wasm/conventions.ts";
import { readU32 } from "../src/wasm/memory.ts";
import { withReader } from "../src/wasm/reader.ts";
import { decodeSnapshot } from "../src/wasm/snapshot.ts";

test("the native reader respects capacity, permanent EOF, memory growth and callback lifetime", async () => {
  const t = (await loadEngine()).createTerminal();
  try {
    const ex = t.vt._ghostty.exports;
    const table = ex.__indirect_function_table;
    const source = Uint8Array.of(7, 65, 66, 67).subarray(1);
    let index = 0;
    withReader(ex, source, (ptr) => {
      index = readU32(ex.memory, ptr + GhosttyReaderLayout.offset.read);
      const read = table.get(index) as (user: number, buffer: number, capacity: number, out: number) => number;
      withMemory(ex, 8, (out) => {
        for (const bytes of [[65, 66], [67], [], []]) {
          ex.memory.grow(1);
          expect(read(0, out + 4, 2, out)).toBe(1);
          const length = readU32(ex.memory, out);
          expect([...new Uint8Array(ex.memory.buffer, out + 4, length)]).toEqual(bytes);
        }
      });
    });
    expect(table.get(index)).toBeNull();
    const slots = table.length;
    expect(() =>
      withReader(ex, source, () => {
        throw new Error("rejected");
      }),
    ).toThrow("rejected");
    expect(table.get(index)).toBeNull();
    expect(table.length).toBe(slots);
  } finally {
    t.dispose();
  }
});

test("large snapshots stop before trailing data, even for aliased input, and free every failed decoder", async () => {
  const t = (await loadEngine()).createTerminal();
  try {
    const ex = t.vt._ghostty.exports;
    const small = t.snapshot();
    t.write("a b c d e f g h i j k l m n o\r\n".repeat(3000));
    const bytes = t.snapshot();
    expect(small.length).toBeLessThan(STAGING_BYTES);
    expect(bytes.length).toBeGreaterThan(STAGING_BYTES + 1);
    let readers = 0,
      buffers = 0,
      freed = 0;
    const instrumented = {
      ...ex,
      ghostty_wasm_alloc(size: number) {
        expect(size).toBeLessThanOrEqual(STAGING_BYTES);
        ex.memory.grow(1);
        return ex.ghostty_wasm_alloc(size);
      },
      ghostty_snapshot_decoder_new(...args: Parameters<typeof ex.ghostty_snapshot_decoder_new>) {
        readers++;
        return ex.ghostty_snapshot_decoder_new(...args);
      },
      ghostty_snapshot_decoder_new_buf(...args: Parameters<typeof ex.ghostty_snapshot_decoder_new_buf>) {
        buffers++;
        return ex.ghostty_snapshot_decoder_new_buf(...args);
      },
      ghostty_snapshot_decoder_free(ptr: number) {
        freed++;
        ex.ghostty_snapshot_decoder_free(ptr);
      },
    };
    for (const snapshot of [small, bytes]) {
      withMemory(ex, snapshot.length + 64, (ptr) => {
        const input = new Uint8Array(ex.memory.buffer, ptr, snapshot.length + 64);
        input.set(snapshot);
        input.fill(255, snapshot.length);
        const { terminal, consumed } = decodeSnapshot(instrumented, input);
        try {
          expect(consumed).toBe(snapshot.length);
          expect(input.byteLength).toBe(0);
        } finally {
          ex.ghostty_terminal_free(terminal);
        }
      });
    }
    const slots = ex.__indirect_function_table.length;
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(() => decodeSnapshot(instrumented, bytes.subarray(0, -1))).toThrow(/INVALID_VALUE/);
      expect(ex.__indirect_function_table.length).toBe(slots);
    }
    expect({ readers, buffers, freed }).toEqual({ readers: 4, buffers: 1, freed: 5 });
    t.write("safe");
    expect(t.screen().lines.at(-1)!.text).toBe("safe");
  } finally {
    t.dispose();
  }
});
