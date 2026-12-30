// Compare two unpacked releases and an independent terminal with no replay reader.
// node scripts/check-replay.mjs <baseline> <candidate> [cases]
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { identity } from "./benchmark-packages.mjs";

const [baseline, candidate, count = "2000"] = process.argv.slice(2);
const cases = Number(count);
assert(Number.isSafeInteger(cases) && cases > 0);
const packages = [baseline, candidate].map(identity);
// The 1.21.0 study requires identical output. 1.22.0 repairs a receiver’s wraps.
const sameOutput = packages[1].version === "1.21.0";
assert.deepEqual(
  packages.map((p) => p.version),
  sameOutput ? ["1.20.0", "1.21.0"] : ["1.21.0", "1.22.1"],
);
assert.deepEqual(packages[0].wasm, packages[1].wasm);
async function load(dir) {
  const entry = await import(pathToFileURL(resolve(dir, "dist/headless/index.js")).href);
  return entry.loadEngine();
}
const [a, b] = await Promise.all([load(baseline), load(candidate)]);
const start = 0x167fc7;
let seed = start,
  states = 0,
  comparisons = 0,
  changed = 0;
const choose = (n) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 7) % n;
const pick = (values) => values[choose(values.length)];
const piece = () =>
  pick([
    "abcdefg",
    "123".repeat(choose(50)),
    "\r\n".repeat(choose(14) + 1),
    "\x1b[1K",
    "\x1b[2J",
    "\x1b[2;2H",
    "\x1b[?6h",
    "\x1b[?7l",
    "\x1b[?7h",
    "\x1b[?2004h",
    "\x1b[?1003h",
    "\x1b[4h",
    "\x1b[4l",
    "\x1b[?1049h",
    "\x1b[?1049l",
    "\x1b[>3u",
    "\x1b[5 q",
    "\x1b[32m",
    "\x1b[38;2;51;62;94mA",
    "\x1b[0m",
    "\x1b[44m",
    "\x1b[?2027h",
    "\x1b[?2027l",
    "\x1b]8;;https://example.org/abc\x07LINK",
    "\x1b]8;;\x07",
    "\x1b]2;terminal title 🐝\x07",
    "\x1b]7;file:///test\x07",
    "x👩‍💻👨🏽‍👩‍👧",
    "汉字x\u0301e\u0301",
    "\t",
    "\x1b[?25l",
    "\x1b[?25h",
    "\x1b[6n",
    "\x1b[2;4r",
    "\x1b[r",
    "\x1b[1S",
    "\x1b[3T",
    "\x1bM",
    "\x1b[?2048h",
    "\x1b[?2048l",
    "\x1b[?1h",
    "\x1b[1m",
    "\x1b[?7l",
    "\x1b[?7h",
  ]);
const suffixes = [
  "X",
  "\x1b[3",
  "\x1b]2;another",
  "\x1b[?20",
  Uint8Array.of(240, 159),
  "é🍀\r\n",
  "\x1b]8;;u",
  "\x1bP$q",
  "\x1b[1;",
  "\x1b[?2004h",
];

for (let run = 0; run < cases; run++) {
  const opts = { columns: 6 + choose(85), rows: 3 + choose(16), scrollback: 180 };
  const control = b.createTerminal(opts);
  const before = a.createTerminal(opts);
  const after = b.createTerminal(opts);
  const terminals = [before, after, control];
  const replies = terminals.map((t) => {
    const received = [];
    t.onReply((bytes) => received.push(Buffer.from(bytes).toString("hex")));
    return received;
  });
  try {
    for (let step = 0; step < 5; step++) {
      const initial =
        step === 0 ? (run % 7 === 0 ? "\x1b[?1049h" : "") + "this is line 🐝\r\n".repeat(12 + choose(100)) : "";
      const data = initial + Array.from({ length: 8 }, piece).join("") + " ".repeat(choose(7));
      const tail = pick(suffixes);
      for (const t of terminals) {
        t.write(data);
        t.write(tail);
      }
      states++;
      const label = "case " + run + " step " + step;
      for (const scrollback of [0, choose(160), Infinity]) {
        const size = before.replayBytes({ scrollback }).length;
        for (const maxBytes of [Infinity, choose(700), Math.max(0, size + choose(3) - 1)]) {
          const options = { scrollback, maxBytes };
          for (const method of ["replay", "replayBytes"]) {
            const expected = before[method](options);
            const detail = [label, method, scrollback, maxBytes].join(" ");
            const actual = after[method](options);
            if (sameOutput) assert.deepEqual(actual, expected, detail);
            else {
              if (typeof actual === "string" ? actual !== expected : !Buffer.from(actual).equals(expected)) changed++;
              assert.deepEqual(before[method](options), expected, detail + " previous repeat");
            }
            assert.deepEqual(after[method](options), actual, detail + " repeat");
            comparisons += 2;
          }
        }
      }
      const columns = 12 + choose(77),
        rows = 3 + choose(18);
      for (const t of terminals) {
        t.write("1mT\x1b\\\x1b[6n");
        t.resize(columns, rows);
        t.write("!\x1b[6n\x1b[?u");
      }
      const screens = terminals.map((t) => t.screen({ scrollback: 100 }));
      for (const peer of [0, 2]) {
        assert.deepEqual(replies[1], replies[peer], label + " replies");
        assert.deepEqual(screens[1], screens[peer], label + " next screen");
      }
    }
  } finally {
    for (const t of terminals) t.dispose();
  }
}
console.log(
  JSON.stringify({
    runtime: typeof Bun === "undefined" ? "Node " + process.versions.node : "Bun " + Bun.version,
    packages,
    start,
    seed,
    cases,
    states,
    comparisons,
    ...(sameOutput ? {} : { changed }),
  }),
);
