// bun scripts/summarize-libterminal.mjs docs/benchmarks/libterminal.json
// or pass a text file containing stdout from bun scripts/bench-libterminal.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const parse = (path) => {
  const raw = readFileSync(path, "utf8").trim();
  const records = raw.startsWith("[")
    ? JSON.parse(raw)
    : raw
        .split("\n")
        .filter((line) => line.includes("LT41 {"))
        .map((line) => JSON.parse(line.split("LT41 ")[1]));
  return records;
};
const records = parse(process.argv[2]);
assert(!records.some((r) => r.error));
assert.equal(records.filter((r) => r.kind === "checks").length, 4);
const sort = (a) => a.toSorted((a, b) => a - b);
const median = (a) => (sort(a)[Math.floor(a.length / 2)] + sort(a)[Math.floor((a.length - 1) / 2)]) / 2;
const p95 = (a) => sort(a)[Math.ceil(0.95 * a.length) - 1];
const cases = records.filter((r) => r.paint);
function verifyCases(rows) {
  const key = (r) => [r.id, r.source, r.kind, r.round].join("/");
  assert.equal(rows.length, 36);
  const seen = new Set(rows.map(key));
  for (const id of ["coder", "vt"])
    for (const source of ["node", "worker"])
      for (const kind of ["plain", "unicode", "escapes"])
        for (const round of [0, 1, 2]) assert(seen.has(key({ id, source, kind, round })));
}
verifyCases(cases);
console.log(records.filter((r) => !r.paint));
const results = [];
for (const id of ["coder", "vt"])
  for (const source of ["node", "worker", "both"]) {
    for (const kind of ["plain", "unicode", "escapes", "all"]) {
      const rows = cases.filter(
        (c) =>
          c.id === id && (source === "both" || c.source === source) && (kind === "all" || c.kind === kind),
      );
      assert.equal(rows.length, (source === "both" ? 6 : 3) * (kind === "all" ? 3 : 1));
      const series = (key) => rows.flatMap((r) => r[key]);
      const lengths = series("depths"),
        paint = series("paint"),
        burst = series("burstPaint");
      for (const r of rows) {
        assert.equal(r.paint.length, 32);
        assert.equal(r.drain.length, 4);
        assert.equal(r.burstPaint.length, 4);
        assert.equal(r.depths.length, 33);
      }
      assert(Math.min(...lengths) >= 120 && Math.max(...lengths) < 4096);
      results.push({
        id,
        source,
        kind,
        min: Math.min(...lengths),
        max: Math.max(...lengths),
        startup: median(series("startup")),
        load: median(series("loaded")),
        frame: median(paint),
        p95: p95(paint),
        burst: median(burst),
        burstP95: p95(burst),
        reply: median(series("drain")),
        MiBps: median(rows.flatMap((r) => r.drain.map((ms) => ((r.bytes / 1048576) * 1000) / ms))),
      });
    }
  }
console.table(results);

if (process.argv[3]) {
  const pass = parse(process.argv[3]);
  const memory = pass.filter((r) => r.peakRss);
  verifyCases(memory);
  for (const id of ["coder", "vt"]) {
    const assets = (data) => data.find((r) => r.id === id && r.assets).assets;
    assert.deepEqual(assets(pass), assets(records));
  }
  for (const r of memory) {
    assert.equal(r.chromium, records.find((entry) => entry.chromium).chromium);
    assert(r.min >= 120 && r.max < 4096);
  }
  const rows = [];
  for (const id of ["coder", "vt"])
    for (const kind of ["plain", "unicode", "escapes", "all"]) {
      const cases = memory.filter((r) => r.id === id && (kind === "all" || r.kind === kind));
      assert.equal(cases.length, kind === "all" ? 18 : 6);
      const series = (k) => cases.map((r) => r[k] / 1024);
      const pss = cases.every((r) => r.peakPss > 0);
      rows.push({
        id,
        kind,
        medianPeakPssMiB: pss ? median(series("peakPss")) : null,
        maxPeakPssMiB: pss ? Math.max(...series("peakPss")) : null,
        medianPeakRssMiB: median(series("peakRss")),
        maxPeakRssMiB: Math.max(...series("peakRss")),
      });
    }
  console.table(rows);
}
