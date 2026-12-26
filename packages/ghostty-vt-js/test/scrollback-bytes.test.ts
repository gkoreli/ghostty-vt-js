import { expect, test } from "bun:test";

import type { HeadlessTerminal } from "../src/headless/index.ts";
import { createTerminalScreen } from "../src/terminal-screen-emulator/index.ts";
import { GhosttyResult, GhosttyTerminalData } from "../src/wasm/abi.ts";
import { withMemory } from "../src/wasm/conventions.ts";
import { readU32 } from "../src/wasm/memory.ts";
import { headlessTerminal } from "./headless-terminal.ts";
import { engine, Page, program } from "./session-network.ts";

const MiB = 1024 * 1024;
const output = Array.from({ length: 8000 }, (_, i) => "record " + i + "\r\n").join("");

// Read back the actual size_t. A wrap to zero and an accidental SIZE_MAX both change retention.
function budget(t: HeadlessTerminal, option: number = GhosttyTerminalData.SCROLLBACK_MAX_BYTES): number {
  const { exports } = t.vt._ghostty;
  return withMemory(exports, 4, (p) => {
    const result = exports.ghostty_terminal_get(t.vt.handle, option, p);
    if (result === GhosttyResult.NO_VALUE) return Infinity;
    expect(result).toBe(GhosttyResult.SUCCESS);
    return readU32(exports.memory, p);
  });
}

test("both limits reach Ghostty, and either one can bind first", () => {
  function depth(scrollback: number, scrollbackBytes?: number) {
    const t = engine.createTerminal({ scrollback, scrollbackBytes });
    try {
      expect(budget(t)).toBe(scrollback === 0 ? 0 : scrollbackBytes ?? Infinity);
      t.write(output);
      expect(t.format()).toContain("record 7999");
      return t.screen().history;
    } finally {
      t.dispose();
    }
  }
  expect(depth(10000)).toBe(7977);
  expect(depth(10000, 0xffff_fffe)).toBe(7977);
  const limited = depth(10000, MiB);
  expect(limited).toBeGreaterThan(0);
  expect(limited).toBeLessThan(depth(10000, 4 * MiB));
  expect(depth(1000, 4 * MiB)).toBe(depth(1000));
  expect(depth(0, MiB)).toBe(0);
  expect(depth(10000, 0)).toBe(0);
});

test("a receiver keeps its row target and byte budget independent through reflow and live trims", () => {
  const source = engine.createTerminal({ columns: 160, rows: 20, scrollback: 10_000 });
  const t = engine.createTerminal({ columns: 80, rows: 20, scrollback: 100, scrollbackBytes: 0 });
  const rowLimit = () => budget(t, GhosttyTerminalData.SCROLLBACK_MAX_LINES);
  try {
    const original = rowLimit();
    expect(original).toBeGreaterThan(100);
    expect(original).toBeLessThan(1000);
    source.write(output);
    t.setScrollbackBytes(4 * MiB);
    t.restore(source.snapshot());
    expect(t.columns).toBe(80);
    expect(rowLimit()).toBe(original);
    expect(budget(t)).toBe(4 * MiB);
    expect(t.format()).toContain("record 7999");
    t.setScrollbackBytes(0);
    t.resize(40, 20);
    expect(rowLimit()).toBeGreaterThan(original);
    expect(budget(t)).toBe(0);
    t.write(output);
    expect(t.screen().history).toBe(0);
    t.setScrollbackBytes(4 * MiB);
    t.resize(80, 20);
    expect(rowLimit()).toBe(original);
    expect(budget(t)).toBe(4 * MiB);
    for (let i = 0; i < 33; i++) {
      t.write("record\r\n".repeat(513));
      const depth = t.screen().history;
      expect(depth).toBeGreaterThanOrEqual(100);
      expect(depth).toBeLessThanOrEqual(original);
    }
    t.reset();
    expect(rowLimit()).toBe(original);
    expect(budget(t)).toBe(4 * MiB);
  } finally {
    source.dispose();
    t.dispose();
  }
});

test("invalid budgets cannot wrap, disable retention or lift it", async () => {
  const t = engine.createTerminal({ scrollbackBytes: MiB });
  const view = await headlessTerminal({ scrollback: 10000, scrollbackBytes: MiB });
  try {
    t.write("old\r\n" + "more\r\n".repeat(100));
    for (const bytes of [-1, 0.5, NaN, -Infinity, 0xffff_ffff, 2 ** 32, Number.MAX_SAFE_INTEGER]) {
      expect(() => engine.createTerminal({ scrollbackBytes: bytes })).toThrow(RangeError);
      expect(() => t.setScrollbackBytes(bytes)).toThrow(RangeError);
      expect(() => { view.options.scrollbackBytes = bytes; }).toThrow(RangeError);
      expect(view.options.scrollbackBytes).toBe(MiB);
      expect(budget(t)).toBe(MiB);
    }
    expect(t.search("old")).toHaveLength(1);
  } finally {
    view.dispose();
    t.dispose();
  }
});

