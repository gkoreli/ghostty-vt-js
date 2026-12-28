import { beforeAll, expect, test } from "bun:test";
import traces from "./fixtures/shell-commands.json" with { type: "json" };
import { commandEnded, loadEngine, until, type Engine, type IndexedCommand } from "../src/headless/index.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { GhosttyResult } from "../src/wasm/abi.ts";
import { instantiateModule } from "../src/wasm/compile.ts";
import { headlessTerminal } from "./headless-terminal.ts";

let engine: Engine;
beforeAll(async () => { engine = await loadEngine(); });
const options = { sessionId: "ci", epoch: "one", capacity: 3, maxOutputLength: 64 };
const mark = (s: string) => "\x1b]133;" + s + "\x07";
const run = (output: string) => mark("A") + "$ " + mark("B") + "test\r\n" + mark("C") + output + mark("D;1");
const captured = (text: string, complete = true) => ({ kind: "text", text, complete } as const);

test("1.15 callers can read output.reason directly with and without capture", () => {
  for (const capture of [false, true]) {
    const t = engine.createTerminal();
    try {
      const history = t.trackCommands(capture ? options : { sessionId: "ci", epoch: "one", capacity: 3 });
      t.write(run("result"));
      const output = history.last()!.output;
      expect(output.reason).toBe(capture ? undefined : "not-captured");
      expect("reason" in output).toBe(!capture);
    } finally { t.dispose(); }
  }
});

for (const [shell, stream] of Object.entries(traces)) {
  test(`interactive ${shell} reports the same results in bulk and byte by byte`, async () => {
    const bytes = new TextEncoder().encode(stream);
    for (const size of [bytes.length, 1]) {
      const t = engine.createTerminal({ columns: 120, rows: 24 });
      try {
        const h = t.trackCommands({ ...options, capacity: 1 });
        const seen: IndexedCommand[] = [];
        const followed: Promise<IndexedCommand>[] = [];
        t.onEvent(e => {
          if (e.type === "command") seen.push(h.last()!);
          if (e.type === "shell-step" && e.step.kind === "output") {
            followed.push(t.until(commandEnded(h.running!.id)).then(result => {
              if (result.type === "command-unavailable") throw new Error(result.reason);
              return result.indexed;
            }));
          }
        });
        const first = until(t, commandEnded());
        for (let i = 0; i < bytes.length; i += size) t.write(bytes.subarray(i, i + size));
        expect(seen.map(c => c.exitCode)).toEqual([1, 0, 0, 0]);
        expect(seen.map(c => c.output)).toEqual([
          captured("fail"), captured(""), captured("100%"), { kind: "unavailable", reason: "redrawn" },
        ]);
        expect((await first).indexed).toBe(seen[0]);
        expect(followed).toHaveLength(seen.length);
        for (const [i, result] of (await Promise.all(followed)).entries()) expect(result).toBe(seen[i]);
      } finally { t.dispose(); }
    }
  });
}

test("capture at every byte split around a failure and clear, for both OSC terminators", () => {
  const encoder = new TextEncoder();
  for (const end of ["\x07", "\x1b\\"]) {
    const osc = (s: string) => "\x1b]133;" + s + end;
    const failed = osc("A") + "$ " + osc("B") + "test\r\n" + osc("C;cmdline_url=test") + "FAIL 漢字\r\n" + osc("D;1");
    const clear = osc("A") + "$ " + osc("B") + "clear\r\n" + osc("C;cmdline_url=clear") + "\x1b[2J\x1b[Hclean\r\n" + osc("D;0");
    const bytes = encoder.encode(failed + clear);
    for (let split = 0; split <= bytes.length; split++) {
      const t = engine.createTerminal({ rows: 8 });
      try {
        const history = t.trackCommands(options);
        const seen: IndexedCommand[] = [];
        t.onEvent(e => { if (e.type === "command") seen.push(history.last()!); });
        t.write(bytes.subarray(0, split));
        t.write(bytes.subarray(split));
        expect(seen.map(c => c.exitCode)).toEqual([1, 0]);
        expect(seen[0]?.output).toEqual(captured("FAIL 漢字"));
        expect(seen[1]?.output).toEqual({ kind: "unavailable", reason: "redrawn" });
        expect(t.format().trim()).toBe("clean");
      } finally { t.dispose(); }
    }
  }
});

test("only retain output by request, preserve graphemes, soft wraps and the final progress line", () => {
  const t = engine.createTerminal({ columns: 12, rows: 6 });
  try {
    for (const maxOutputLength of [-1, 1.5, Infinity, NaN]) {
      expect(() => t.trackCommands({ ...options, maxOutputLength })).toThrow(RangeError);
    }
    const h = t.trackCommands(options);
    for (const [output, expected] of [
      ["", ""], ["123456789012", "123456789012"], ["done\r", "done"],
      ["0%\r100%\r\n", "100%"], ["\x1b[31mred\x1b[m e\u0301\r\nline two 長い言葉\r\n", "red e\u0301\nline two 長い言葉"],
    ]) {
      t.write(run(output));
      expect(h.last()!.output).toEqual(captured(expected));
      expect(Object.isFrozen(h.last()!.output)).toBe(true);
    }
    h.dispose();
    const tail = t.trackCommands({ ...options, epoch: "two", maxOutputLength: 4 });
    t.write(run("012345✨😀end\r\n"));
    expect(tail.last()!.output).toEqual(captured("end", false));
    t.write(mark("C") + "x".repeat(15000) + "tail" + mark("D;0"));
    expect(tail.last()!.output).toEqual(captured("tail", false));
    expect(tail.last()!.commandLine).toBeNull();
  } finally { t.dispose(); }
});

