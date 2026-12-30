import { beforeAll, expect, test } from "bun:test";
import { fitReplay } from "../src/domain/replay.ts";
import { NativeEngine } from "../src/engine/instance.ts";
import { loadEngine, type Engine } from "../src/headless/index.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { GhosttyFormatterOption, GhosttyResult, GhosttyWriterLayout, type GhosttyExports } from "../src/wasm/abi.ts";
import { instantiateModuleSync } from "../src/wasm/compile.ts";
import { withMemory } from "../src/wasm/conventions.ts";
import { readU32 } from "../src/wasm/memory.ts";

let engine: Engine;
beforeAll(async () => {
  engine = await loadEngine();
});

function observed(overrides: (ex: GhosttyExports) => Partial<GhosttyExports>) {
  const { exports: ex } = instantiateModuleSync(engine.module);
  return new HeadlessTerminal(NativeEngine.fromInstance({ exports: { ...ex, ...overrides(ex) } }), {
    columns: 60,
    rows: 4,
    scrollback: 2000,
  });
}

test("an optimistic or pessimistic hint never decides how much history fits", () => {
  for (const available of [0, 1, 2, 3, 8, 19, 127, 1024]) {
    for (let fits = 0; fits <= available; fits++) {
      for (const estimate of [-9, 0, 1, fits, available >> 1, available + 3, NaN, Infinity, undefined]) {
        const attempted = new Set<number>();
        const kept = fitReplay(available, (n) => {
          if (!Number.isInteger(n) || n < 0 || n > available || attempted.has(n))
            throw new Error("Invalid replay probe");
          attempted.add(n);
          return n <= fits ? String(n) : { estimate };
        });
        expect(kept).toBe(String(fits));
        expect(attempted.size).toBeLessThanOrEqual(3 + 2 * Math.ceil(Math.log2(available + 1)));
      }
    }
  }
});

test("byte limits agree with enumerating every history depth across unequal rows and soft wraps", () => {
  const t = engine.createTerminal({ columns: 20, rows: 4, scrollback: 200 });
  try {
    t.write("\x1b]2;🍀\x07");
    for (let i = 0; i < 32; i++) {
      t.write(
        [
          "a",
          "\x1b[44m" + "漢".repeat(16) + "\x1b[0m",
          "",
          "\x1b]8;;https://example.org\x1b\\🦄\x1b]8;;\x1b\\",
          "a".repeat(19) + "文",
        ][i % 5]! + "\r\n",
      );
    }
    t.write("\x1b[6 q\x1b[?7l\x1b[4h");
    t.write(Uint8Array.of(0xf0, 0x9f));
    const choices = Array.from({ length: t.screen().history + 1 }, (_, scrollback) => ({
      text: t.replay({ scrollback }),
      bytes: t.replayBytes({ scrollback }),
    }));
    const size = (s: string) => new TextEncoder().encode(s).length;
    for (const choice of choices)
      for (const maxBytes of [
        0,
        size(choice.text) - 1,
        size(choice.text),
        choice.bytes.length - 1,
        choice.bytes.length,
      ]) {
        const text = (choices.findLast((x) => size(x.text) <= maxBytes) ?? choices[0]!).text;
        const bytes = (choices.findLast((x) => x.bytes.length <= maxBytes) ?? choices[0]!).bytes;
        expect(t.replay({ maxBytes })).toBe(text);
        expect(t.replayBytes({ maxBytes })).toEqual(bytes);
      }
  } finally {
    t.dispose();
  }
});

test("an OSC 8 from an older row cannot make a longer history cheaper", () => {
  const link = "\x1b]8;;https://example.org/some-long-link\x1b\\";
  for (const glyph of ["👩‍💻", "漢\x1b[2K", "文\rnext"]) {
    const t = engine.createTerminal({ columns: 6, rows: 3, scrollback: 32 });
    try {
      t.write("old\r\n" + link + "y\r\n\x1b[6G" + glyph + "\r\n\r\n");
      t.write(Uint8Array.of(0xf0, 0x9f));
      const choices = Array.from({ length: t.screen().history + 1 }, (_, scrollback) => t.replayBytes({ scrollback }));
      for (const [i, choice] of choices.entries()) {
        if (i) expect(choice.length).toBeGreaterThanOrEqual(choices[i - 1]!.length);
        for (const maxBytes of [choice.length - 1, choice.length]) {
          const expected = choices.findLast(bytes => bytes.length <= maxBytes) ?? choices[0]!;
          expect(t.replayBytes({ maxBytes })).toEqual(expected);
        }
      }
    } finally { t.dispose(); }
  }
});

