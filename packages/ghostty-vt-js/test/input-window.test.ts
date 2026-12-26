import { GhosttyTerminalData, GhosttyTerminalWriteStopLayout } from "../src/wasm/abi.ts";
import { expect, test } from "bun:test";
import { Ghostty } from "../src/engine/ghostty.ts";
import { HeadlessTerminal } from "../src/headless/terminal.ts";
import { instantiateEmulator } from "../src/terminal-screen-emulator/wasm-loader.ts";
import { allocateBytes, allocZeroedBytes } from "../src/wasm/alloc.ts";
import { TerminalInput } from "../src/wasm/terminal.ts";

const windowSize = 64 * 1024;
const encoder = new TextEncoder();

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
