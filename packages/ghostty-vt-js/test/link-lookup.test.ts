import { expect, test } from "bun:test";
import { LinkDetector, TerminalLinks } from "../src/browser-terminal/link-detector.ts";
import type { ILink } from "../src/browser-terminal/links.ts";
import { headlessTerminal } from "./headless-terminal.ts";

const detector = () =>
  new LinkDetector({
    buffer: {
      active: {
        getLine: (y) => (y < 0 || y > 20 ? undefined : { length: 48, getCell: () => ({ getHyperlinkId: () => 0 }) }),
      },
    },
  });
const link = (text: string, y = 0, x = 0, end = y): ILink => ({
  text,
  range: { start: { x, y }, end: { x: x + 4, y: end } },
  activate() {},
});
const deferred = (d: LinkDetector) => {
  const calls: ((links: ILink[] | undefined) => void)[] = [];
  d.registerProvider({
    provideLinks(_row, done) {
      calls.push(done);
    },
  });
  return calls;
};
test("a click shares the pending hover scan and checks its own column", async () => {
  const d = detector(),
    calls = deferred(d);
  const hover = d.getLinkAt(1, 0),
    click = d.getLinkAt(9, 0);
  const first = link("one"),
    second = link("two", 0, 8);
  expect(calls).toHaveLength(1);
  calls[0]!([first, second]);
  expect(await hover).toBe(first);
  expect(await click).toBe(second);
  expect(await d.getLinkAt(0, 0)).toBe(first);
  expect(await d.getLinkAt(7, 0)).toBeUndefined();
  expect(calls).toHaveLength(1);
  d.dispose();
});
test.each(["write", "rows", "dispose"] as const)(
  "a late answer after %s cannot resurrect an old target",
  async (kind) => {
    const d = detector(),
      calls = deferred(d);
    const old = d.getLinkAt(2, 0);
    if (kind === "rows") d.invalidateRows(0, 0);
    else if (kind === "dispose") d.dispose();
    else d.invalidateCache();
    calls[0]!([link("old")]);
    expect(await old).toBeUndefined();
    const current = d.getLinkAt(2, 0);
    if (kind !== "dispose") {
      expect(calls).toHaveLength(2);
      const replacement = link("new");
      calls[1]!([replacement]);
      expect(await current).toBe(replacement);
    } else expect(await current).toBeUndefined();
    d.dispose();
  },
);
test("a later provider cannot hold a known link or override a higher-priority range", async () => {
  const d = detector(),
    first = link("explicit"),
    other = link("path", 0, 12);
  d.registerProvider({
    provideLinks(_row, done) {
      done([first]);
    },
  });
  const calls = deferred(d);
  const read = d.getLinkAt(0, 0);
  expect(await read).toBe(first);
  expect(calls).toHaveLength(0);
  const pending = d.getLinkAt(12, 0);
  calls[0]!([link("overlap"), other]);
  expect(await pending).toBe(other);
  expect(await d.getLinkAt(1, 0)).toBe(first);
  d.dispose();
});
test("only the overlapping multiline scans are invalidated", async () => {
  const d = detector(),
    calls: number[] = [];
  d.registerProvider({
    provideLinks(y, done) {
      calls.push(y);
      done([link("row " + y, y, 2, y + 2)]);
    },
  });
  const before = await d.getLinkAt(3, 1);
  expect(await d.getLinkAt(32, 2)).toBe(before);
  expect(await d.getLinkAt(3, 3)).toBe(before);
  const kept = await d.getLinkAt(3, 10);
  d.invalidateRows(2, 2);
  expect(await d.getLinkAt(3, 1)).not.toBe(before);
  expect(await d.getLinkAt(3, 10)).toBe(kept);
  expect(calls).toEqual([1, 10, 1]);
  d.dispose();
});
test("a throwing provider can be retried on the same row", async () => {
  const d = detector(),
    next = link("ok");
  let attempts = 0;
  d.registerProvider({
    provideLinks(_y, done) {
      if (!attempts++) throw new Error("temporary");
      done([next]);
    },
  });
  await expect(d.getLinkAt(3, 0)).rejects.toThrow("temporary");
  expect(await d.getLinkAt(3, 0)).toBe(next);
  d.dispose();
});
test("reflow invalidates the clickable row before a resize observer reads it", async () => {
  const t = await headlessTerminal({ cols: 16, rows: 5 });
  const d = new TerminalLinks(t);
  t["linkDetector"] = d;
  d.registerProvider({
    provideLinks(y, done) {
      done(t.lineText(y)?.text.startsWith("/tmp") ? [link("file", y)] : undefined);
    },
  });
  try {
    await new Promise<void>((resolve) => t.write("x".repeat(13) + "\r\n/tmp/a", resolve));
    t.renderer!.render(t.wasmTerm!, true, 0, t);
    expect((await d.getLinkAt(2, 1))?.text).toBe("file");
    t.resize(8, 5);
    t.renderer!.render(t.wasmTerm!, true, 0, t);
    expect(t.lineText(1)!.text.trimEnd()).toBe("xxxxx");
    expect(await d.getLinkAt(2, 1)).toBeUndefined();
    expect((await d.getLinkAt(2, 2))?.text).toBe("file");
  } finally {
    t.dispose();
  }
});

test("an explicit link wins on a row already covered by another provider's multiline range", async () => {
  const d = detector(),
    first = link("explicit", 2, 1),
    other = link("wrapped", 1, 0, 3);
  d.registerProvider({
    provideLinks(y, done) {
      done(y === 2 ? [first] : undefined);
    },
  });
  d.registerProvider({
    provideLinks(_y, done) {
      done([other]);
    },
  });
  expect(await d.getLinkAt(1, 1)).toBe(other);
  expect(await d.getLinkAt(1, 2)).toBe(first);
  expect(await d.getLinkAt(36, 2)).toBe(other);
  d.dispose();
});

