import { beforeAll, expect, test } from "bun:test";
import { loadEngine, commandEnded, until, type Engine, type HeadlessTerminal } from "../src/headless/index.ts";
import { Ghostty } from "../src/engine/ghostty.ts";
import { HeadlessTerminal as Core, type TerminalActivity } from "../src/headless/terminal.ts";
import { instantiateModule } from "../src/wasm/compile.ts";
import { BrowserSearch } from "../src/browser-terminal/search.ts";
import { TerminalSearch } from "../src/wasm/search.ts";
import { terminalSelection } from "../src/wasm/selection.ts";
import { withAllocation } from "../src/wasm/alloc.ts";
import { applyServerFrame } from "../src/client/frames.ts";
import { TerminalSessionHost } from "../src/server/index.ts";
import { headlessTerminal } from "./headless-terminal.ts";
import { EventEmitter } from "../src/domain/event-emitter.ts";

let engine: Engine;
beforeAll(async () => { engine = await loadEngine(); });
const tracking = { sessionId: "session", epoch: "live", capacity: 4, maxOutputLength: 256 };
const C = "\x1b]133;C\x07", D = "\x1b]133;D;1\x07";
const query = "\x1b[6n";
const decoder = new TextDecoder();

type Observer = (t: HeadlessTerminal) => void;
const observers: Record<string, Observer> = {
  none() {},
  metadata(t) { t.trackCommands({ ...tracking, maxOutputLength: 0 }); },
  capture(t) { t.trackCommands(tracking); },
  disposed(t) { t.trackCommands(tracking).dispose(); },
  search(t) { t.search("abc"); },
  reads(t) { t.screen({ scrollback: 5 }); t.format(); t.replay(); t.snapshot(); },
  selection(t) {
    t.setSelection({ start: { x: 0, y: 1 }, end: { x: 1, y: 1 }, rectangle: false });
  },
  scroll(t) { t.scroll("top"); t.scroll(1); t.scroll("bottom"); },
  restored(t) { t.restore(t.snapshot()); },
};

function observeResize(rows: number, prefix: string, rest: string, observe: Observer) {
  const t = engine.createTerminal({ columns: 4, rows });
  const replies: string[] = [];
  t.onReply(b => replies.push(decoder.decode(b)));
  try {
    t.write(prefix);
    observe(t);
    t.write(rest);
    t.resize(6, rows);
    t.write(query + "!" + query + D);
    return { screen: t.screen({ scrollback: 100 }), replies, text: t.format({ scrollback: 100 }) };
  } finally { t.dispose(); }
}

for (const [name, observe] of Object.entries(observers)) {
  test("a reader cannot change line breaks, the next write or replies during reflow / " + name, () => {
    const result = observeResize(4, "abcde", C + "\x1b[2K\r\nZ", observe);
    expect(result.text).toBe("abcd\nZ!");
    expect(result.replies).toEqual(["\x1b[2;2R", "\x1b[2;3R"]);
    expect(result).toEqual(observeResize(4, "abcde", C + "\x1b[2K\r\nZ", observers.none));
    for (const stream of ["abcde\x1b[2K\r\n12345", "abcdefghi\x1b[H\x1b[K\n"]) {
      expect(observeResize(2, stream, "", observe)).toEqual(observeResize(2, stream, "", observers.none));
    }
  });
}

test("a live browser search during reflow leaves the following cursor reply unchanged", () => {
  const t = engine.createTerminal({ columns: 4, rows: 4 });
  const bar = new BrowserSearch(new TerminalSearch(t.vt._ghostty.exports, t.vt.handle));
  const replies: string[] = [];
  t.onReply(b => replies.push(decoder.decode(b)));
  try {
    t.write("abcde");
    bar.start("e");
    bar.frame(t.vt, 0);
    bar.move("older");
    t.write(C + "\x1b[2K\r\nZ");
    bar.invalidate();
    t.resize(6, 4);
    bar.frame(t.vt, 0);
    t.write(query + "!" + query + D);
    expect(t.format()).toBe("abcd\nZ!");
    expect(replies).toEqual(["\x1b[2;2R", "\x1b[2;3R"]);
  } finally { bar.free(); t.dispose(); }
});

test("a hidden selection or capture cannot steer primary reflow while the alternate screen is active", () => {
  function run(observed: boolean, resize: boolean) {
    const t = engine.createTerminal({ columns: 4, rows: 3 });
    try {
      if (observed) t.trackCommands(tracking);
      t.write("abcde" + C);
      if (observed) t.setSelection({ start: { x: 0, y: 1 }, end: { x: 1, y: 1 }, rectangle: false });
      t.write("\x1b[2K\r\nZ\x1b[?1049h");
      if (resize) t.resize(6, 3);
      t.write("\x1b[?1049l!" + D);
      const range = terminalSelection(t.vt._ghostty.exports, t.vt.handle);
      expect(!!range).toBe(observed && !resize);
      return t.screen({ scrollback: 8 });
    } finally { t.dispose(); }
  }
  for (const resize of [false, true]) expect(run(true, resize)).toEqual(run(false, resize));
});

