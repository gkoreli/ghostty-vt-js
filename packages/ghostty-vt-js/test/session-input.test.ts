// A numbered key belongs to the stream once the PTY adapter has accepted it.
// Exercise the wire as well as the callback. Reconnecting must neither retry an
// ambiguous write nor turn a later part of the same command into a new command.
import { afterEach, expect, test } from "bun:test";
import type { TerminalServerFrame } from "../src/protocol/index.ts";
import { TYPING_RUN_MS } from "../src/protocol/typed-input.ts";
import { TerminalSessionHost, type PtyHandle, type TerminalClient } from "../src/server/index.ts";
import { engine, GRID, Page } from "./session-network.ts";

const small = { cols: 20, rows: 4 };
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const release of cleanup.splice(0)) release();
});

async function session(pty: Partial<PtyHandle> = {}) {
  const writes: string[] = [];
  const host = await TerminalSessionHost.create({
    sessionId: "s",
    engine,
    initialGeometry: GRID,
    pty: {
      write(data) {
        writes.push(data);
      },
      resize() {},
      kill() {},
      ...pty,
    },
  });
  const page = new Page(host);
  cleanup.push(() => {
    page.screen.dispose();
    host.dispose();
  });
  page.connect();
  page.settle();
  return { host, page, writes, client: page.connection!.client };
}

function frames(page: Page): TerminalServerFrame[] {
  return page.connection!.down.map((raw) => JSON.parse(raw));
}

function reconnect(page: Page) {
  page.cut();
  page.connect();
  page.up();
  const attached = frames(page)[0];
  if (attached?.kind !== "attached") throw new Error("Missing reattach");
  page.settle();
  return attached.inputApplied;
}

const key = (seq: number, data: string) => ({ kind: "input", data, seq }) as const;

test("a silent write is confirmed on reconnect, an input lost in transit is retried once", async () => {
  for (const delivered of [true, false]) {
    const { page, writes } = await session();
    page.type("x");
    if (delivered) page.up();
    expect(reconnect(page)).toBe(delivered ? 1 : 0);
    expect(writes).toEqual(["x"]);
    expect(page.lost).toBe(0);
  }
});

for (const accepted of [false, true]) {
  test(
    "a throw " + (accepted ? "after" : "before") + " acceptance reports uncertainty and retires the typing run",
    async () => {
      const failure = new Error("adapter failure");
      const attempts: string[] = [];
      const received: string[] = [];
      const { host, page, client } = await session({
        write(data) {
          attempts.push(data);
          if (data === "middle") {
            if (accepted) received.push(data);
            throw failure;
          }
          received.push(data);
        },
      });
      page.type("first");
      page.up();
      host.ingest("ok");
      page.settle();
      page.type("middle");
      page.type("tail");
      expect(() => page.up()).toThrow(failure);
      expect(frames(page)).toContainEqual({ kind: "error", message: expect.stringMatching(/input/i) });
      page.up();
      host.handle(client, key(2, "middle"));
      host.ingest("output");
      expect(frames(page).some((f) => "inputApplied" in f && f.inputApplied === 2)).toBe(false);
      expect(reconnect(page)).toBeNull();
      expect(page.lost).toBe(1);
      page.type("more tail");
      page.settle();
      expect(attempts).toEqual(["first", "middle"]);
      expect(received).toEqual(accepted ? ["first", "middle"] : ["first"]);
      page.clock += TYPING_RUN_MS;
      page.type("new");
      page.settle();
      expect(reconnect(page)).toBe(1);
      expect(attempts).toEqual(["first", "middle", "new"]);
      expect(page.lost).toBe(1);
    },
  );
}

test("losing the first reset frame cannot turn an uncertain write into a retry", async () => {
  const attempted: string[] = [];
  const { page } = await session({
    write(data) {
      attempted.push(data);
      if (attempted.length === 1) throw new Error("unknown");
    },
  });
  page.type("x");
  expect(() => page.up()).toThrow("unknown");
  page.cut();
  page.connect();
  page.up();
  expect(frames(page)[0]).toMatchObject({ kind: "attached", inputApplied: null });
  expect(reconnect(page)).toBeNull();
  expect(attempted).toEqual(["x"]);
  expect(page.lost).toBe(1);
  // The replacement screen has now been applied. A later outage must
  // preserve fresh typing even if no new key has reached the host yet.
  page.cut();
  page.clock += TYPING_RUN_MS;
  page.type("new");
  expect(reconnect(page)).toBe(0);
  expect(attempted).toEqual(["x", "new"]);
  expect(page.lost).toBe(1);
});

test("an input-driven resize and synchronous echo cannot acknowledge the pending key", async () => {
  const seen: TerminalServerFrame[] = [];
  const writes: string[] = [];
  const client: TerminalClient = { send: (f) => seen.push(f) };
  const { host } = await session({
    write(data) {
      if (data === "second") host.ingest("echo");
      writes.push(data);
    },
  });
  host.attach(client, GRID, false, undefined, { viewer: "desk", canDeferQueries: true });
  host.handle(client, key(1, "first"));
  host.attach({ send() {} }, small);
  seen.length = 0;
  host.handle(client, key(2, "second"));
  expect(writes).toEqual(["first", "second"]);
  expect(seen.map((f) => f.kind)).toEqual(["geometry", "output"]);
  expect(seen.every((f) => !("inputApplied" in f) || f.inputApplied !== 2)).toBe(true);
  host.ingest("after");
  expect(seen.at(-1)).toMatchObject({ kind: "output", inputApplied: 2 });
});

