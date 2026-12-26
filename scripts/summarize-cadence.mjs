// node scripts/summarize-cadence.mjs docs/benchmarks/cadence-1.17.0.jsonl
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const records = readFileSync(process.argv[2], "utf8").trim().split("\n").map(JSON.parse);
const results = records.filter((record) => record.workload);
const percentile = (values, fraction) => {
  const sorted = values.toSorted((a, b) => a - b);
  if (fraction === 0.5 && !(values.length % 2)) {
    return (sorted[values.length / 2 - 1] + sorted[values.length / 2]) / 2;
  }
  return sorted[Math.ceil(sorted.length * fraction) - 1];
};
const summaries = [];
for (const { id, package: name, version } of records.filter((record) => record.package)) {
  const rows = results.filter((record) => record.id === id);
  const group = new Map();
  const append = (workload, samples) => {
    if (!group.has(workload)) group.set(workload, []);
    group.get(workload).push(...samples);
  };
  for (const row of rows) {
    assert.equal(row.samples.length, 32);
    append(row.workload, row.samples);
    for (const [work, burst] of Object.entries(row.bursts)) {
      assert.equal(burst.samples.length, 5);
      append("burst " + work, burst.samples);
    }
  }
  assert.equal(group.size, 7);
  for (const [workload, samples] of group) {
    const stats = (key) =>
      [0.5, 0.95]
        .map(
          (f) =>
            +percentile(
              samples.map((row) => row[key]),
              f,
            ).toFixed(3),
        )
        .join(" / ");
    summaries.push({
      name,
      version,
      workload,
      n: samples.length,
      reply: stats("replyMs"),
      inFrame: stats("rafPixelMs"),
      afterCallbacks: stats("afterRafPixelMs"),
      earlier: samples.filter((row) => row.afterRafFrame < row.rafFrame).length,
    });
  }
}
console.table(summaries);
