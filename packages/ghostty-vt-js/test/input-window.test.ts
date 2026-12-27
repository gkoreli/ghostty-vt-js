import { GhosttyTerminalData, GhosttyTerminalWriteStopLayout } from "../src/wasm/abi.ts";
import { expect, test } from "bun:test";
import { Ghostty } from "../src/engine/ghostty.ts";
import { QueuedBytes } from "../src/domain/bytes.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";
import { allocateBytes, allocZeroedBytes } from "../src/wasm/alloc.ts";
import { TerminalInput } from "../src/wasm/terminal.ts";

const windowSize = 64 * 1024;
const encoder = new TextEncoder();

test("the parser and observers always agree on the intrinsic extent of an input view", async () => {
  for (const capture of [false, true]) {
    const t = new HeadlessTerminal(Ghostty.fromInstance(await instantiateEmulator()), { columns: 40, rows: 3 });
    try {
      if (capture) t.trackCommands({ sessionId: "extent", epoch: "1", capacity: 1, maxOutputLength: 64 });
      const replies: string[] = [];
      let writes = 0, reads = 0;
      t.onReply(bytes => replies.push(new TextDecoder().decode(bytes)));
      t.onActivity(change => { if (change === "write") writes++; });
      class View extends Uint8Array {
        override get length() { reads++; return 7; }
      }
      t.write("1234567");
      t.write(new View([65, 66, 67]));
      const offset = encoder.encode("-Z-").subarray(1, 2);
      Object.defineProperty(offset, "length", { value: 0 });
      t.write(offset);
      const empty = new Uint8Array();
      Object.defineProperty(empty, "length", { value: 1 });
      t.write(empty);
      t.write("\x1b[6n");
      expect(t.screen().lines[0]?.text).toBe("1234567ABCZ");
      expect(replies).toEqual(["\x1b[1;12R"]);
      expect(writes).toBe(4);
      expect(reads).toBe(0);
    } finally { t.dispose(); }
  }
});

test("a resized caller view cannot append bytes during a synchronous clipboard decision", async () => {
  const chunk = encoder.encode("\x1b]52;c;YQ==\x07ok");
  const buffer = new ArrayBuffer(chunk.length, { maxByteLength: 256 });
  const data = new Uint8Array(buffer);
  data.set(chunk);
  const t = new HeadlessTerminal(Ghostty.fromInstance(await instantiateEmulator()), {
    clipboardWrite() {
      buffer.resize(chunk.length + 3);
      data.set(encoder.encode("new"), chunk.length);
      return "success";
    },
  });
  try {
    t.write(data);
    expect(buffer.byteLength).toBe(chunk.length + 3);
    expect(t.screen().lines[0]?.text).toBe("ok");
  } finally { t.dispose(); }
});

test("the signed allocator fits a queued staging window in one WebAssembly page", async () => {
  // Fresh instances prevent a previous allocation from satisfying this request.
  // Re-evaluate the margin on an engine upgrade. It is a tuning choice, not part of the ABI.
  for (const size of [65528, 65529, 65536]) {
    const { exports: ex } = await instantiateEmulator();
    const before = ex.memory.buffer.byteLength;
    const ptr = allocateBytes(ex, size);
    try {
      expect(ex.memory.buffer.byteLength - before).toBe(size === 65528 ? windowSize : 2 * windowSize);
    } finally { ex.ghostty_wasm_free(ptr, size); }
  }
});

test("the input window is bounded, reusable and refreshed after either native call grows memory", async () => {
  const { exports: ex } = await instantiateEmulator();
  const seen: string[] = [];
  let grows: "parse" | "columns" | undefined;
  const input = new TerminalInput({
    ...ex,
    ghostty_terminal_vt_write(_, ptr, length) {
      seen.push(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, ptr, length)));
      if (grows === "parse") ex.memory.grow(1);
    },
    ghostty_terminal_get(_, kind, ptr) {
      expect(kind).toBe(GhosttyTerminalData.COLS);
      if (grows === "columns") ex.memory.grow(1);
      new DataView(ex.memory.buffer).setUint16(ptr, 300 + seen.length, true);
      return 0;
    },
  });
  try {
    expect(input.write(1, "one")).toBe(301);
    const target = input["target"], columns = input["columnView"];
    expect(target?.byteLength).toBe(4096);
    expect(input.write(1, encoder.encode("二"))).toBe(302);
    expect(input["target"]).toBe(target);
    expect(input["columnView"]).toBe(columns);
    grows = "parse";
    expect(input.write(1, "three")).toBe(303);
    expect(input["columnView"]?.buffer).toBe(ex.memory.buffer);
    grows = "columns";
    expect(input.write(1, "four")).toBe(304);
    expect(input["columnView"]?.buffer).toBe(ex.memory.buffer);
    grows = undefined;
    expect(input.write(1, "five")).toBe(305);
    expect(input["target"]?.buffer).toBe(ex.memory.buffer);
    expect(seen).toEqual(["one", "二", "three", "four", "five"]);
  } finally { input.dispose(); }
  expect(input["target"]).toBeUndefined();
  expect(input["columnView"]).toBeUndefined();
});