test("capturing and waiting on a command preserves live state and query replies at every write split", async () => {
  const data = new TextEncoder().encode("漢字\r\n" + C + "start\rhello😄" + query + D + "\x1b]9;hello\x07" + query);
  async function run(split: number, capture: boolean) {
    const t = engine.createTerminal({ columns: 10, rows: 3, now: () => 1 });
    const stream: unknown[] = [];
    try {
      if (capture) t.trackCommands(tracking);
      t.onReply(b => stream.push(decoder.decode(b)));
      t.onEvent(e => stream.push(e));
      const next = capture && until(t, commandEnded());
      t.write(data.subarray(0, split));
      if (capture) { t.screen(); t.search("hello"); t.format(); t.snapshot(); }
      t.write(data.subarray(split));
      if (next) expect((await next).command.exitCode).toBe(1);
      return { stream, screen: t.screen({ scrollback: 100 }), snapshot: t.snapshot() };
    } finally { t.dispose(); }
  }
  const baseline = await run(0, false);
  for (let split = 0; split <= data.length; split++) expect(await run(split, true)).toEqual(baseline);
});

test("command capture leaves byte boundaries intact around the input scratch capacity", () => {
  const encoder = new TextEncoder();
  for (const length of [4067, 4068, 4069, 4096, 8192]) {
    const bytes = encoder.encode("x".repeat(length - encoder.encode(C + D + "漢").length) + C + "漢" + D);
    const t = engine.createTerminal({ columns: 80, rows: 24 });
    try {
      const history = t.trackCommands(tracking);
      t.write(bytes);
      expect(history.last()?.output).toEqual({ kind: "text", text: "漢", complete: true });
      expect(t.format().endsWith("漢")).toBe(true);
    } finally { t.dispose(); }
  }
});

test("failing to borrow selection scratch cannot drop the next PTY write", async () => {
  const { exports: ex } = await instantiateModule(engine.module);
  let fail = false;
  const t = new Core(Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_wasm_alloc(size) {
      if (!fail) return ex.ghostty_wasm_alloc(size);
      fail = false;
      return 0;
    },
  } }));
  try {
    t.write("A");
    t.setSelection({ start: { x: 0, y: 0 }, end: { x: 0, y: 0 }, rectangle: false });
    fail = true;
    t.write("B");
    expect(fail).toBe(false);
    t.write("C");
    expect(t.format()).toBe("ABC");
  } finally { t.dispose(); }
});

test("selection scratch cannot detach a pending input in the terminal's own memory", async () => {
  const { exports: ex } = await instantiateModule(engine.module);
  let grow = false;
  const t = new Core(Ghostty.fromInstance({ exports: {
    ...ex,
    ghostty_wasm_alloc(size) {
      if (grow) {
        grow = false;
        ex.memory.grow(1);
      }
      return ex.ghostty_wasm_alloc(size);
    },
  } }));
  try {
    t.write("A");
    t.setSelection({ start: { x: 0, y: 0 }, end: { x: 0, y: 0 }, rectangle: false });
    const seen: (string | TerminalActivity)[] = [];
    t.onReply(bytes => seen.push(decoder.decode(bytes)));
    t.onActivity(change => seen.push(change));
    const bytes = new TextEncoder().encode("B\x1b[6n");
    withAllocation(ex, bytes.length, ptr => {
      const input = new Uint8Array(ex.memory.buffer, ptr, bytes.length);
      input.set(bytes);
      grow = true;
      t.write(new Uint8Array());
      expect(grow).toBe(true);
      expect(seen).toEqual([]);
      t.write(input);
      expect(grow).toBe(false);
      expect(input.byteLength).toBe(0);
    });
    expect(seen).toEqual(["\x1b[1;3R", "write"]);
    t.write("C");
    expect(t.format()).toBe("ABC");
  } finally { t.dispose(); }
});

