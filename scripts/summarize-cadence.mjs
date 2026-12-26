// node scripts/summarize-cadence.mjs docs/benchmarks/1.17.0/cadence.jsonl
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
/** One calculation for the terminal report, Pages charts and release checks. */
export function summarizeCadence(records) {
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
      if (samples[0].events) {
        for (const sample of samples) {
          let start,
            total = 0;
          for (const [event, time] of sample.events) {
            if (event === "drawStart") start = time;
            if (event === "drawEnd") {
              assert(start !== undefined && time >= start);
              total += time - start;
              start = undefined;
            }
          }
          assert.equal(start, undefined);
          sample.drawMs = total;
        }
      }
      const stats = (key) => {
        const values = samples.map((row) => row[key]);
        assert(
          values.every((value) => Number.isFinite(value) && value >= 0),
          key,
        );
        return { median: percentile(values, 0.5), p95: percentile(values, 0.95) };
      };
      summaries.push({
        id,
        name,
        version,
        workload,
        n: samples.length,
        reply: stats("replyMs"),
        inFrame: stats("rafPixelMs"),
        afterCallbacks: stats("afterRafPixelMs"),
        ...(samples[0].events ? { draw: stats("drawMs") } : {}),
        earlier: samples.filter((row) => row.afterRafFrame < row.rafFrame).length,
      });
    }
  }

  return summaries;
}

if (import.meta.main) {
  const records = readFileSync(process.argv[2], "utf8").trim().split("\n").map(JSON.parse);
  const pair = ({ median, p95 }) => [median, p95].map((v) => +v.toFixed(3)).join(" / ");
  const summaries = summarizeCadence(records).map((row) => ({
    ...row,
    reply: pair(row.reply),
    inFrame: pair(row.inFrame),
    afterCallbacks: pair(row.afterCallbacks),
    ...(row.draw ? { draw: pair(row.draw) } : {}),
  }));
  if (process.argv.includes("--json")) console.log(JSON.stringify(summaries, null, 2));
  else console.table(summaries);
}
