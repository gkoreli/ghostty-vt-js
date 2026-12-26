import { beforeAll, expect, test } from "bun:test";
import { loadEngine, type Engine } from "../src/headless/index.ts";
import { headlessTerminal, installSelection } from "./headless-terminal.ts";
import { TerminalSessionHost } from "../src/server/index.ts";

let engine: Engine;
beforeAll(async () => { engine = await loadEngine(); });
const options = { columns: 120, rows: 32, scrollback: 1000 };
const log = (n: number) => "ordinary\r\n".repeat(n);
const wrapped = "x".repeat(118) + "error\r\n";

test("find on a browser terminal counts the visible wrapped word at either side of an engine page", async () => {
  for (const n of [381, 382, 383]) {
    const t = await headlessTerminal({ ...options, cols: 120 });
    try {
      await new Promise<void>(done => t.write(log(n) + wrapped, done));
      installSelection(t);
      const results: number[] = [];
      t.onSearchResults(s => results.push(s.total));
      expect(t.findNext("error")).toBe(true);
      expect(results).toEqual([1]);
      expect(t.getSelection()).toBe("error");
    } finally { t.dispose(); }
  }
});

test("reading matches leaves the browser selection and find cursor alone", async () => {
  const t = await headlessTerminal();
  try {
    installSelection(t);
    await new Promise<void>(done => t.write("first hit\r\nlast HIT", done));
    expect(t.findNext("hit")).toBe(true);
    expect(t.getSelection()).toBe("HIT");
    expect(t.searchRanges("first")).toHaveLength(1);
    expect(t.getSelection()).toBe("HIT");
    expect(t.findNext("HIT")).toBe(true);
    expect(t.getSelection()).toBe("hit");
    expect(t.findPrevious("hit")).toBe(true);
    expect(t.getSelection()).toBe("HIT");
  } finally { t.dispose(); }
});

test("dense single-cell runs and wide graphemes resolve to the same cells as the formatter", () => {
  const t = engine.createTerminal({ columns: 10, rows: 4 });
  try {
    t.write("xxxx xx\r\n漢漢漢\r\nx");
    expect(t.search("x").map(r => [r.start.y, r.start.x])).toEqual([
      [2, 0], [0, 6], [0, 5], [0, 3], [0, 2], [0, 1], [0, 0],
    ]);
    expect(t.search("漢").map(r => t.format({ range: r }))).toEqual(["漢", "漢", "漢"]);
  } finally { t.dispose(); }
});

test("repeating a long literal advances the find cursor", async () => {
  const t = await headlessTerminal({ cols: 100, rows: 8 });
  try {
    const literal = "z".repeat(280) + "!";
    await new Promise<void>(done => t.write(literal + "\r\n" + literal, done));
    const indexes: (number | null)[] = [];
    t.onSearchResults(s => indexes.push(s.index));
    t.findNext(literal);
    t.findNext(literal);
    expect(indexes).toEqual([0, 1]);
  } finally { t.dispose(); }
});

test("search sees soft wraps in history and live rows without moving a scrolled reader", () => {
  const t = engine.createTerminal(options);
  try {
    t.write(log(382) + wrapped + log(381) + wrapped);
    t.scroll("top");
    const before = t.screen();
    const matches = t.search("ERROR");
    expect(matches.map(r => r.start.y)).toEqual([765, 382]);
    for (const r of matches) {
      expect(r.start.x).toBe(118);
      expect(r.end).toEqual({ x: 2, y: r.start.y + 1 });
      expect(t.format({ range: r, unwrap: true })).toBe("error");
    }
    expect(t.screen()).toEqual(before);
    t.scroll("bottom");
    t.write(log(40));
    expect(t.search("error")).toEqual(matches);
    t.write("\x1b[?1049herror");
    expect(t.search("error")).toHaveLength(1);
    t.write("\x1b[?1049l");
    expect(t.search("error")).toEqual(matches);
    t.reset();
    expect(t.search("error")).toEqual([]);
  } finally { t.dispose(); }
});

test("each distinct range occurs once, sorted newest first across overlapping native result buffers", () => {
  const t = engine.createTerminal(options);
  try {
    t.write("log\r\n".repeat(382) + "log" + "x".repeat(118) + "\r\n".repeat(31));
    const hits = t.search("log");
    expect(hits.map(hit => hit.start.y)).toEqual(Array.from({ length: 383 }, (_, i) => 382 - i));
    expect(Object.isFrozen(hits)).toBe(true);
    expect(Object.isFrozen(hits[0].start)).toBe(true);
    t.write("log log\r\n");
    expect(t.search("log").slice(0, 2).map(hit => hit.start.x)).toEqual([4, 0]);
    expect(t.search("")).toEqual([]);
    t.write(log(4000));
    expect(t.search("log")).toEqual([]);
  } finally { t.dispose(); }
});

for (const [columns, rows] of [[120, 32], [80, 24], [160, 32]]) {
  test(`search covers each retained log line through growth and eviction at ${columns} × ${rows}`, () => {
    const t = engine.createTerminal({ columns, rows, scrollback: 1000 });
    try {
      for (let n = 1; n <= 1200; n++) {
        t.write(`log${n}\r\n`);
        const hits = t.search("log");
        // CRLF leaves one empty live row. Ghostty evicts history a page at a time.
        const total = t.vt.scrollbackRows() + Math.min(n, rows - 1);
        expect(hits).toHaveLength(total);
        expect(hits.findIndex((hit, i) => hit.start.y !== total - 1 - i)).toBe(-1);
      }
    } finally { t.dispose(); }
  });
}

test("an unattended host searches the same coordinates without sending a PTY reply", async () => {
  const host = await TerminalSessionHost.create({
    engine, sessionId: "search", initialGeometry: { cols: 120, rows: 32 },
    pty: { write() { throw new Error("unexpected PTY write"); }, resize() {}, kill() {} },
  });
  try {
    host.ingest(log(382) + wrapped);
    expect(host.search("error").map(r => r.start)).toEqual([{ x: 118, y: 382 }]);
  } finally { host.dispose(); }
});
