// Compare both byte streams on the same receiver, from the same cut in the input.
// node scripts/check-receivers.mjs <1.21.0> <1.22.0 or 1.22.1> [baseline|current] [count] [seed]
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as same } from "node:util";
import { identity } from "./benchmark-packages.mjs";

const [baseline, current, target = "baseline", count, start] = process.argv.slice(2);
assert(target === "baseline" || target === "current");
const cases = Number(count ?? (target === "baseline" ? 85000 : 30000));
let seed = Number(start ?? (target === "baseline" ? 54321679 : 20261230));
assert(Number.isSafeInteger(cases) && cases > 0 && Number.isSafeInteger(seed));
const packages = [baseline, current].map(identity);
assert.equal(packages[0].version, "1.21.0");
assert(["1.22.0", "1.22.1"].includes(packages[1].version));
assert.deepEqual(packages[0].wasm, packages[1].wasm);
const entries = await Promise.all(
  [baseline, current].map((dir) => import(pathToFileURL(resolve(dir, "dist/headless/index.js")).href)),
);
const [a, b] = await Promise.all(entries.map((e) => e.loadEngine()));
const receiver = target === "baseline" ? a : b;

// Small screens force frequent reflow. Every third case edits a wide margin.
const random = (limit) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * limit);
const pick = (list) => list[random(list.length)];
const esc = "\x1b",
  csi = esc + "[";
const encoder = new TextEncoder();
const item = () =>
  pick([
    "abcdefg".repeat(random(8) + 1),
    " ".repeat(random(12) + 1),
    "📝",
    "漢字",
    "🇬🇪",
    "🌲",
    "e\u0301",
    "👩‍💻",
    "🍎",
    "🚴🏾‍♀️",
    "⚡",
    "\r\n",
    "\n",
    "\t",
    "\r",
    "\b",
    ...[
      "38;2;5;6;7m",
      "4m",
      "1m",
      "31m",
      "0m",
      "44m",
      "48;2;55;66;77m",
      "48;5;158m",
      "49m",
      "?7h",
      "?7l",
      "?25l",
      "?2004h",
      "4h",
      "4l",
      "?1h",
      "?6h",
      "r",
      "?69h",
      "2;3r",
      "5 q",
      "1 q",
      "?1000h",
      ">2u",
      "1K",
      "K",
      "2K",
      "2J",
      "J",
      "1J",
      "2X",
      "2P",
      "2@",
      "1A",
      "2C",
      "2D",
      "1B",
      "H",
      "2;2H",
      "3;8H",
      "2S",
      "1T",
      "1L",
      "1M",
    ].map((s) => csi + s),
    esc + "]2;build 🍀\x07",
    esc + "]7;file:///tmp\x07",
    esc + "]8;;https://example.net\x07",
    esc + "]8;;\x1b\\",
  ]);
function generate(i) {
  const columns = 2 + random(31),
    rows = 2 + random(8);
  const ops = [random(4) === 0 ? "\x1b[?1049h" : ""];
  if (i % 2 === 0) ops.push("0123456789".repeat(random(11)));
  if (i % 3 === 0)
    ops.push(
      pick(["\x1b[44m", "\x1b[31m", "\x1b[4m", "", "\x1b]8;;https://example.org/\x07"]),
      csi + columns + "G",
      pick(["漢", "👩‍💻", "⚡", "文"]),
      pick(["\x1b[2K", "\rabcd", "\x1b[1K", "\bZ", "\x1b[2P", "\x1b[1D", ""]),
    );
  ops.push(...Array.from({ length: random(20) + 2 }, item));
  const split = pick([
    "\x1b[31mX",
    "\x1b]2;sample\x07end",
    "\x1b[?2004hY",
    "\x1b]8;;https://example.com\x1b\\Z",
    "🍀",
    "漢",
    "👨🏻‍🎨",
  ]);
  const cut = 1 + random(encoder.encode(split).length - 1);
  const change = pick([columns + 1 + random(13), 2 + random(columns - 1), columns, columns + 8]);
  return { columns, rows, ops, split, cut, change, height: pick([rows, rows, Math.max(2, rows - 1), rows + 1]) };
}

