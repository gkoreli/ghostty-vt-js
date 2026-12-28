import { afterEach, expect, test } from "bun:test";
import { commandEnded } from "../src/headless/index.ts";
import { bytesFromWire, type TerminalServerFrame } from "../src/protocol/index.ts";
import { CONFIRM_EVERY } from "../src/server/delivery.ts";
import type { TerminalClient, TerminalSessionHost } from "../src/server/index.ts";
import { OutputStream, ProcessOutput } from "../src/server/output.ts";
import { engine, GRID, Page, program, random } from "./session-network.ts";

const encoder = new TextEncoder();
const encode = (text: string) => encoder.encode(text);
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const release of cleanup.splice(0)) release();
});

async function session() {
  const result = await program(false);
  cleanup.push(() => result.host.dispose());
  return result;
}

function frames(page: Page): TerminalServerFrame[] {
  return page.connection!.down.map((text) => JSON.parse(text));
}

/** The real viewer and host, with a JSON round trip on the way in both directions. */
function open(host: TerminalSessionHost, bytes: boolean, snapshot = false) {
  const page = new Page(host, snapshot ? host["mirror"].engineVersion : "other");
  cleanup.push(() => page.screen.dispose());
  page.connect(GRID, bytes);
  page.up();
  const attached = frames(page)[0];
  if (attached?.kind !== "attached") throw new Error("missing screen");
  page.settle();
  return { page, attached };
}

function outputs(page: Page) {
  return frames(page).filter((frame) => frame.kind === "output");
}

test("byte clients keep every packet, including invalid UTF-8, a real replacement character and a BOM", async () => {
  const { host } = await session();
  const modern = open(host, true).page;
  const old = open(host, false).page;
  const direct = engine.createTerminal({ columns: GRID.cols, rows: GRID.rows });
  cleanup.push(() => direct.dispose());
  const chunks = [encode("\ufeff"), Uint8Array.of(0xff), encode("�"), Uint8Array.of(0, 0x80), encode("💡")];
  for (const data of chunks) {
    direct.write(data);
    host.ingest(data);
  }
  const original = outputs(modern);
  expect(original.map((f) => f.encoding)).toEqual(chunks.map(() => "base64"));
  expect(original.map((f) => bytesFromWire(f.data))).toEqual(chunks);
  expect(original[1]!.data).not.toEqual(original[2]!.data);
  expect(outputs(old).map((f) => f.data)).toEqual(["\ufeff", "�", "�", "\0�", "💡"]);
  expect(outputs(old).every((f) => !("encoding" in f))).toBe(true);
  modern.settle();
  old.settle();
  expect(host.screen()).toEqual(direct.screen());
  expect(modern.screen.screen()).toEqual(direct.screen());
});

test("every cut of a UTF-8 character resumes exactly once on live output, snapshot and VT replay", async () => {
  for (const char of ["é", "界", "💡", "\ufeff"]) {
    const encoded = encode(char);
    for (let cut = 1; cut < encoded.length; cut++) {
      const { host } = await session();
      const a = open(host, true).page;
      const b = open(host, false).page;
      host.ingest("before");
      for (const byte of encoded.subarray(0, cut)) host.ingest(Uint8Array.of(byte));
      host.ingest("");
      host.ingest(new Uint8Array());
      expect(host.format()).toBe("before");
      const snapshot = open(host, true, true);
      const replay = open(host, true);
      const legacy = open(host, false, true);
      const legacyReplay = open(host, false);
      expect(snapshot.attached.snapshot).toBeString();
      expect(replay.attached).toMatchObject({ encoding: "base64" });
      expect(bytesFromWire(replay.attached.replay!)).toEqual(host.serializeBytes());
      expect(host.serializeBytes().slice(-cut)).toEqual(encoded.slice(0, cut));
      expect(legacy.attached.snapshot).toBeUndefined();
      expect(legacy.attached.replay).toBe(host.serialize());
      expect(legacyReplay.attached.replay).toBe(host.serialize());
      for (const byte of encoded.subarray(cut)) host.ingest(Uint8Array.of(byte));
      host.ingest("after");
      expect(
        outputs(b)
          .map((f) => f.data)
          .join(""),
      ).toBe("before" + char + "after");
      for (const page of [a, b, snapshot.page, replay.page, legacy.page, legacyReplay.page]) {
        page.settle();
        expect(page.connection).not.toBeNull();
        expect(page.screen.screen()).toEqual(host.screen());
      }
      expect(open(host, false, true).attached.snapshot).toBeString();
    }
  }
});

test("a late legacy viewer gets the whole character even when its beginning had no consumers", async () => {
  const { host } = await session();
  const data = encode("Z🚀");
  host.ingest(data.subarray(0, 3));
  const first = open(host, false, true);
  host.ingest(data.subarray(3, 4));
  const second = open(host, false, true);
  host.ingest(data.subarray(4));
  for (const { page } of [first, second]) {
    expect(
      outputs(page)
        .map((f) => f.data)
        .join(""),
    ).toBe("🚀");
    page.settle();
    expect(page.screen.format()).toBe("Z🚀");
  }
  expect(open(host, false, true).attached.snapshot).toBeString();
});

