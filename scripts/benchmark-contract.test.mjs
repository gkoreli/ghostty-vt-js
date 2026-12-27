import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { verifyReplies } from "./bench-replies.mjs";
import { verifyScreens } from "./bench-screens.mjs";
import { replyStages } from "./check-canvas-paired.mjs";
import { verifyWebglPass } from "./check-webgl.mjs";
import { compareBurstRounds } from "./summarize-cadence.mjs";

const read = (file) => readFileSync(new URL("../docs/benchmarks/1.18.0/" + file, import.meta.url), "utf8");
const json = (name) => JSON.parse(read(name + ".json"));
const records = (name) =>
  read(name + ".jsonl")
    .trim()
    .split("\n")
    .map(JSON.parse);
const { artifact } = json("artifact");
const prior = "1.17.0";

test("a missing recipient or a different launch order invalidates a reply comparison", () => {
  const data = json("replies");
  const pair = data.results[0].pairs[0];
  const row = pair[0].cases[1];
  row.delivered--;
  expect(() => verifyReplies(data, artifact, prior)).toThrow();
  row.delivered++;
  pair.reverse();
  expect(() => verifyReplies(data, artifact, prior)).toThrow();
});

test("the screen and cursor fixtures must agree even when a read is faster", () => {
  const data = json("screens");
  const sample = data.results[0].pairs[0][0].cases[0];
  sample.samples.fill(1);
  const bad = (changes) => {
    const copy = globalThis.structuredClone(data);
    Object.assign(copy.results[0].pairs[0][0].cases[0], changes);
    expect(() => verifyScreens(copy, artifact, prior)).toThrow();
  };
  expect(verifyScreens(data, artifact, prior)).toHaveLength(6);
  bad({ checked: sample.checked - 1 });
  bad({ reply: "" });
  bad({ inputSha256: "0".repeat(64) });
});

test("slower measurements change the ranking without failing a release", () => {
  const data = json("replies");
  for (const { pairs } of data.results)
    for (const pair of pairs)
      for (const row of pair) for (const group of row.cases) group.samples.fill(row.version === prior ? 1 : 2);
  const summary = verifyReplies(data, artifact, prior);
  expect(summary).toHaveLength(6);
  for (const group of summary) expect(group.fasterPairs).toBe(0);
});

test("two different screens cannot be paired by matching package order alone", () => {
  const data = records("same-engine");
  const candidate = data.find((r) => r.id === data[2].id && r.workload === "paced");
  candidate.bursts.plain.screen = candidate.bursts.styled.screen;
  expect(() => compareBurstRounds(data)).toThrow();
});

test("native timings require every input byte, the queue drain and a unique reply", () => {
  const data = records("canvas/native");
  const run = data.find((r) => r.id === data[2].id && r.workload === "paced");
  const { bytes, samples } = run.bursts.plain;
  const original = samples[0];
  const check = (row) => replyStages([row], false, bytes);
  expect(check(original).wait.median).toBeGreaterThanOrEqual(0);
  for (const key of ["reply", "drainStart"])
    expect(() => check({ ...original, events: original.events.filter(([event]) => event !== key) })).toThrow();
  for (const fields of [{ input: original.calls.input - 1 }, { native: original.replyMs + 1 }])
    expect(() => check({ ...original, calls: { ...original.calls, ...fields } })).toThrow();
});

test("a WebGL2 comparison requires the same engine, backend, inputs, output and trial order", () => {
  const data = records("webgl/public");
  const reference = data[0];
  const check = (records) => verifyWebglPass(records, "public", "original", reference);
  const summary = check(data);
  expect(summary.submitted).toHaveLength(4);
  for (const change of [
    (p) => (p.digests[0] = "0".repeat(64)),
    (p) => (p.renders.v118.backend = "canvas"),
    (p) => (p.screens.plain = p.screens.styled),
    (p) => (p.rows[0].phase = p.rows[1].phase),
    (p) => p.rows[0].triplet.reverse(),
    (p) => (p.rows[0].triplet[0].reply = -1),
  ]) {
    const copy = globalThis.structuredClone(data);
    change(copy[1]);
    expect(() => check(copy)).toThrow();
  }
  const copy = globalThis.structuredClone(data);
  copy[0].inputs.plain.bytes--;
  expect(() => check(copy)).toThrow();
});

test("WebGL2 controls reject changed pixels, missing GPU results and unchanged alternate screens", () => {
  const [reference] = records("webgl/public");
  for (const [mode, mutate] of [
    ["timers", (p) => (p.rows[0].triplet[0].gpuMs = null)],
    ["timers", (p) => (p.renders.xterm.timer = false)],
    ["pixel", (p) => (p.rows[0].triplet[0].color[0] = 0)],
    ["public", (p) => (p.screens["redraw-changed"] = p.screens.redraw)],
  ]) {
    const data = records("webgl/changing/" + mode);
    const check = () => verifyWebglPass(data, mode, "changing", reference);
    expect(check).not.toThrow();
    mutate(data[1]);
    expect(check).toThrow();
  }
});