test("the engine decides when a replay needs to copy an unfinished sequence", () => {
  let requests = 0;
  const t = observed((ex) => ({
    ghostty_terminal_continuation_buf(...args) {
      requests++;
      return ex.ghostty_terminal_continuation_buf(...args);
    },
  }));
  try {
    t.write("\x1b]2;active\x07ready");
    requests = 0;
    expect(t.replay()).toContain("active");
    expect(requests).toBe(0);
    t.write("\x1b[3");
    expect(t.replay().endsWith("\x1b[3")).toBe(true);
    expect(requests).toBe(1);
    t.write("1m");
    t.write(Uint8Array.of(0xf0, 0x9f));
    expect(t.replayBytes().slice(-2)).toEqual(Uint8Array.of(0xf0, 0x9f));
    expect(requests).toBe(2);
    t.write(Uint8Array.of(0x8d, 0x80));
    expect(t.replay()).toContain("🍀");
    expect(requests).toBe(2);
  } finally { t.dispose(); }
});

test("a failed margin read cannot leave a selected range in the next replay", () => {
  let fail = true;
  const t = observed((ex) => ({
    ghostty_row_get_multi(...args) {
      if (!fail) return ex.ghostty_row_get_multi(...args);
      fail = false;
      return GhosttyResult.INVALID_VALUE;
    },
  }));
  const live = engine.createTerminal({ columns: 60, rows: 4, scrollback: 2000 });
  try {
    for (const terminal of [live, t]) terminal.write("row\r\n".repeat(12) + "\x1b[60G漢\rnext");
    expect(() => t.replay({ scrollback: 2 })).toThrow(/ghostty_row_get_multi/);
    for (const terminal of [live, t]) {
      terminal.write("!");
      terminal.resize(80, 6);
    }
    expect(t.replay()).toBe(live.replay());
    expect(t.screen({scrollback: Infinity})).toEqual(live.screen({scrollback: Infinity}));
  } finally { live.dispose(); t.dispose(); }
});

test("an oversized forecast stops the native writer and the final result comes from a complete selection", () => {
  let refused = 0,
    completed = 0;
  const t = observed((ex) => ({
    ghostty_formatter_format(handle, writer) {
      const result = ex.ghostty_formatter_format(handle, writer);
      if (result === GhosttyResult.IO_ERROR) refused++;
      else if (result === GhosttyResult.SUCCESS) completed++;
      return result;
    },
  }));
  try {
    t.write(("🍀".repeat(26) + "\r\n").repeat(1300));
    const limited = t.replay({ maxBytes: 21000 });
    expect(refused).toBeGreaterThan(0);
    expect(completed).toBeGreaterThan(0);
    expect(limited).not.toContain("\ufffd");
    expect(new TextEncoder().encode(limited).length).toBeLessThanOrEqual(21000);
    const next = engine.createTerminal({ columns: 60, rows: 4, scrollback: 2000 });
    try {
      next.write(limited);
      const kept = next.screen().history;
      expect(limited).toBe(t.replay({ scrollback: kept }));
      expect(new TextEncoder().encode(t.replay({ scrollback: kept + 1 })).length).toBeGreaterThan(21000);
    } finally {
      next.dispose();
    }
  } finally {
    t.dispose();
  }
});

test("failure after a selected range cannot leave the next full replay restricted or cached", () => {
  let fail: "write" | "clear" | undefined;
  let made = 0,
    freed = 0;
  const t = observed((ex) => ({
    ghostty_formatter_terminal_new(...args) {
      made++;
      return ex.ghostty_formatter_terminal_new(...args);
    },
    ghostty_formatter_free(handle) {
      freed++;
      ex.ghostty_formatter_free(handle);
    },
    ghostty_formatter_format(handle, writer) {
      if (fail === "write") return GhosttyResult.IO_ERROR;
      return ex.ghostty_formatter_format(handle, writer);
    },
    ghostty_formatter_set(handle, key, value) {
      if (fail === "clear" && key === GhosttyFormatterOption.SELECTION && value === 0)
        return GhosttyResult.INVALID_VALUE;
      return ex.ghostty_formatter_set(handle, key, value);
    },
  }));
  try {
    t.write("ORIGINAL\r\n" + "record\r\n".repeat(32));
    const original = t.replay();
    expect(original).toContain("ORIGINAL");
    for (const mode of ["write", "clear"] as const) {
      fail = mode;
      expect(() => t.replay({ scrollback: 1 })).toThrow(mode === "write" ? /IO_ERROR/ : /INVALID_VALUE/);
      fail = undefined;
      expect(t.replay()).toBe(original);
      t.resize(60, 6);
      t.resize(60, 4);
    }
    expect(t.replay()).toContain("ORIGINAL");
  } finally {
    t.dispose();
  }
  expect(freed).toBe(made);
});