test("exit from resize cancels the pending key without claiming delivery, including on reattach", async () => {
  let armed = false;
  const { host, page, writes, client } = await session({
    resize() {
      if (armed) host.notifyExit(4);
    },
  });
  host.attach({ send() {} }, small);
  page.settle();
  armed = true;
  page.type("X");
  page.up();
  host.handle(client, key(2, "Y"));
  host.ingest("tail\x1b[6n");
  expect(frames(page).some((f) => "inputApplied" in f && f.inputApplied === 1)).toBe(false);
  expect(frames(page).filter((f) => f.kind === "exit")).toHaveLength(1);
  page.settle();
  expect(page.screen.screen()).toEqual(host.screen());
  expect(reconnect(page)).toBe(0);
  expect(writes).toEqual([]);
  expect(host.format()).toBe("tail");
});

test("a failed size decision before the write leaves input retryable", async () => {
  const { host, page, writes } = await session();
  let fail = false;
  host.setSizePolicy((proposals) => {
    if (fail) throw new Error("no size");
    return proposals.at(-1)!.viewport;
  });
  host.attach({ send() {} }, small);
  page.settle();
  fail = true;
  page.type("one");
  page.type("two");
  expect(() => page.up()).toThrow("no size");
  expect(writes).toEqual([]);
  fail = false;
  expect(reconnect(page)).toBe(0);
  expect(writes).toEqual(["one", "two"]);
  expect(page.lost).toBe(0);
});

test("a viewer replaced during resize can replay the unattempted key on its new connection", async () => {
  let replace = false;
  const { host, client, page, writes } = await session({
    resize() {
      if (!replace) return;
      replace = false;
      expect(reconnect(page)).toBe(0);
    },
  });
  host.attach({ send() {} }, small);
  page.settle();
  replace = true;
  page.type("one");
  page.up();
  host.handle(client, key(2, "stale"));
  expect(writes).toEqual(["one"]);
  expect(reconnect(page)).toBe(1);
});

test("reattaching from a synchronous echo cannot acknowledge early or write the retry twice", async () => {
  const writes: string[] = [];
  let during: number | null | undefined;
  const { host, page } = await session({
    write(data) {
      if (!writes.length) {
        host.ingest("echo");
        during = reconnect(page);
      }
      writes.push(data);
    },
  });
  page.type("one");
  page.type("two");
  page.up();
  expect(during).toBe(0);
  expect(writes).toEqual(["one", "two"]);
  expect(reconnect(page)).toBe(2);
});

test("a write can end the program before it returns successfully", async () => {
  const writes: string[] = [];
  const { host, page } = await session({
    write(data) {
      host.notifyExit(0);
      writes.push(data);
    },
  });
  page.type("exit");
  page.up();
  expect(frames(page)).toMatchObject([{ kind: "exit", code: 0 }]);
  expect(frames(page).some((f) => "inputApplied" in f && f.inputApplied === 1)).toBe(false);
  expect(reconnect(page)).toBe(1);
  expect(writes).toEqual(["exit"]);
});

test("a geometry frame sent before a throw reports at most the previous accepted sequence", async () => {
  let calls = 0;
  const { host, page } = await session({
    write() {
      calls++;
      throw new Error("adapter failed");
    },
  });
  host.attach({ send() {} }, small);
  page.settle();
  page.type("x");
  expect(() => page.up()).toThrow("adapter failed");
  expect(frames(page).find((f) => f.kind === "geometry")).not.toHaveProperty("inputApplied");
  expect(reconnect(page)).toBeNull();
  expect(page.lost).toBe(1);
  expect(calls).toBe(1);
});

test("disposing the host from resize prevents the pending write and any later PTY operations", async () => {
  let armed = false;
  const { host, page, writes } = await session({
    resize() {
      if (armed) host.dispose();
    },
  });
  host.attach({ send() {} }, small);
  page.settle();
  armed = true;
  page.type("x");
  page.up();
  host.ingest("tail\x1b[6n");
  expect(writes).toEqual([]);
  expect(host.clientCount).toBe(0);
});

test("during resize a duplicate is ignored and a following key waits for the first write", async () => {
  let armed = false;
  const { host, client, writes } = await session({
    resize() {
      if (!armed) return;
      host.handle(client, key(1, "duplicate"));
      host.handle(client, key(2, "next"));
    },
  });
  host.attach({ send() {} }, small);
  armed = true;
  host.handle(client, key(1, "first"));
  expect(writes).toEqual(["first", "next"]);
});

test("inside a PTY write neither duplicate nor successor can overtake it", async () => {
  const got: string[] = [];
  const { host, client, page } = await session({
    write(data) {
      if (data === "first") {
        host.handle(client, key(1, "duplicate"));
        host.handle(client, key(2, "second"));
        host.handle(client, key(2, "duplicate"));
      }
      got.push(data);
    },
  });
  host.handle(client, key(1, "first"));
  expect(got).toEqual(["first", "second"]);
  host.ingest("now");
  expect(frames(page).at(-1)).toMatchObject({ inputApplied: 2 });
});

test("a failed write drops nested typing from this viewer only and preserves PTY replies", async () => {
  const got: string[] = [];
  const other = { send() {} };
  const { host, client } = await session({
    write(data) {
      if (data === "first") {
        host.handle(client, key(2, "tail"));
        host.handle(other, key(1, "peer"));
        throw new Error("broken");
      }
      got.push(data);
    },
  });
  host.attach(other, GRID, false, undefined, { viewer: "peer", canDeferQueries: true });
  expect(() => host.handle(client, key(1, "first"))).toThrow("broken");
  host.ingest("abc\x1b[6n");
  host.handle(other, key(2, "again"));
  expect(got).toEqual(["peer", "\x1b[1;4R", "again"]);
});
