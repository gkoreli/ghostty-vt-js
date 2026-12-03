/**
 * Clipboard writes (OSC 52, OSC 1337 Copy, OSC 5522): what the engine hands us, what our answer tells the program, the
 * DA1 feature that says a clipboard exists, and the page's decision (clipboard.ts), with a fake system clipboard.
 */

import { afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { decideClipboardWrite, type ClipboardWriteRequest, type SystemClipboard } from "../src/browser-terminal/clipboard.ts";
import { Ghostty, type Terminal } from "../src/browser-terminal/ghostty.ts";
import type { ClipboardWrite, ClipboardWriteResult } from "../src/browser-terminal/vt/clipboard.ts";
import { installEffects, type EffectHandlers } from "../src/browser-terminal/vt/effects.ts";
import { GHOSTTY_DA_FEATURE_ANSI_COLOR, GHOSTTY_DA_FEATURE_CLIPBOARD } from "../src/wasm/abi.ts";
import { compileFromBytes, instantiateModule } from "../src/wasm/compile.ts";

let ghostty: Ghostty;
beforeAll(async () => {
  const instance = await instantiateModule(await compileFromBytes(readFileSync(join(import.meta.dir, "../wasm/ghostty-vt.wasm"))));
  ghostty = Ghostty.fromInstance({ exports: instance.exports });
});

/** A terminal with effects installed: `send` returns what one write handed the clipboard and answered on the pty. */
function terminal(handlers: Omit<EffectHandlers, "onWritePty">): { term: Terminal; send(sequence: string): string[] } {
  const term = ghostty.createTerminal({ cols: 80, rows: 24 });
  const pty: string[] = [];
  installEffects(ghostty.exports, term.handle, { ...handlers, onWritePty: (bytes) => pty.push(new TextDecoder("latin1").decode(bytes)) });
  return { term, send: (sequence) => { pty.length = 0; term.write(sequence); return [...pty]; } };
}

const text = (write: ClipboardWrite) => ({ ...write, contents: write.contents.map((c) => ({ mime: c.mime, data: new TextDecoder().decode(c.data) })) });
const kittyWrite = "\x1b]5522;type=write\x1b\\\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;SGk=\x1b\\\x1b]5522;type=wdata\x1b\\";
/** Kitty's protocol with the program's name (base64 "nvim") and two representations, text/plain "Hi" and text/html. */
const kittyNamedTwoTypes = "\x1b]5522;type=write:name=bnZpbQ==\x1b\\\x1b]5522;type=wdata:mime=dGV4dC9wbGFpbg==;SGk=\x1b\\\x1b]5522;type=wdata:mime=dGV4dC9odG1s;PGI+SGk8L2I+\x1b\\\x1b]5522;type=wdata\x1b\\";

test("the engine decodes each protocol into one request", () => {
  const writes: ClipboardWrite[] = [];
  const { send } = terminal({ onClipboardWrite: (write) => (writes.push(write), "success") });
  const plain = (data: string) => [{ mime: "text/plain", data }];
  for (const sequence of ["\x1b]52;c;SGVsbG8=\x07", "\x1b]52;;SGVsbG8=\x07", "\x1b]52;p;SGVsbG8=\x07", "\x1b]52;s;SGVsbG8=\x1b\\", "\x1b]52;c;\x07",
    `\x1b]52;c;${Buffer.from("héllo 漢字").toString("base64")}\x07`, "\x1b]1337;Copy=:SGVsbG8=\x07", "\x1b]52;c;!!!\x07", "\x1b]52;cs;SGVsbG8=\x07", kittyNamedTwoTypes]) {
    send(sequence);
  }
  expect(writes.map(text)).toEqual([
    { location: "standard", contents: plain("Hello"), program: "" },
    { location: "standard", contents: plain("Hello"), program: "" },
    { location: "primary", contents: plain("Hello"), program: "" },
    { location: "selection", contents: plain("Hello"), program: "" },
    { location: "standard", contents: [], program: "" },
    { location: "standard", contents: plain("héllo 漢字"), program: "" },
    { location: "standard", contents: plain("Hello"), program: "" },
    { location: "standard", contents: [{ mime: "text/plain", data: "Hi" }, { mime: "text/html", data: "<b>Hi</b>" }], program: "nvim" },
  ]);
});

test("OSC 5522 hears our answer; unsupported is what it hears with no handler at all", () => {
  const answer = (result: ClipboardWriteResult) => terminal({ onClipboardWrite: () => result }).send(kittyWrite);
  expect(answer("success")).toEqual(["\x1b]5522;type=write:status=DONE\x1b\\"]);
  expect(answer("denied")).toEqual(["\x1b]5522;type=write:status=EPERM\x1b\\"]);
  expect(answer("unsupported")).toEqual(["\x1b]5522;type=write:status=ENOSYS\x1b\\"]);
  expect(terminal({}).send(kittyWrite)).toEqual(["\x1b]5522;type=write:status=ENOSYS\x1b\\"]);
});

test("DA1 reports the features we give it as a VT220; DA2 and DA3 keep the engine's answers", () => {
  const features = [GHOSTTY_DA_FEATURE_ANSI_COLOR, GHOSTTY_DA_FEATURE_CLIPBOARD];
  const { send } = terminal({ reportDeviceFeatures: () => features });
  expect([send("\x1b[c"), send("\x1b[>c"), send("\x1b[=c")]).toEqual([["\x1b[?62;22;52c"], ["\x1b[>1;0;0c"], ["\x1bP!|00000000\x1b\\"]]);
  expect(terminal({ reportDeviceFeatures: () => null }).send("\x1b[c")).toEqual(["\x1b[?62;22c"]);
});

/** A system clipboard that records what was written. */
function fakeClipboard(): SystemClipboard & { written: unknown[] } {
  const written: unknown[] = [];
  return {
    written,
    writeText: async (data: string) => void written.push(data),
    write: async (items: ClipboardItems) => void written.push(...items.map((item) => (item as unknown as { items: Record<string, Blob> }).items)),
  };
}
const bytes = (data: string) => new TextEncoder().encode(data);
const hello: ClipboardWrite = { location: "standard", contents: [{ mime: "text/plain", data: bytes("Hello") }], program: "" };
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const realClipboardItem = globalThis.ClipboardItem;
afterEach(() => { globalThis.ClipboardItem = realClipboardItem; });

test("nothing is asked or written without a decision, a clipboard, or the standard location", async () => {
  const clipboard = fakeClipboard();
  const asked: ClipboardWriteRequest[] = [];
  const allow = (request: ClipboardWriteRequest) => (asked.push(request), true);
  expect(decideClipboardWrite(hello, undefined, clipboard)).toBe("unsupported");
  expect(decideClipboardWrite(hello, allow, undefined)).toBe("unsupported");
  expect(decideClipboardWrite({ ...hello, location: "primary" }, allow, clipboard)).toBe("unsupported");
  expect(decideClipboardWrite({ ...hello, contents: [{ mime: "application/json", data: bytes("{}") }] }, allow, clipboard)).toBe("unsupported");
  await settled();
  expect([asked, clipboard.written]).toEqual([[], []]);
});

test("true writes now, false refuses, and a promise answers denied and writes once it resolves true", async () => {
  const clipboard = fakeClipboard();
  const asked: ClipboardWriteRequest[] = [];
  expect(decideClipboardWrite(hello, (request) => (asked.push(request), true), clipboard)).toBe("success");
  expect(decideClipboardWrite({ ...hello, contents: [{ mime: "text/plain", data: bytes("no") }] }, () => false, clipboard)).toBe("denied");
  let answer!: (allowed: boolean) => void;
  expect(decideClipboardWrite({ ...hello, contents: [{ mime: "text/plain;charset=utf-8", data: bytes("later") }] }, () => new Promise((r) => (answer = r)), clipboard)).toBe("denied");
  await settled();
  expect(clipboard.written).toEqual(["Hello"]);
  answer(true);
  await settled();
  expect(clipboard.written).toEqual(["Hello", "later"]);
  expect(asked).toEqual([{ contents: hello.contents, text: "Hello", program: "" }]);

  expect(decideClipboardWrite(hello, () => Promise.resolve(false), clipboard)).toBe("denied");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  expect(decideClipboardWrite(hello, () => Promise.reject(new Error("prompt closed")), clipboard)).toBe("denied");
  await settled();
  expect(clipboard.written).toEqual(["Hello", "later"]);
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

test("a clear writes empty text; several representations go in one item, the mandatory types only", async () => {
  globalThis.ClipboardItem = class { readonly items: Record<string, Blob>; constructor(items: Record<string, Blob>) { this.items = items; } } as unknown as typeof ClipboardItem;
  const clipboard = fakeClipboard();
  decideClipboardWrite({ ...hello, contents: [] }, () => true, clipboard);
  decideClipboardWrite({ ...hello, contents: [
    { mime: "text/plain", data: bytes("Hi") },
    { mime: "text/html", data: bytes("<b>Hi</b>") },
    { mime: "application/x-kitty", data: bytes("?") },
  ] }, () => true, clipboard);
  await settled();
  const [cleared, item] = clipboard.written as [string, Record<string, Blob>];
  expect(cleared).toBe("");
  expect(Object.keys(item)).toEqual(["text/plain", "text/html"]);
  expect([await item["text/plain"]!.text(), await item["text/html"]!.text()]).toEqual(["Hi", "<b>Hi</b>"]);
});