test("an owned event needs only one copy per additional recipient, even under transfer", () => {
  for (const count of [0, 1, 2, 4]) {
    const emitter = new EventEmitter<Uint8Array>();
    const original = new Uint8Array([1, 2, 3]);
    const delivered: Uint8Array[] = [];
    let copies = 0;
    for (let i = 0; i < count; i++) {
      emitter.event(bytes => {
        expect(bytes === original).toBe(i === count - 1);
        delivered.push(structuredClone(bytes, { transfer: [bytes.buffer] }));
      });
    }
    emitter.fireOwned(original, bytes => { copies++; return bytes.slice(); });
    expect(copies).toBe(Math.max(0, count - 1));
    expect(delivered).toHaveLength(count);
    for (const bytes of delivered) expect([...bytes]).toEqual([1, 2, 3]);
  }
});

test("reply delivery isolates transfers across subscription changes and nested writes", () => {
  const t = engine.createTerminal({ columns: 10, rows: 3 });
  const received: string[] = [];
  try {
    const first = t.onReply(bytes => {
      first.dispose();
      second.dispose();
      t.onReply(next => received.push("new " + decoder.decode(next)));
      const owned = structuredClone(bytes, { transfer: [bytes.buffer] });
      received.push("first " + decoder.decode(owned));
      t.write("z" + query);
      throw new Error("transport closed");
    });
    const second = t.onReply(bytes => received.push("second " + decoder.decode(bytes)));
    expect(() => t.write("a" + query + "b" + query)).toThrow("transport closed");
    expect(received).toEqual(["first \x1b[1;2R", "second \x1b[1;2R", "new \x1b[1;3R", "new \x1b[1;4R"]);
    expect(t.screen().lines[0].text).toBe("abz");
  } finally { t.dispose(); }
});

test("one failed listener cannot corrupt or suppress another reader's replies and events", () => {
  const t = engine.createTerminal({ columns: 10, rows: 3 });
  const replies: string[] = [], events: string[] = [];
  try {
    t.onReply(bytes => {
      bytes.fill(0);
      throw new Error("broken recorder");
    });
    t.onReply(bytes => replies.push(decoder.decode(bytes)));
    t.onEvent(event => {
      if (event.type === "command") Reflect.set(event.command, "exitCode", 0);
      Reflect.set(event, "type", "bell");
      throw new Error("broken listener");
    });
    t.onEvent(event => events.push(event.type === "command" ? String(event.command.exitCode) : event.type));
    expect(() => t.write(query + C + "ok" + D + query)).toThrow("broken recorder");
    expect(replies).toEqual(["\x1b[1;1R", "\x1b[1;3R"]);
    expect(events).toEqual(["shell-step", "shell-step", "1"]);
  } finally { t.dispose(); }
});

test("a retained screen cannot poison a later read of an unchanged line", () => {
  const t = engine.createTerminal({ columns: 10, rows: 3 });
  try {
    const pixels = { width: 8, height: 16 };
    t.resize(10, 3, pixels);
    pixels.width = 20;
    expect(Reflect.set(t.cellPixels, "height", 5)).toBe(false);
    expect(t.cellPixels).toEqual({ width: 8, height: 16 });
    t.write("read me\r\n");
    const line = t.screen().lines[0];
    expect(Reflect.set(line, "text", "bad")).toBe(false);
    expect(Reflect.set(line.spans[0], "text", "bad")).toBe(false);
    expect(Reflect.set(line.spans, "length", 0)).toBe(false);
    t.write("next");
    expect(t.screen().lines[0]).toBe(line);
    expect(line.text).toBe("read me");
  } finally { t.dispose(); }
});

test("the exit frame ends work in parse order for both the host and a browser", async () => {
  const viewer = await headlessTerminal();
  const host = await TerminalSessionHost.create({
    sessionId: tracking.sessionId, initialGeometry: { cols: 80, rows: 24 },
    pty: { write() {}, resize() {}, kill() {} },
  });
  try {
    const local = viewer.trackCommands(tracking);
    const remote = host.trackCommands(tracking);
    const data = C + "finished" + D + C + "\x1b]7501;state=blocked:kind=permission:id=build\x07";
    const order: string[] = [];
    viewer.onProgramStatus(s => order.push(s.state));
    host.ingest(data);
    applyServerFrame({ kind: "output", data }, viewer, {}, () => order.push("parsed"));
    host.notifyExit(1);
    await new Promise<void>(done => applyServerFrame({ kind: "exit", code: 1 }, viewer, {
      onExit() { order.push("exit", local.last()?.outcome ?? "missing"); },
    }, done));
    expect(order).toEqual(["blocked", "parsed", "exit", "interrupted"]);
    expect(viewer.programs).toEqual(host.programs);
    expect(local.running).toBeUndefined();
    expect(local.last()?.id).toEqual(remote.last()?.id);
    expect(local.last({ outcome: "failed" })?.output).toEqual(remote.last({ outcome: "failed" })?.output);
  } finally { host.dispose(); viewer.dispose(); }
});