test("a live trim preserves surviving text, current modes and the active screen", () => {
  const t = engine.createTerminal();
  try {
    t.write(output);
    t.scroll(-200);
    const reading = t.screen().lines;
    t.setScrollbackBytes(MiB);
    expect(t.screen().lines).toEqual(reading);
    expect(t.search("record 1234")).toHaveLength(0);
    t.write("\x1b[?1049halt");
    t.setScrollbackBytes(0);
    expect(t.format()).toContain("alt");
    t.write("\x1b[?1049l");
    expect(t.screen().history).toBe(0);
    expect(t.format()).toContain("record 7999");
    t.setScrollbackBytes(Infinity);
    expect(t.screen().history).toBe(0);
    t.write(output);
    expect(t.screen().history).toBe(8000);
  } finally {
    t.dispose();
  }
});

test("reset, RIS, replay and snapshot adoption respect the receiver's current budget", () => {
  const source = engine.createTerminal();
  const viewer = engine.createTerminal();
  const none = engine.createTerminal({ scrollback: 0 });
  try {
    source.write(output);
    viewer.setScrollbackBytes(MiB);
    viewer.restore(source.snapshot());
    expect(budget(viewer)).toBe(MiB);
    expect(viewer.screen().history).toBeGreaterThan(0);
    expect(viewer.screen().history).toBeLessThan(source.screen().history);
    expect(viewer.format()).toBe(source.format());
    source.restore(viewer.snapshot());
    expect(budget(source)).toBe(Infinity);
    viewer.reset();
    expect(budget(viewer)).toBe(MiB);
    viewer.setScrollbackBytes(0);
    viewer.write("\x1bc" + output);
    expect(viewer.screen().history).toBe(0);
    viewer.write(source.replay());
    expect(viewer.screen().history).toBe(0);
    expect(viewer.format()).toBe(source.format());
    none.restore(source.snapshot());
    none.setScrollbackBytes(Infinity);
    none.write(output);
    expect(none.screen().history).toBe(0);
  } finally {
    viewer.dispose();
    source.dispose();
    none.dispose();
  }
});

test("a browser byte change stays between the writes that surround it", async () => {
  const t = await headlessTerminal({ scrollback: 10000, scrollbackBytes: 0 });
  const depths: number[] = [];
  try {
    const write = () => new Promise<void>(done => t.write("line\r\n".repeat(100), () => {
      depths.push(t.getScrollbackLength());
      done();
    }));
    const first = write();
    t.options.scrollbackBytes = MiB;
    const second = write();
    t.options.scrollbackBytes = 0;
    const third = write();
    t.options.scrollbackBytes = Infinity;
    await Promise.all([first, second, third, write()]);
    expect(depths).toEqual([0, 100, 0, 100]);
  } finally {
    t.dispose();
  }
});

test("a scrolled browser keeps the row being read and evicts cached rows at the old offsets", async () => {
  const t = await headlessTerminal({ scrollback: 10000, smoothScrollDuration: 0 });
  t["scrollbar"].dispose(); // No overlay animation without a DOM.
  try {
    await new Promise<void>(done => t.write(output, done));
    t.scrollToLine(7777);
    const row = (i: number) => t.buffer.active.getLine(i)?.translateToString(true);
    expect(row(0)).toBe("record 0");
    expect(row(t.buffer.active.viewportY)).toBe("record 7777");
    t.options.scrollback = 0; // Staged for the next reset.
    t.options.scrollbackBytes = MiB;
    expect(row(t.buffer.active.viewportY)).toBe("record 7777");
    expect(row(0)).toBe("record " + (7977 - t.getScrollbackLength()));
    t.reset();
    t.options.scrollbackBytes = Infinity;
    await new Promise<void>(done => t.write(output, done));
    expect(t.getScrollbackLength()).toBe(0);
  } finally {
    t.dispose();
  }
});

test("the screen emulator uses the same policy", async () => {
  const t = await createTerminalScreen({ rows: 2, columns: 80, maxScrollbackLines: 1000, maxScrollbackBytes: 0 });
  try {
    t.write("old\r\nrecent\r\nlive");
    expect(t.render()).toBe("recent\nlive");
  } finally {
    t.dispose();
  }
});

test("a mirror trim affects new attaches by both snapshot and replay, leaving attached viewers alone", async () => {
  const { host } = await program(false, { mirrorScrollbackBytes: 0 });
  const open = (version?: string) => {
    const page = new Page(host, version);
    page.connect();
    page.up();
    const frame = JSON.parse(page.connection!.down[0]!);
    expect(frame.kind).toBe("attached");
    expect(typeof (version ? frame.snapshot : frame.replay)).toBe("string");
    page.settle();
    return page;
  };
  const early = open();
  try {
    host.ingest("early\r\n".repeat(80));
    early.settle();
    expect(early.screen.screen().history).toBeGreaterThan(0);
    for (const version of [undefined, early.screen.engineVersion]) {
      const first = open(version);
      expect(first.screen.screen().history).toBe(0);
      host.setMirrorScrollbackBytes(MiB);
      host.ingest("later\r\n".repeat(80));
      const middle = open(version);
      expect(middle.screen.screen().history).toBeGreaterThan(0);
      host.setMirrorScrollbackBytes(0);
      const late = open(version);
      expect(late.screen.screen().history).toBe(0);
      expect(late.screen.format()).toBe(middle.screen.format());
      expect(middle.screen.screen().history).toBeGreaterThan(0);
      for (const page of [first, middle, late]) page.screen.dispose();
    }
  } finally {
    early.screen.dispose();
    host.dispose();
  }
});
