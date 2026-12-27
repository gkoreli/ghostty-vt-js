// Statistical and session invariants shared by release and WebGL2 reports.
import assert from "node:assert/strict";

const sorted = (values) => values.toSorted((a, b) => a - b);
export const median = (values) => {
  assert(values.length > 0 && values.every((value) => Number.isFinite(value) && value >= 0));
  const v = sorted(values);
  return (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2;
};
export const p95 = (values) => sorted(values)[Math.ceil(0.95 * values.length) - 1];

export function verifyPath(result, current, renderer) {
  assert(result.packed && result.version === current && result.renderer === renderer);
  assert.deepEqual(result.grid, { cols: 160, rows: 48 });
  assert.equal(result.dpr, 2);
  const check = (entry) => {
    const round = (n) => Number(n.toFixed(2));
    assert.equal(entry.median, round(median(entry.samples)));
    assert.equal(entry.p95, round(p95(entry.samples)));
    assert.equal(entry.max, round(Math.max(...entry.samples)));
  };
  for (const name of ["key, quiet page", "key, 6 streaming panes"]) {
    const timings = result.results[name];
    for (const part of ["encode", "session", "queue", "frame", "total", "renderCpu"]) {
      assert.equal(timings[part].samples.length, 80);
      check(timings[part]);
    }
    for (const [index, time] of timings.total.samples.entries()) {
      const sum = ["encode", "session", "queue", "frame"].reduce((total, k) => total + timings[k].samples[index], 0);
      assert(Math.abs(sum - time) < 1e-6);
    }
  }
  for (const count of [1, 6]) check(result.results["panes " + count].renderCpu);
  for (const [key, entry] of Object.entries(result.results.open)) {
    check(entry);
    assert.equal(entry.samples.length, key.startsWith("next") ? 18 : 6);
  }
  for (const count of [1, 6]) {
    const { threadBusyPercent, scriptPercent, fps } = result.results["panes " + count];
    assert([threadBusyPercent, scriptPercent, fps].every((v) => Number.isFinite(v) && v >= 0));
  }
  for (const field of ["parsedMiBPerSecond", "ctrlCToStoppedMs", "skips"]) {
    const n = result.results.flood[field];
    assert(Number.isFinite(n) && n >= 0);
  }
}
