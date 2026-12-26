import { expect, test } from "bun:test";
import { loadEngine } from "../src/headless/index.ts";
import { GhosttyReaderLayout } from "../src/wasm/abi.ts";
import { STAGING_BYTES } from "../src/wasm/alloc.ts";
import { withMemory } from "../src/wasm/conventions.ts";
import { readU32 } from "../src/wasm/memory.ts";
import { withReader } from "../src/wasm/reader.ts";
import { CONTINUATION_MAX_BYTES, decodeSnapshot, trackContinuation } from "../src/wasm/snapshot.ts";

test("an oversized prefix from a peer can resume while local exports keep their limit", async () => {
  const engine = await loadEngine();
  const source = engine.createTerminal();
  const target = engine.createTerminal();
  try {
    const start = "\x1b]52;c;";
    for (const extra of [0, 1]) {
      source.reset();
      const vt = source.vt;
      trackContinuation(vt._ghostty.exports, vt.handle, 2 * CONTINUATION_MAX_BYTES);
      source.write(start + "A".repeat(CONTINUATION_MAX_BYTES - start.length + extra));
      target.restore(source.snapshot());
      if (extra) expect(() => target.snapshot()).toThrow(/INVALID_VALUE/);
      else expect(target.snapshot().length).toBeGreaterThan(CONTINUATION_MAX_BYTES);
      target.write("\x07ok");
      expect(target.screen().lines[0]!.text).toBe("ok");
      expect(target.snapshot().length).toBeLessThan(CONTINUATION_MAX_BYTES);
    }
  } finally {
    source.dispose();
    target.dispose();
  }
});

test("a restored stream can be handed on again before the next write completes its prefix", async () => {
  const engine = await loadEngine();
  const cases = [
    ["\x1b[2;", "4HX"],
    ["\x1b]2;first", " title\x07Y"],
    [Uint8Array.of(0xf0, 0x9f), Uint8Array.of(0x98, 0x80)],
  ] as const;
  for (const large of [false, true]) {
    for (const [prefix, suffix] of cases) {
      const a = engine.createTerminal(),
        b = engine.createTerminal(),
        c = engine.createTerminal(),
        d = engine.createTerminal();
      try {
        if (large) a.write("one two three four five six\r\n".repeat(3000));
        a.write(prefix);
        const saved = a.snapshot();
        expect(saved.length > STAGING_BYTES).toBe(large);
        b.restore(saved);
        c.restore(b.snapshot());
        d.write(b.replayBytes());
        const resume = (term: typeof a) => {
          const replies: string[] = [];
          term.onReply((bytes) => replies.push(new TextDecoder().decode(bytes)));
          term.write(suffix);
          term.write("\x1b[6n");
          const screen = term.screen();
          return [replies, screen.title, screen.cursor, screen.lines.map((line) => line.text)];
        };
        const direct = resume(a);
        for (const term of [b, c, d]) expect(resume(term)).toEqual(direct);
      } finally {
        a.dispose();
        b.dispose();
        c.dispose();
        d.dispose();
      }
    }
  }
});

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
