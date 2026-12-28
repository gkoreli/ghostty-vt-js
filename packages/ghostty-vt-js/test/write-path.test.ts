import { expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ghostty } from "../src/engine/ghostty.ts";
import { TerminalWriteBuffer, WriteBuffer } from "../src/browser-terminal/write-buffer.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";

test("a burst moves no more queue slots than it retires, even across yields", () => {
  jest.useFakeTimers();
  const parsed: number[] = [];
  const completed: number[] = [];
  let clock = 0;
  const queue = new WriteBuffer<number>(i => {
    parsed.push(i);
    // Yield first with most of the burst pending, then with a short tail.
    if (i === 99 || i === 799) clock += 20;
  }, () => clock);
  try {
    for (let i = 0; i < 1000; i++) queue.write(i, () => completed.push(i));
    jest.runOnlyPendingTimers();
    expect(queue.pending).toBe(900);
    // The consumed prefix has released its references without shifting the 900 live entries.
    expect(queue["queue"].length).toBe(1000);
    expect(queue["callbacks"].length).toBe(1000);
    expect(queue["queue"][99]).toBeUndefined();
    expect(queue["callbacks"][99]).toBeUndefined();
    jest.runOnlyPendingTimers();
    expect(queue.pending).toBe(200);
    expect(queue["queue"].length).toBe(200);
    expect(queue["callbacks"].length).toBe(200);
    queue.write(1000, () => completed.push(1000));
    jest.runAllTimers();
    expect(parsed).toEqual(Array.from({ length: 1001 }, (_, i) => i));
    expect(completed).toEqual(parsed);
    expect(queue.idle).toBe(true);
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});

test("a fractional slice uses elapsed time and yields at its exact deadline", () => {
  jest.useFakeTimers();
  let now = 0.875;
  const parsed: number[] = [];
  const queue = new WriteBuffer<number>(i => {
    parsed.push(i);
    now += i === 1 ? 11.25 : 0.75;
  }, () => now);
  try {
    for (const n of [1, 2, 3]) queue.write(n);
    jest.runOnlyPendingTimers();
    expect(parsed).toEqual([1, 2]);
    expect(queue.pending).toBe(1);
    jest.runAllTimers();
    expect(parsed).toEqual([1, 2, 3]);
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});

test("pending terminal output excludes ordered actions, including on reentry and failure", () => {
  jest.useFakeTimers();
  const pending: boolean[] = [];
  const queue = new TerminalWriteBuffer(() => pending.push(queue.hasPendingOutput));
  try {
    queue.write(() => {
      pending.push(queue.hasPendingOutput);
      queue.writeOutput("tail");
      pending.push(queue.hasPendingOutput);
      throw Error("interrupted action");
    });
    expect(queue.hasPendingOutput).toBe(false);
    expect(() => jest.runOnlyPendingTimers()).toThrow("interrupted action");
    expect(queue.hasPendingOutput).toBe(true);
    queue.write(() => pending.push(queue.hasPendingOutput));
    queue.writeOutput(new Uint8Array(1));
    queue.write(() => pending.push(queue.hasPendingOutput));
    jest.runAllTimers();
    expect(pending).toEqual([false, true, true, true, false, false]);
    expect(queue.hasPendingOutput).toBe(false);
    queue.writeOutput("discard");
    queue.dispose();
    expect(queue.hasPendingOutput).toBe(false);
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});

test("only retired chunks can back the next queued snapshot, even under reentry or failure", () => {
  jest.useFakeTimers();
  const seen: (number | string)[] = [];
  const storage: ArrayBufferLike[] = [];
  const data = new Uint8Array(8192);
  const queue = new TerminalWriteBuffer(chunk => {
    if (typeof chunk === "string") throw Error("expected bytes");
    storage.push(chunk.buffer);
    seen.push(chunk[0]!, chunk.at(-1)!, chunk.length);
    if (chunk[0] === 1) {
      queue.writeOutput(data.fill(3));
      expect(chunk.every(value => value === 1)).toBe(true);
    }
    if (chunk[0] === 2) throw Error("listener");
  });
  try {
    queue.writeOutput(data.fill(1));
    queue.writeOutput(data.fill(2));
    queue.write(() => seen.push("boundary"));
    data.fill(0);
    expect(() => jest.runOnlyPendingTimers()).toThrow("listener");
    queue.writeOutput(data.fill(4).subarray(1, 8191));
    structuredClone(data, { transfer: [data.buffer] });
    jest.runAllTimers();
    expect(seen).toEqual([1, 1, 8192, 2, 2, 8192, "boundary", 3, 3, 8192, 4, 4, 8190]);
    expect(new Set(storage.slice(0, 3)).size).toBe(3);
    expect(storage[3]).toBe(storage[1]);
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});

test("an overridable view length cannot expose retired bytes or truncate a queued transfer", () => {
  jest.useFakeTimers();
  const seen: Uint8Array[] = [];
  const queue = new TerminalWriteBuffer(chunk => {
    if (typeof chunk === "string") throw Error("expected bytes");
    seen.push(new Uint8Array(chunk));
  });
  try {
    for (const size of [8188, 8192]) {
      queue.writeOutput(new Uint8Array(8192).fill(65));
      jest.runAllTimers();
      let reads = 0;
      class View extends Uint8Array {
        override get length() {
          reads++;
          return size === 8188 ? 8192 : 8188;
        }
      }
      const view = new View(size).fill(66);
      queue.writeOutput(view);
      view.fill(0);
      jest.runAllTimers();
      expect(seen.at(-1)?.length).toBe(size);
      expect(seen.at(-1)?.every(b => b === 66)).toBe(true);
      expect(reads).toBe(0);
    }
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});

test("a shared length-tracking view gets a single snapshot independent of the spare list", () => {
  jest.useFakeTimers();
  const seen: Uint8Array[] = [];
  const queue = new TerminalWriteBuffer(chunk => {
    if (typeof chunk === "string") throw Error("expected bytes");
    seen.push(chunk);
  });
  try {
    const shared = new SharedArrayBuffer(8192, { maxByteLength: 16384 });
    const view = new Uint8Array(shared).fill(66);
    queue.writeOutput(new Uint8Array(8192));
    jest.runAllTimers();
    queue.writeOutput(view);
    shared.grow(16384);
    view.fill(0);
    jest.runAllTimers();
    expect(seen[1]?.buffer).not.toBe(seen[0]?.buffer);
    expect(seen[1]?.length).toBe(8192);
    expect(seen[1]?.every(b => b === 66)).toBe(true);
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});

test("the spare byte budget bounds reuse without capping the queue or padding short input", () => {
  jest.useFakeTimers();
  const storage = new Set<ArrayBufferLike>();
  let reused = 0;
  const queue = new TerminalWriteBuffer(chunk => {
    if (typeof chunk === "string") throw Error("expected bytes");
    if (storage.has(chunk.buffer)) reused++;
    storage.add(chunk.buffer);
    expect(chunk.buffer.byteLength).toBeLessThanOrEqual(2 * chunk.length);
  });
  try {
    const chunk = new Uint8Array(65536);
    for (let i = 0; i < 40; i++) queue.writeOutput(chunk);
    jest.runAllTimers();
    expect(storage.size).toBe(40);
    for (let i = 0; i < 40; i++) queue.writeOutput(chunk);
    jest.runAllTimers();
    expect(reused).toBe(32);
    queue.writeOutput(chunk.subarray(0, 4096));
    queue.writeOutput(chunk.subarray(0, 3));
    jest.runAllTimers();
    expect(reused).toBe(32);
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});

async function load() {
  const wasm = readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"));
  return (await instantiateModule(await compileFromBytes(wasm))).exports;
}

test("short writes share one allocation per terminal, preserve byte boundaries and survive memory growth", async () => {
  const ex = await load();
  const allocations = new Map<number, number>();
  const writes: Uint8Array[] = [];
  let count = 0;
  const ghostty = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_wasm_alloc(size) {
      const ptr = ex.ghostty_wasm_alloc(size);
      allocations.set(ptr, size);
      count++;
      return ptr;
    },
    ghostty_wasm_free(ptr, size) {
      expect(allocations.get(ptr)).toBe(size);
      allocations.delete(ptr);
      ex.ghostty_wasm_free(ptr, size);
    },
    ghostty_terminal_vt_write(handle, ptr, length) {
      writes.push(new Uint8Array(ex.memory.buffer, ptr, length).slice());
      ex.ghostty_terminal_vt_write(handle, ptr, length);
    },
  } });
  const t = ghostty.createTerminal();
  try {
    const start = count;
    t.write("");
    t.write(new Uint8Array());
    expect(count).toBe(start);
    const encoder = new TextEncoder();
    const inputs = [
      "hello", "東".repeat(1365), "a", "👋e\u0301", "\ud800", "\udc00",
      new Uint8Array([0, 0xf0, 0x9f, 0]).subarray(1, 3), new Uint8Array([0x99, 0x82]),
      new Uint8Array(4096),
    ];
    for (const chunk of inputs) {
      t.write(chunk);
      ex.memory.grow(1);
    }
    expect(count - start).toBe(1);
    const large = ["東".repeat(1366), new Uint8Array(4097).fill(65)];
    for (const chunk of large) t.write(chunk);
    expect(allocations.size).toBe(1);
    t.write("end");
    expect(count - start).toBe(3);
    expect(writes).toEqual([...inputs, ...large, "end"].map(d => typeof d === "string" ? encoder.encode(d) : d));
  } finally {
    t.dispose();
    t.dispose();
  }
  expect(allocations.size).toBe(0);
});

test("a write from the same WASM memory survives allocation growing that memory", async () => {
  const ex = await load();
  let grow = false;
  const ghostty = Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_wasm_alloc(size) {
      if (grow) ex.memory.grow(1);
      return ex.ghostty_wasm_alloc(size);
    },
  } });
  const t = ghostty.createTerminal();
  const ptr = ex.ghostty_wasm_alloc(4097);
  try {
    grow = true;
    for (const size of [1, 4097]) {
      const data = new Uint8Array(ex.memory.buffer, ptr, size);
      data.fill(0);
      data[0] = 65;
      // The true backing buffer determines whether the allocation can detach it.
      Object.defineProperty(data, "buffer", { get() { throw Error("shadowed buffer"); } });
      t.write(data);
    }
    grow = false;
    expect(t.getCursor().x).toBe(2);
  } finally {
    ex.ghostty_wasm_free(ptr, 4097);
    t.dispose();
  }
});

test("a hidden page drains by messages, which its browser does not hold back as it does timers", async () => {
  const timers = globalThis.setTimeout;
  const page = Object.getOwnPropertyDescriptor(globalThis, "document");
  const document = { hidden: true };
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  let started = 0;
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => { started++; return timers(...args); }) as typeof setTimeout;
  const parsed: number[] = [];
  let clock = 0;
  const queue = new WriteBuffer<number>((i) => {
    parsed.push(i);
    // Longer than a slice, so every chunk takes a turn of its own.
    clock += 13;
  }, () => clock);
  const drained = (i: number) => new Promise<void>((resolve) => queue.write(i, resolve));
  try {
    queue.write(0);
    expect(parsed).toEqual([]);
    queue.write(1);
    await drained(2);
    expect(parsed).toEqual([0, 1, 2]);
    expect(started).toBe(0);
    // Back in front, it leaves room for frames again.
    document.hidden = false;
    await drained(3);
    expect(started).toBe(1);
    // A queue that is given up keeps no port open and parses nothing more.
    document.hidden = true;
    queue.write(4);
    queue.dispose();
    await new Promise((resolve) => timers(resolve, 20));
    expect(parsed).toEqual([0, 1, 2, 3]);
  } finally {
    queue.dispose();
    globalThis.setTimeout = timers;
    if (page) Object.defineProperty(globalThis, "document", page);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("a listener that throws loses nobody else's output", () => {
  jest.useFakeTimers();
  const parsed: string[] = [];
  const queue = new WriteBuffer<string>((data) => {
    parsed.push(data);
    if (data === "bad") throw new Error("a listener's");
  });
  try {
    for (const data of ["a", "bad", "b"]) queue.write(data);
    expect(() => jest.runOnlyPendingTimers()).toThrow("a listener's");
    jest.runAllTimers();
    expect(parsed).toEqual(["a", "bad", "b"]);
    expect(queue.idle).toBe(true);
    queue.write("c");
    jest.runAllTimers();
    expect(parsed.at(-1)).toBe("c");
  } finally {
    queue.dispose();
    jest.useRealTimers();
  }
});