test("a reused window follows command capture as its native stop record comes and goes", async () => {
  const t = new HeadlessTerminal(Ghostty.fromInstance(await instantiateEmulator()), { columns: 20, rows: 3 });
  const replies: string[] = [];
  try {
    t.onReply(bytes => replies.push(new TextDecoder().decode(bytes)));
    t.write("before\r\n");
    const history = t.trackCommands({ sessionId: "test", epoch: "1", capacity: 1, maxOutputLength: 128 });
    t.write(encoder.encode("\x1b]133;C\x07during\x1b[6n\x1b]133;D;0\x07"));
    expect(history.last()?.output).toEqual({ kind: "text", text: "during", complete: true });
    history.dispose();
    t.write("\r\nafter\x1b[6n");
    expect(replies).toEqual(["\x1b[2;7R", "\x1b[3;6R"]);
    expect(t.format()).toBe("before\nduring\nafter");
  } finally { t.dispose(); }
});

test("burst staging grows to fit and releases on return to the event loop, failure or disposal", async () => {
  const { exports: ex } = await instantiateEmulator();
  const live = new Map<number, number>();
  const sizes: number[] = [];
  let fail = false;
  let transfers = 0;
  const input = new TerminalInput({
    ...ex,
    ghostty_wasm_alloc(size) {
      if (fail) return 0;
      const ptr = ex.ghostty_wasm_alloc(size);
      sizes.push(size);
      live.set(ptr, size);
      return ptr;
    },
    ghostty_wasm_free(ptr, size) {
      expect(live.get(ptr)).toBe(size);
      live.delete(ptr);
      ex.ghostty_wasm_free(ptr, size);
    },
    ghostty_terminal_vt_write(_, ptr, length) {
      expect(new Uint8Array(ex.memory.buffer, ptr, length).every(byte => byte === 65)).toBe(true);
      if (++transfers === 1) ex.memory.grow(1);
    },
    ghostty_terminal_get(_, kind, ptr) {
      expect(kind).toBe(GhosttyTerminalData.COLS);
      new DataView(ex.memory.buffer).setUint16(ptr, 80, true);
      return 0;
    },
  });
  const write = (size: number) => input.write(1, new QueuedBytes(size).fill(65));
  try {
    for (let i = 0; i < 32; i++) expect(write(31000 + i)).toBe(80);
    expect(sizes).toEqual([32760]);
    expect(write(2 * windowSize + 3)).toBe(80);
    expect(transfers).toBe(35);
    expect(sizes).toEqual([32760, 65528]);
    expect(live.size).toBe(1);
    await Promise.resolve();
    expect(live.size).toBe(0);
    write(4100);
    fail = true;
    expect(() => write(16000)).toThrow(/OUT_OF_MEMORY/);
    expect(live.size).toBe(0);
    fail = false;
    write(16000);
    expect(live.size).toBe(1);
    input.dispose();
    await Promise.resolve();
    expect(live.size).toBe(0);
    expect(sizes).toEqual([32760, 65528, 8184, 16376]);
  } finally { input.dispose(); }
});

test("the last UTF-8 window advances by UTF-16 input units even when the text fits by character count", async () => {
  const t = new HeadlessTerminal(Ghostty.fromInstance(await instantiateEmulator()));
  try {
    const replies: string[] = [];
    t.onReply(bytes => replies.push(new TextDecoder().decode(bytes)));
    t.write("漢".repeat(24000) + "\x1b[H!\x1b[6n");
    expect(replies).toEqual(["\x1b[1;2R"]);
  } finally { t.dispose(); }
});