test("the byte replay contains the exact unfinished OSC, even when it holds malformed bytes", async () => {
  const { host } = await session();
  const prefix = Uint8Array.of(27, 93, 50, 59, 0xff, 0xf0, 0x9f);
  host.ingest(prefix);
  const modern = open(host, true);
  const snapshot = open(host, true, true);
  const old = open(host, false, true);
  expect(bytesFromWire(modern.attached.replay!).slice(-prefix.length)).toEqual(prefix);
  host.ingest(Uint8Array.of(0x92, 0xa1, 7, 65));
  for (const { page } of [modern, snapshot]) {
    page.settle();
    expect(page.screen.screen()).toEqual(host.screen());
  }
  // Ghostty rejects the invalid title. A legacy terminal sees valid replacement text.
  old.page.settle();
  expect(host.screen().title).toBe("");
  expect(old.page.screen.screen().title).toBe("�💡");
  expect(host.format()).toBe("A");
});

test("a control string too large for a snapshot falls back to a replay that consumes the rest", async () => {
  const { host } = await session();
  host.ingest(encode("before\x1b]1337;File=inline=1:"));
  host.ingest(encode("QUFB".repeat(30_000)));
  const modern = open(host, true, true);
  const old = open(host, false, true);
  expect(modern.attached.encoding).toBe("base64");
  expect(bytesFromWire(modern.attached.replay!)).toEqual(host.serializeBytes());
  expect(old.attached.replay).toBe(host.serialize());
  host.ingest(encode("remainder\x07after"));
  for (const { page } of [modern, old]) {
    page.settle();
    expect(page.screen.format()).toBe("beforeafter");
    expect(page.screen.screen()).toEqual(host.screen());
  }
  expect(open(host, true, true).attached.snapshot).toBeString();
});

test("a silent key is confirmed only to its sender, even on a packet that has no text yet", async () => {
  for (const bytes of [false, true]) {
    const { host, got } = await session();
    const writer = open(host, bytes).page;
    const peer = open(host, !bytes).page;
    writer.type("one");
    writer.up();
    host.ingest(Uint8Array.of(0xe2));
    expect(outputs(writer)[0]).toMatchObject({ position: 1, inputApplied: 1 });
    expect(outputs(peer)[0]).not.toHaveProperty("inputApplied");
    host.ingest(Uint8Array.of(0x82, 0xac));
    for (const page of [writer, peer]) {
      page.settle();
      expect(page.screen.format()).toBe("€");
    }
    writer.cut();
    writer.connect(GRID, bytes);
    writer.settle();
    expect(got).toEqual(["one"]);
    expect(writer.lost).toBe(0);
  }
});

test("a nonempty string ends an incomplete byte sequence, while empty writes leave it open", async () => {
  const { host } = await session();
  const modern = open(host, true).page;
  const old = open(host, false).page;
  host.ingest(Uint8Array.of(0xf0, 0x9f));
  host.ingest("");
  host.ingest("A");
  host.ingest(Uint8Array.of(0xe7, 0x95));
  host.ingest(new Uint8Array());
  host.ingest(Uint8Array.of(0x8c));
  expect(outputs(modern).map((f) => f.encoding ?? "text")).toEqual([
    "base64",
    "text",
    "text",
    "base64",
    "base64",
    "base64",
  ]);
  expect(outputs(modern)[2]!.data).toBe("A");
  expect(outputs(old).map((f) => f.data)).toEqual(["", "", "�A", "", "", "界"]);
  for (const page of [modern, old]) {
    page.settle();
    expect(page.screen.screen()).toEqual(host.screen());
  }
  expect(host.format()).toBe("�A界");
});

test("the compatibility stream matches one UTF-8 decoder even when clients read packets late or out of order", () => {
  const next = random(793);
  const stream = new OutputStream();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const packets = [];
  for (let i = 0; i < 4_000; i++) {
    const bytes = Uint8Array.from({ length: Math.floor(next() * 8) }, () => Math.floor(next() * 256));
    const packet = stream.append(bytes);
    const expected = decoder.decode(bytes, { stream: true });
    const tail = stream.partial;
    expect(stream.partial).toBe(tail);
    packets.push({ packet, expected, bytes });
  }
  for (const { packet, expected, bytes } of packets.reverse()) {
    if (!(packet instanceof ProcessOutput)) throw Error("missing byte output");
    expect(packet.frame(false).data).toBe(expected);
    expect(bytesFromWire(packet.frame(true).data)).toEqual(bytes);
  }
});