// Keep column offsets, attributes, links and spaces with a visible pen.
// Count an isolated wrap flag separately. The resize may make it visible.
function compare(live, attached) {
  const { lines, ...state } = live;
  const { lines: other, ...copy } = attached;
  if (!same(state, copy) || lines.length !== other.length) return "state";
  const cells = (line) =>
    entries[0].cellsOf(line).filter((c) => c.text !== " " || c.link || c.semantic || Object.keys(c.style).length);
  let wrapped = false,
    styled = false;
  for (const [i, line] of lines.entries()) {
    const row = other[i];
    if (line.text.trimEnd() !== row.text.trimEnd()) return "state";
    if (!styled && !same(line.spans, row.spans)) styled = !same(cells(line), cells(row));
    if (line.wraps !== row.wraps) wrapped = true;
  }
  return styled ? "cells" : wrapped ? "wrap" : "equal";
}

const totals = () => ({ before: 0, after: 0, added: 0 });
function record(group, before, after) {
  if (before) group.before++;
  if (after) group.after++;
  if (after && !before) group.added++;
}
const report = {
  runtime: typeof Bun === "undefined" ? "Node " + process.versions.node : "Bun " + Bun.version,
  packages,
  target,
  cases,
  seed,
  streams: totals(),
  includingWrap: totals(),
  replies: totals(),
  stages: { attached: {}, continued: {}, resized: {} },
};

for (let i = 0; i < cases; i++) {
  if (i > 0 && i % 5000 === 0) console.error(i + " / " + cases);
  const { columns, rows, ops, split, cut, change, height } = generate(i);
  const opts = { columns, rows, scrollback: 400 };
  const [control, oldSource, newSource, before, after] = [b, a, b, receiver, receiver].map((engine) =>
    engine.createTerminal(opts),
  );
  const all = [control, oldSource, newSource, before, after];
  const bytes = encoder.encode(split);
  const different = [false, false],
    any = [false, false];
  function inspect(stage) {
    const [live, old, now, first, second] = all.map((t) => t.screen({ scrollback: Infinity }));
    assert.deepEqual(old, live, "baseline reader at " + stage + " " + i);
    assert.deepEqual(now, live, "current reader at " + stage + " " + i);
    const pair = [compare(live, first), compare(live, second)];
    const changes = report.stages[stage],
      key = pair.join(" to ");
    changes[key] = (changes[key] ?? 0) + 1;
    pair.forEach((result, index) => {
      if (result !== "equal") any[index] = true;
      if (result === "cells" || result === "state") different[index] = true;
    });
  }
  try {
    for (const t of [control, oldSource, newSource]) {
      t.write(ops.join(""));
      t.write(bytes.subarray(0, cut));
    }
    before.write(oldSource.replayBytes());
    after.write(newSource.replayBytes());
    inspect("attached");
    const replies = all.map((t) => {
      const received = [];
      t.onReply((chunk) => received.push(Buffer.from(chunk).toString("hex")));
      return received;
    });
    for (const t of all) {
      t.write(bytes.subarray(cut));
      t.write("Z\x1b[6n\x1b[?u");
    }
    inspect("continued");
    for (const t of all) {
      t.resize(change, height);
      t.write("!\x1b[6n");
    }
    inspect("resized");
    assert.deepEqual(replies[1], replies[0]);
    assert.deepEqual(replies[2], replies[0]);
    const reply = replies.slice(3).map((list) => !same(list, replies[0]));
    record(report.replies, ...reply);
    record(report.streams, ...different.map((diff, index) => diff || reply[index]));
    record(report.includingWrap, ...any.map((diff, index) => diff || reply[index]));
  } finally {
    for (const t of all) t.dispose();
  }
}
console.log(JSON.stringify(report, null, 2));