test("changing a row invalidates pending answers whose extent is still unknown", async () => {
  const d = detector(),
    calls = deferred(d);
  const waiting = d.getLinkAt(1, 1);
  d.invalidateRows(2, 2);
  expect(await waiting).toBeUndefined();
  calls[0]!([link("late", 1, 0, 3)]);
  const next = d.getLinkAt(2, 2);
  expect(calls).toHaveLength(2);
  calls[1]!(undefined);
  expect(await next).toBeUndefined();
  d.dispose();
});

test("a synchronous provider can reenter its row and both callers see the same result", async () => {
  const d = detector(),
    hit = link("reentrant");
  let calls = 0,
    again: Promise<ILink | undefined> | undefined;
  d.registerProvider({
    provideLinks(y, done) {
      if (!calls++) again = d.getLinkAt(3, y);
      done([hit]);
    },
  });
  expect(await d.getLinkAt(2, 0)).toBe(hit);
  expect(await again).toBe(hit);
  expect(calls).toBe(1);
  d.dispose();
});

test("a reader between provider answers can reach the next provider", async () => {
  const d = detector(),
    first = link("explicit"),
    second = link("path", 0, 8);
  for (const target of [first, second]) {
    d.registerProvider({
      provideLinks(_row, done) {
        done([target]);
      },
    });
  }
  const left = d.getLinkAt(1, 0);
  // The first answer is cached before the original reader resumes.
  await Promise.resolve();
  const right = d.getLinkAt(9, 0);
  expect(await left).toBe(first);
  expect(await right).toBe(second);
  d.dispose();
});

test("an explicit range is available while a lower-priority provider waits on the same row", async () => {
  const d = detector(),
    hit = link("known");
  d.registerProvider({
    provideLinks(_y, done) {
      done([hit]);
    },
  });
  const started = Promise.withResolvers<void>();
  d.registerProvider({
    provideLinks() {
      started.resolve();
    },
  });
  const first = d.getLinkAt(15, 0);
  await started.promise;
  expect(await d.getLinkAt(1, 0)).toBe(hit);
  d.dispose();
  expect(await first).toBeUndefined();
});

test("one click owns its pending answer while writes invalidate the shared hover cache", async () => {
  const terminal = await headlessTerminal({ cols: 24, rows: 4 });
  const d = new TerminalLinks(terminal),
    calls = deferred(d);
  try {
    const opened: ILink[] = [];
    const hover = d.getLinkAt(1, 0),
      click = d.click(2, 0, (link) => opened.push(link));
    for (let i = 0; i < 5; i++) d.output();
    const current = d.getLinkAt(1, 0);
    expect(calls).toHaveLength(2);
    const first = link("at click"),
      second = link("new");
    calls[1]!([second]);
    calls[0]!([first]);
    expect(await hover).toBeUndefined();
    d.painted(false);
    await click;
    expect(opened).toEqual([first]);
    expect(await current).toBe(second);
    expect(await d.getLinkAt(1, 0)).toBe(second);
  } finally {
    d.dispose();
    terminal.dispose();
  }
});

test("a throwing link provider cannot retain its peers, detached clicks or the native terminal", async () => {
  const t = await headlessTerminal();
  const d = new TerminalLinks(t);
  t["linkDetector"] = d;
  const calls = deferred(d);
  let closed = 0;
  d.registerProvider({
    provideLinks(_row, done) {
      done(undefined);
    },
    dispose() {
      throw new Error("link close");
    },
  });
  d.registerProvider({
    provideLinks(_row, done) {
      done(undefined);
    },
    dispose() {
      closed++;
    },
  });
  const opened: ILink[] = [];
  const pending = d.click(1, 0, (link) => opened.push(link));
  d.output();
  expect(() => t.dispose()).toThrow("link close");
  expect(closed).toBe(1);
  expect(t.wasmTerm).toBeUndefined();
  await pending;
  expect(opened).toEqual([]);
  calls[0]!([link("late")]);
  t.dispose();
  expect(closed).toBe(1);
});

test.each(["same row", "new directory", "new link", "new screen", "new label"] as const)(
  "a pending click waits for the live frame after a hold with %s",
  async (change) => {
    const t = await headlessTerminal({ cols: 32, rows: 4 });
    const d = new TerminalLinks(t);
    t["linkDetector"] = d;
    const calls = deferred(d),
      opened: ILink[] = [];
    const write = (s: string) => new Promise<void>((done) => t.write(s, done));
    try {
      await write("\x1b]7;file:///work\x07main.ts");
      t["paint"](true);
      const target = link("main.ts");
      const clicked = d.click(2, 0, (hit) => opened.push(hit));
      await write(
        {
          "same row": "\r\nunrelated",
          "new directory": "\x1b]7;file:///other\x07",
          "new link": "\r\x1b]8;;https://example.net\x07main.ts",
          "new screen": "\x1b[?1049h\x1b[Hmain.ts",
          "new label": "\rother.c",
        }[change],
      );
      calls[0]!([target]);
      d.painted(true);
      await Bun.sleep(0);
      expect(opened).toEqual([]);
      t["paint"](true);
      await clicked;
      expect(opened).toEqual(change === "same row" ? [target] : []);
      expect(calls).toHaveLength(1);
    } finally {
      t.dispose();
    }
  },
);