test("one bounded borrow stages a long write, even across growth and transferred input", async () => {
  const { exports: ex } = await instantiateEmulator();
  const text = ("x".repeat(windowSize - 1) + "👩🏽‍💻東\ud800\u0000a\udc00").repeat(5);
  const expected = encoder.encode(text);
  for (const binary of [false, true]) {
    const data = binary ? new Uint8Array(expected) : text;
    const chunks: Uint8Array[] = [];
    const sizes: number[] = [];
    const released: number[] = [];
    const input = new TerminalInput({
      ...ex,
      ghostty_wasm_alloc(size) {
        sizes.push(size);
        return ex.ghostty_wasm_alloc(size);
      },
      ghostty_wasm_free(ptr, size) {
        released.push(size);
        ex.ghostty_wasm_free(ptr, size);
      },
      ghostty_terminal_vt_write(_, ptr, length) {
        chunks.push(new Uint8Array(ex.memory.buffer, ptr, length).slice());
        if (chunks.length === 1 && typeof data !== "string") structuredClone(data, { transfer: [data.buffer] });
        ex.memory.grow(1);
      },
      ghostty_terminal_get(_, kind, ptr) {
        expect(kind).toBe(GhosttyTerminalData.COLS);
        new DataView(ex.memory.buffer).setUint16(ptr, 132, true);
        return 0;
      },
    });
    expect(input.write(1, data)).toBe(132);
    expect(sizes).toEqual([windowSize]);
    expect(released).toEqual(sizes);
    expect(chunks.length).toBeGreaterThan(1);
    expect(Buffer.concat(chunks).equals(expected)).toBe(true);
    input.dispose();
  }
});

test("a clipboard decision can transfer the input without losing the write notification", async () => {
  for (const length of [0, windowSize - 6, windowSize + 8]) {
    const data = encoder.encode("\0".repeat(length) + "\x1b]52;c;YQ==\x07after");
    const t = new HeadlessTerminal(Ghostty.fromInstance(await instantiateEmulator()), {
      clipboardWrite() {
        structuredClone(data, { transfer: [data.buffer] });
        return "success";
      },
    });
    try {
      const seen: string[] = [];
      t.onActivity(change => { if (change === "write") seen.push(t.screen().lines[0]!.text); });
      t.write(data);
      expect(data.length).toBe(0);
      expect(seen).toEqual(["after"]);
    } finally { t.dispose(); }
  }
});

test("a staged OSC boundary is still one activity and captures before a same-write redraw", async () => {
  const ghostty = Ghostty.fromInstance(await instantiateEmulator());
  const capacity = windowSize - GhosttyTerminalWriteStopLayout.size;
  const mark = "\x1b]133;C\x1b\\";
  const rest = "answer 漢字\r\n\x1b]133;D;0\x07\x1b[2J\x1b[Hdone\x1b[6n\x1b[3;";
  for (let split = 0; split <= mark.length; split++) {
    const t = new HeadlessTerminal(ghostty);
    try {
      const history = t.trackCommands({ sessionId: "window", epoch: "1", capacity: 1, maxOutputLength: 64 });
      const replies: string[] = [];
      let writes = 0;
      t.onActivity(change => { if (change === "write") writes++; });
      t.onReply(bytes => replies.push(new TextDecoder().decode(bytes)));
      const data = "\x00".repeat(capacity - split) + mark + rest;
      t.write(split % 2 ? encoder.encode(data) : data);
      expect(writes).toBe(1);
      expect(history.last()?.output).toEqual({ kind: "text", text: "answer 漢字", complete: true });
      const snapshot = t.snapshot();
      t.restore(snapshot);
      t.write("2H!\x1b[6n");
      expect(replies).toEqual(["\x1b[1;5R", "\x1b[3;3R"]);
      expect(t.screen().lines[2]!.text).toBe(" !");
    } finally { t.dispose(); }
  }
});

test("allocation failure and wasm32 overflow cannot zero the null address or feed a partial write", async () => {
  const { exports: ex } = await instantiateEmulator();
  const sentinel = new Uint8Array(ex.memory.buffer, 0, 16);
  sentinel.fill(123);
  let attempts = 0;
  const fail = { ...ex, ghostty_wasm_alloc() { attempts++; return 0; } };
  expect(() => allocateBytes(fail, 2 ** 32)).toThrow(RangeError);
  expect(attempts).toBe(0);
  expect(() => allocZeroedBytes(fail, 16)).toThrow(/OUT_OF_MEMORY/);
  expect(sentinel.every(byte => byte === 123)).toBe(true);
  const input = new TerminalInput(fail);
  expect(() => input.write(1, "a")).toThrow(/OUT_OF_MEMORY/);
  expect(() => input.write(1, "a".repeat(windowSize * 2))).toThrow(/OUT_OF_MEMORY/);
  expect(attempts).toBe(3);
  input.dispose();
});