test("the last rendered cell survives a carriage return or partial overwrite at command end", () => {
  const t = engine.createTerminal({ columns: 20, rows: 8 });
  try {
    for (const [output, expected] of [
      ["one\r\ntwo\r", "one\ntwo"], ["one\r\n0%\r100%\r", "one\n100%"],
      ["long string\rhi", "hing string"], ["one\r\n漢字\r", "one\n漢字"],
      ["one\r\ntwo\r\x1b[K", "one"], ["alpha\r\nbeta\x1b[1A", "alpha\nbeta"],
    ]) {
      t.reset();
      const history = t.trackCommands(options);
      t.write(run(output) + "\x1b[2J");
      expect(history.last()?.output).toEqual(captured(expected));
    }
  } finally { t.dispose(); }
});

test("pre-existing rows under a redrawn prompt cannot be attributed to a new command", () => {
  const t = engine.createTerminal();
  try {
    const history = t.trackCommands(options);
    t.write("prior\r\nleak!\r\nsecret\x1b[H" + run("hi"));
    expect(history.last()?.output).toEqual({ kind: "unavailable", reason: "redrawn" });
    t.write("\x1bc" + mark("C") + "one\r\ntwo\r" + mark("D;1"));
    expect(history.last()?.output).toEqual(captured("one\ntwo"));
  } finally { t.dispose(); }
});

test("a command cannot inherit old rows even without a prompt or after moving over gaps", () => {
  for (const output of ["new\r\n", "new\r\na", "new\r\n\r\nlast\r\n"]) {
    const t = engine.createTerminal({ columns: 20, rows: 6 });
    try {
      const history = t.trackCommands(options);
      t.write("prior\r\nSECRET\r\n\x1b[H\x1b[2K" + mark("C") + output + mark("D;0"));
      expect(history.last()?.output).toEqual({ kind: "unavailable", reason: "redrawn" });
    } finally { t.dispose(); }
  }
});

test("a leading blank line and a cursor above the last rendered cell are not silence", () => {
  for (const [output, expected] of [["\r\nabc\r", "\nabc"], ["one\r\ntwo\x1b[A", "one\ntwo"]]) {
    for (const marked of [false, true]) {
      const t = engine.createTerminal({ columns: 20, rows: 6 });
      try {
        const history = t.trackCommands(options);
        t.write(marked ? run(output) : mark("C") + output + mark("D;0"));
        expect(history.last()?.output).toEqual(captured(expected));
      } finally { t.dispose(); }
    }
  }
});

test("follow a running command across reflow, ignore the reader's scroll offset and preserve the captured value", () => {
  const t = engine.createTerminal({ columns: 20, rows: 4 });
  try {
    const h = t.trackCommands(options);
    t.write("older\r\n".repeat(20) + mark("A") + "$ " + mark("B") + "test\r\n" + mark("C") + "alpha beta");
    t.resize(8, 5);
    t.scroll("top");
    t.write(" gamma\r\n" + mark("D;1"));
    const record = h.last()!;
    t.write("junk\r\n".repeat(20000));
    expect(h.get(record.id)?.output).toEqual(captured("alpha beta gamma"));
    expect(t.screen().top).toBeLessThan(t.screen().history);
  } finally { t.dispose(); }
});

test("eviction keeps only the tail, a replacement start or RIS interrupts without attributing later text", () => {
  for (const scrollback of [0, 1]) {
    const t = engine.createTerminal({ columns: 20, rows: 4, scrollback });
    try {
      const h = t.trackCommands(options);
      t.write(run("x\r\n".repeat(8000) + "last\r\n"));
      expect(h.last()?.output).toMatchObject({ kind: "text", complete: false });
      expect(h.last()?.output).toHaveProperty("text", expect.stringMatching(/last$/));
      t.write(mark("C") + "lost" + mark("C") + "new" + mark("D;0"));
      expect(h.last({ outcome: "interrupted" })?.output).toEqual({ kind: "unavailable", reason: "interrupted" });
      expect(h.last()?.output).toEqual(captured("new"));
      t.write(mark("C") + "unfinished\x1bc" + mark("D;1") + mark("C") + "ok");
      expect(h.last()?.outcome).toBe("interrupted");
      t.write(mark("D;0"));
      expect(h.last()?.output).toEqual(captured("ok"));
      t.write(mark("C") + "\x1b[?1049hsecret" + mark("D;1"));
      expect(h.last()?.output).toEqual({ kind: "unavailable", reason: "redrawn" });
    } finally { t.dispose(); }
  }
});