test("slow viewers count the representation they received and recover at a character boundary", async () => {
  const { host } = await session();
  const modern = open(host, true).page;
  const old = open(host, false).page;
  // A full confirmation in base64, only three quarters of one as text.
  const block = new Uint8Array((CONFIRM_EVERY * 3) / 4);
  host.ingest(block);
  for (const page of [modern, old]) page.down();
  expect(modern.connection!.up.map((s) => JSON.parse(s))).toEqual([{ kind: "applied", position: 1 }]);
  expect(old.connection!.up).toHaveLength(0);
  for (const page of [modern, old]) page.settle();
  const snapshot = open(host, true, true).page;
  const legacy = open(host, false, true).page;
  const pages = [modern, old, snapshot, legacy];
  // The legacy stream confirms every other block. Give both streams more than 16 outstanding confirmations.
  for (let i = 0; i < 36; i++) host.ingest(block);
  host.ingest(encode("start"));
  host.ingest(Uint8Array.of(0xf0, 0x9f));
  for (const page of pages) {
    page.settle();
    expect(page.skips).toBe(1);
  }
  host.ingest(Uint8Array.of(0x92, 0xa1));
  for (const page of pages) {
    page.settle();
    expect(page.screen.format()).toBe("start💡");
    expect(page.screen.screen()).toEqual(host.screen());
  }
});

test("a reentrant sender cannot change an earlier packet, its pending UTF-8 or a later join's replay", async () => {
  const { host } = await session();
  let joined: Page | undefined;
  const bytes = Uint8Array.of(0x61, 0xf0, 0x9f);
  const delayed = Uint8Array.of(0x92, 0xa1);
  const first: TerminalClient = {
    send(frame) {
      if (frame.kind !== "output" || !bytes.byteLength) return;
      structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
      host.ingest(delayed);
      delayed.fill(0xff);
      joined = open(host, true).page;
      host.ingest(encode("!"));
    },
  };
  host.attach(first, GRID, true);
  const a = open(host, true).page;
  const b = open(host, false).page;
  host.ingest(bytes);
  expect(outputs(a).map((f) => [...bytesFromWire(f.data)])).toEqual([[97, 240, 159], [146, 161], [33]]);
  expect(outputs(b).map((f) => f.data)).toEqual(["a", "💡", "!"]);
  expect(outputs(joined!).map((f) => f.position)).toEqual([3]);
  for (const page of [a, b, joined!]) {
    page.settle();
    expect(page.screen.format()).toBe("a💡!");
    expect(page.screen.screen()).toEqual(host.screen());
  }
});

test("a sliced, shadowed or pooled view is consumed once and sent only within its bounds", async () => {
  const { host } = await session();
  const a = open(host, true).page;
  const b = open(host, false).page;
  const raw = Buffer.from("not for the viewer:ok:private").subarray(19, 21);
  Object.defineProperty(raw, "length", { value: 100_000 });
  host.ingest(raw);
  new Uint8Array(raw.buffer, raw.byteOffset, 2).fill(0xff);
  expect(host.format()).toBe("ok");
  expect(bytesFromWire(outputs(a)[0]!.data)).toEqual(encode("ok"));
  expect(outputs(b)[0]!.data).toBe("ok");
});

test("exit closes input without flushing partial output and trailing bytes still reach every viewer", async () => {
  const { host, got } = await session();
  const exact = open(host, true).page;
  const legacy = open(host, false).page;
  host.ingest(Uint8Array.of(0x61, 0xe7));
  host.notifyExit(4);
  const late = open(host, true, true).page;
  const old = open(host, false, true).page;
  host.ingest(Uint8Array.of(0x95, 0x8c, 27, 91, 54, 110));
  for (const page of [exact, legacy, late, old]) {
    page.settle();
    expect(page.exits).toEqual([4]);
    expect(page.screen.format()).toBe("a界");
    expect(page.screen.screen()).toEqual(host.screen());
  }
  expect(got).toEqual([]);
  host.dispose();
  expect(() => host.ingest(Uint8Array.of(65))).not.toThrow();
});

test("a byte-fed session keeps replies, observation and exact command waits independent of viewer choice", async () => {
  for (const choice of ["none", "text", "bytes", "both"]) {
    const { host, got } = await session();
    const history = host.trackCommands({ epoch: "run", capacity: 1, maxOutputLength: 100 });
    const changes = host.observe();
    const start = (await changes.next()).value!;
    const pages = [];
    if (choice === "both" || choice === "text") pages.push(open(host, false).page);
    if (choice === "both" || choice === "bytes") pages.push(open(host, true).page);
    host.ingest(encode("\x1b]133;C\x07"));
    const id = history.running!.id;
    const done = host.until(commandEnded(id), { timeout: 500 });
    for (const byte of encode("界💡\x1b[6n\r\n\x1b]133;D;7\x07")) host.ingest(Uint8Array.of(byte));
    const next = (await changes.next()).value!;
    expect(next.revision).toBeGreaterThan(start.revision);
    expect(await done).toMatchObject({ type: "indexed-command", indexed: { id, exitCode: 7 } });
    expect(got).toEqual(["\x1b[1;5R"]);
    for (const page of pages) {
      page.settle();
      expect(page.screen.screen()).toEqual(host.screen());
    }
    await changes.return();
  }
});