test("the formatter is freed on failed setup, reset, restore and disposal, ahead of the terminal", () => {
  let live = 0,
    fail = true;
  const t = observed((ex) => ({
    ghostty_formatter_terminal_new(...args) {
      live++;
      return ex.ghostty_formatter_terminal_new(...args);
    },
    ghostty_formatter_free(handle) {
      live--;
      ex.ghostty_formatter_free(handle);
    },
    ghostty_terminal_free(handle) {
      expect(live).toBe(0);
      ex.ghostty_terminal_free(handle);
    },
    ghostty_formatter_set(...args) {
      return fail ? GhosttyResult.INVALID_VALUE : ex.ghostty_formatter_set(...args);
    },
  }));
  try {
    t.write("screen");
    expect(() => t.replay()).toThrow(/INVALID_VALUE/);
    expect(live).toBe(0);
    fail = false;
    const first = t.replay();
    const saved = t.snapshot();
    t.write(" change");
    expect(t.replay()).not.toBe(first);
    expect(live).toBe(1);
    t.reset();
    expect(live).toBe(0);
    expect(t.replay()).not.toBe(first);
    t.restore(saved);
    expect(live).toBe(0);
    expect(t.replay()).toBe(first);
  } finally {
    t.dispose();
  }
  expect(live).toBe(0);
});

test("a fresh memory view covers the next row even when any native step grows memory", () => {
  const steps = new Set<string>();
  const t = observed((ex) => {
    const grow = (name: string, result: number) => {
      if (!steps.has(name)) {
        ex.memory.grow(1);
        steps.add(name);
      }
      return result;
    };
    return {
      ghostty_terminal_get_multi(...args) {
        return grow("metadata", ex.ghostty_terminal_get_multi(...args));
      },
      ghostty_terminal_grid_ref(...args) {
        return grow("seek", ex.ghostty_terminal_grid_ref(...args));
      },
      ghostty_grid_ref_row(...args) {
        return grow("row", ex.ghostty_grid_ref_row(...args));
      },
      ghostty_row_get(...args) {
        return grow("wrap", ex.ghostty_row_get(...args));
      },
      ghostty_row_get_multi(...args) {
        return grow("margin", ex.ghostty_row_get_multi(...args));
      },
      ghostty_grid_ref_cell(...args) {
        return grow("cell", ex.ghostty_grid_ref_cell(...args));
      },
      ghostty_formatter_set(...args) {
        return grow("option", ex.ghostty_formatter_set(...args));
      },
    };
  });
  const control = engine.createTerminal({ columns: 60, rows: 4, scrollback: 2000 });
  try {
    for (const term of [t, control]) term.write("x".repeat(59) + "界" + "a".repeat(512));
    expect(t.replay()).toBe(control.replay());
    expect(steps.size).toBe(7);
    expect(t.replay({ scrollback: 1 })).toBe(control.replay({ scrollback: 1 }));
  } finally {
    t.dispose();
    control.dispose();
  }
});

test("a complete ASCII first chunk keeps a BOM at the beginning of a later chunk", () => {
  const source = "A\ufeff漢🍀";
  const bytes = new TextEncoder().encode(source);
  const t = observed((ex) => ({
    ghostty_formatter_format(_, writer) {
      const slot = readU32(ex.memory, writer + GhosttyWriterLayout.offset.write);
      const write = ex.__indirect_function_table.get(slot) as (user: number, ptr: number, len: number) => number;
      return withMemory(ex, 1, (ptr) => {
        for (const byte of bytes) {
          new Uint8Array(ex.memory.buffer)[ptr] = byte;
          if (!write(0, ptr, 1)) return GhosttyResult.IO_ERROR;
        }
        return GhosttyResult.SUCCESS;
      });
    },
  }));
  try {
    expect(t.format()).toBe(source);
  } finally {
    t.dispose();
  }
});

test("a tight budget only walks the rows of a completed attempt", () => {
  let visits = 0;
  const t = observed((ex) => ({
    ghostty_grid_ref_row(...args) {
      visits++;
      return ex.ghostty_grid_ref_row(...args);
    },
  }));
  try {
    t.write(("x".repeat(57) + "\r\n").repeat(1500));
    const visible = t.replay({ scrollback: 0 });
    visits = 0;
    expect(t.replay({ maxBytes: 64 })).toBe(visible);
    expect(visits).toBeLessThan(20);
    expect(t.replay({ maxBytes: NaN })).toBe(visible);
    expect(t.replay({ maxBytes: -Infinity })).toBe(visible);
  } finally {
    t.dispose();
  }
});