test("browser inherits capture and keeps application callbacks outside the engine write", async () => {
  const term = await headlessTerminal();
  try {
    const history = term.trackCommands(options);
    const seen: IndexedCommand[] = [];
    term.onCommandEnd(() => seen.push(history.last()!));
    await new Promise<void>(done => term.write(run("hello\r\n") + run("world\r\n"), done));
    expect(seen.map(c => c.output)).toEqual([captured("hello"), captured("world")]);
    await new Promise<void>(done => term.write(mark("C") + "partial", done));
    history.dispose();
    term.reset();
    expect(history.running).toBeUndefined();
  } finally { term.dispose(); }
});

test("a new prompt or input cannot become evidence for an unfinished command", () => {
  const t = engine.createTerminal();
  try {
    const history = t.trackCommands(options);
    // Cursor passes the old position after erasing its anchor.
    t.write(run("\x1b[2J\x1b[Hfirst\r\nsecond\r\n"));
    expect(history.last()?.output).toEqual({ kind: "unavailable", reason: "redrawn" });
    for (const step of ["A", "B"]) {
      t.write(run("log\r\n" + mark(step) + "private input\r\n"));
      expect(history.last()?.output).toEqual({ kind: "unavailable", reason: "redrawn" });
    }
  } finally { t.dispose(); }
});

test("capture pays for boundaries only while enabled, frees pins and survives a failed formatter", async () => {
  const { exports: ex } = await instantiateModule(engine.module);
  let normal = 0, observed = 0, pins = 0, freed = 0, fail = true;
  const t = new HeadlessTerminal(Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_terminal_vt_write(...args) { normal++; ex.ghostty_terminal_vt_write(...args); },
    ghostty_terminal_vt_write_until(...args) { observed++; return ex.ghostty_terminal_vt_write_until(...args); },
    ghostty_terminal_grid_ref_track(...args) { pins++; return ex.ghostty_terminal_grid_ref_track(...args); },
    ghostty_tracked_grid_ref_free(ref) { freed++; ex.ghostty_tracked_grid_ref_free(ref); },
    ghostty_formatter_format(...args) {
      if (!fail) return ex.ghostty_formatter_format(...args);
      fail = false;
      return GhosttyResult.OUT_OF_MEMORY;
    },
  } }));
  try {
    t.write(run("ordinary\r\n"));
    const meta = t.trackCommands({ ...options, maxOutputLength: 0 });
    t.write(run("metadata\r\n"));
    meta.dispose();
    expect([normal, observed, pins]).toEqual([2, 0, 0]);
    const history = t.trackCommands({ ...options, epoch: "capture" });
    t.write(run("first\r\n") + run("second\r\n") + "trailing text");
    expect(history.get({ sessionId: "ci", epoch: "capture", ordinal: 1 })?.output)
      .toEqual({ kind: "unavailable", reason: "capture-failed" });
    expect(history.last()?.output).toEqual(captured("second"));
    expect(t.format()).toContain("trailing text");
    expect([pins, freed]).toEqual([2, 2]);
    t.write(mark("C") + "\x1bc" + mark("C"));
    expect([pins, freed]).toEqual([4, 3]);
    history.dispose();
    const count = observed;
    t.write(run("disabled"));
    expect([normal, observed, freed]).toEqual([3, count, pins]);
  } finally { t.dispose(); }
});

test("failed optional scratch allocations expire evidence without suppressing a write or resize", async () => {
  const { exports: ex } = await instantiateModule(engine.module);
  let fail = false, failures = 0;
  const t = new HeadlessTerminal(Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_wasm_alloc(size) {
      if (!fail) return ex.ghostty_wasm_alloc(size);
      fail = false;
      failures++;
      return 0;
    },
  } }), { columns: 8, rows: 3 });
  const control = engine.createTerminal({ columns: 8, rows: 3 });
  const reports = (term: HeadlessTerminal) => {
    const list: string[] = [];
    term.onReply(bytes => list.push(new TextDecoder().decode(bytes)));
    return list;
  };
  const seen = reports(t), expected = reports(control);
  try {
    const history = t.trackCommands(options);
    const start = mark("C") + "a\r\nZ";
    fail = true;
    expect(t.followRow(2, () => t.write(start))).toBeNull();
    control.write(start);
    t.setSelection({ start: { x: 0, y: 1 }, end: { x: 7, y: 2 }, rectangle: false });
    fail = true;
    t.resize(8, 1);
    control.resize(8, 1);
    const end = "!\x1b[6n" + mark("D;0");
    t.write(end);
    control.write(end);
    expect(failures).toBe(2);
    expect(seen).toEqual(expected);
    expect(t.screen({ scrollback: 8 })).toEqual(control.screen({ scrollback: 8 }));
    expect(history.last()?.output.kind).toBe("unavailable");
  } finally { t.dispose(); control.dispose(); }
});
