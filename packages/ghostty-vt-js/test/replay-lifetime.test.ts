import { beforeAll, expect, test } from "bun:test";
import { loadEngine, type Engine } from "../src/headless/index.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { NativeEngine } from "../src/engine/instance.ts";
import { instantiateModuleSync } from "../src/wasm/compile.ts";

let engine: Engine;
beforeAll(async () => {
  engine = await loadEngine();
});

const make = () => engine.createTerminal({ columns: 24, rows: 4, scrollback: 2000 });

test("a second viewer can reuse a small replay but never another viewer's byte buffer", () => {
  const t = make();
  try {
    t.write("hello\r\n".repeat(7));
    const before = t.replay();
    expect(t.replay({})).toBe(before);
    const bytes = t.replayBytes();
    const copy = bytes.slice();
    bytes.fill(0);
    const other = t.replayBytes();
    expect(other).toEqual(copy);
    structuredClone(other, { transfer: [other.buffer] });
    expect(t.replayBytes()).toEqual(copy);
    expect(t.replay()).toBe(before);
    expect(t.replay({ scrollback: 0 })).not.toBe(before);
    expect(t.replay({ maxBytes: 0 })).toBe(t.replay({ scrollback: 0 }));
    expect(t.replay({ scrollback: Infinity })).toBe(before);
    expect(() => t.replay({ scrollback: NaN })).toThrow(RangeError);
    expect(t.replay()).toBe(before);
  } finally {
    t.dispose();
  }
  expect(() => t.replay()).toThrow(/disposed/);
});

test("a write that leaves the cells unchanged can change the next replay", () => {
  const t = make();
  const target = make();
  try {
    t.write("X");
    const ready = t.replay();
    t.write("\x1b[3");
    expect(t.replay()).not.toBe(ready);
    target.write(t.replay());
    target.write("1mY");
    expect(target.screen().lines[0]!.spans.at(-1)).toMatchObject({ text: "Y", style: { foreground: 1 } });
    t.write("1mY");
    const prefix = new TextEncoder().encode("🍀");
    const prior = t.replayBytes();
    t.write(prefix.subarray(0, 3));
    expect(t.replayBytes()).not.toEqual(prior);
    expect(t.replayBytes().slice(-3)).toEqual(prefix.subarray(0, 3));
    expect(t.replay()).not.toEndWith("\ufffd");
    target.reset();
    target.write(t.replayBytes());
    for (const terminal of [t, target]) terminal.write(prefix.subarray(3));
    expect(target.screen()).toEqual(t.screen());
  } finally {
    t.dispose();
    target.dispose();
  }
});

test("replay stays current across source mutations, a failed restore and a replacement", () => {
  const a = make(),
    b = make();
  try {
    const compare = (action: (t: HeadlessTerminal) => void) => {
      a.replay();
      action(a);
      action(b);
      expect(a.replay()).toBe(b.replay());
    };
    compare((t) => t.write("1234567890".repeat(28)));
    const saved = a.snapshot();
    compare((t) => t.resize(32, 4));
    compare((t) => t.resize(32, 6));
    compare((t) => t.write("\x1b[?1h\x1b[?2004h\x1b[>5u\x1b[6 q\x1b]2;t\x07"));
    compare((t) => t.write("\x1b[?1049hother"));
    compare((t) => t.write("\x1b[?1049l"));
    compare((t) => t.setScrollbackBytes(0));
    compare((t) => t.reset());
    compare((t) => t.restore(saved));
    compare((t) => {
      expect(() => t.restore(saved.slice(0, 3))).toThrow();
    });
    compare((t) => t.write("\r\nlast"));
    const raw = a.vt;
    a.replay();
    raw.write("!");
    b.write("!");
    expect(a.replay()).toBe(b.replay());
  } finally {
    a.dispose();
    b.dispose();
  }
});

test("a reply observer sees the committed screen and a nested write replaces it", () => {
  const t = make();
  try {
    const seen: string[] = [];
    t.onReply(() => {
      seen.push(t.replay());
      t.write("next");
      seen.push(t.replay());
    });
    t.replay();
    t.write("old\x1b[6n");
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain("old");
    expect(seen[0]).not.toContain("next");
    expect(seen[1]).toContain("oldnext");
    expect(t.replay()).toBe(seen[1]!);
  } finally {
    t.dispose();
  }
});

test("one bounded result per terminal, released on replacement and bypassed after raw access", () => {
  const { exports: ex } = instantiateModuleSync(engine.module);
  let calls = 0;
  const t = new HeadlessTerminal(
    NativeEngine.fromInstance({
      exports: {
        ...ex,
        ghostty_formatter_format(handle, writer) {
          calls++;
          return ex.ghostty_formatter_format(handle, writer);
        },
      },
    }),
    { columns: 120, rows: 4, scrollback: 3000 },
  );
  try {
    t.write("one");
    const first = t.replay();
    expect(t.replay()).toBe(first);
    expect(calls).toBe(1);
    const opts = { scrollback: 10, maxBytes: 2000 };
    t.replay(opts);
    t.replay(opts);
    expect(calls).toBe(2);
    opts.scrollback = 0;
    t.replay(opts);
    opts.maxBytes--;
    t.replay(opts);
    expect(calls).toBe(4);
    t.write("\x1b[?2004h");
    t.replayBytes();
    t.replayBytes();
    expect(calls).toBe(5);
    t.vt.write("raw");
    t.replay();
    t.replay();
    expect(calls).toBe(7);
    t.reset();
    t.replay();
    t.replay();
    expect(calls).toBe(8);
    t.write(("A".repeat(115) + "\r\n").repeat(1700));
    expect(t.replay().length).toBeGreaterThan(128 * 1024);
    t.replay();
    expect(calls).toBe(10);
  } finally {
    t.dispose();
  }
});
