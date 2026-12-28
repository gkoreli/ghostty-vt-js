import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  expectedEvidence,
  getOrder,
  grid,
  headlessPackages,
  headlessMethod,
  metrics,
  panes,
  profiles,
  runtimes,
  steadyEvidence,
  steadyMethod,
  steadyOrder,
  steadyProfiles,
  steadyWorkloads,
} from "./peers-node-fixtures.mjs";

const everyKey = (object, expected) => assert.deepEqual(Object.keys(object).sort(), expected.toSorted());
const memoryKeys = ["rss", "heapUsed", "external", "arrayBuffers"];

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function validatePackages(data) {
  const vt = Object.hasOwn(data.packages, "vt119") ? "vt119" : "vt118";
  const expected = headlessPackages(data.packages.wcore.version, vt);
  assert.deepEqual(data.packages, expected);
  return { vt, expected };
}

export function summarizePeerNode(blocks, packages) {
  const summary = {};
  for (const [metric, { label, unit }] of Object.entries(metrics)) {
    const series = {};
    for (const runtime of Object.keys(runtimes)) {
      series[runtime] = {};
      for (const id of Object.keys(packages)) {
        const observations = blocks.map(({ index, observations }) => {
          const run = observations.find((run) => run.runtime === runtime && run.id === id);
          const value =
            metric === "memory"
              ? (run.memory.after.rss - run.memory.before.rss) / 2 ** 20 / panes
              : median(run.results[metric].samples);
          return { block: index, value };
        });
        const values = observations.map(({ value }) => value).sort((a, b) => a - b);
        series[runtime][id] = {
          median: median(values),
          p95: values[Math.ceil(values.length * 0.95) - 1],
          n: values.length,
          observations,
        };
      }
    }
    summary[metric] = { label, unit, series };
  }
  return summary;
}

export function verifyPeerNode(data) {
  if (data.schema === 2) return verifySteadyPeerNode(data);
  assert.equal(data.schema, 1);
  assert(Object.hasOwn(profiles, data.profile), "Unknown measurement profile");
  const profile = profiles[data.profile];
  assert.deepEqual(data.sampling, profile);
  const { vt, expected } = validatePackages(data);
  assert.deepEqual(data.runtimes, runtimes);
  assert.deepEqual(data.grid, grid);
  assert.equal(data.panes, panes);
  assert.deepEqual(data.method, headlessMethod(vt));
  everyKey(data.environment, ["os", "release", "arch", "cpu"]);
  for (const field of Object.values(data.environment)) assert(typeof field === "string" && field.length > 0);
  const evidence = expectedEvidence(data.profile);
  assert.deepEqual(data.fixtures, evidence);
  assert(Array.isArray(data.blocks));
  assert.equal(data.blocks.length, profile.blockCount);
  for (const [index, block] of data.blocks.entries()) {
    assert.equal(block.index, index);
    assert(Array.isArray(block.observations));
    assert.deepEqual(
      block.observations.map(({ id, runtime }) => ({ id, runtime })),
      getOrder(index, expected),
    );
    for (const run of block.observations) {
      assert.equal(run.version, runtimes[run.runtime]);
      const metricsWithSamples = Object.keys(metrics).filter((key) => metrics[key].scope !== "memory");
      everyKey(run.results, metricsWithSamples);
      for (const [key, { samples, outputSha256 }] of Object.entries(run.results)) {
        assert.equal(outputSha256, evidence[key].outputSha256, `${run.id} ${key} output`);
        assert(Array.isArray(samples));
        assert.equal(samples.length, metrics[key].scope === "bulk" ? profile.bulkSamples : profile.agentSamples);
        assert(
          samples.every((value) => Number.isFinite(value) && value > 0),
          `${run.id} ${key} timing`,
        );
      }
      assert.equal(run.memory.outputSha256, evidence.memory.outputSha256, `${run.id} populated panes`);
      const { status, outputSha256, firstDifferentByte, bytes, cursor, depth, alternate } = run.reuse;
      assert.deepEqual(
        { cursor, depth, alternate },
        { cursor: evidence.reuse.cursor, depth: evidence.reuse.depth, alternate: evidence.reuse.alternate },
      );
      assert(Number.isSafeInteger(bytes) && bytes > 0);
      if (status === "exact") {
        assert.equal(bytes, evidence.reuse.bytes);
        assert.equal(firstDifferentByte, null);
        assert.equal(outputSha256, evidence.reuse.outputSha256);
      } else {
        assert.equal(status, "output-mismatch");
        assert(
          Number.isSafeInteger(firstDifferentByte) &&
            firstDifferentByte >= 0 &&
            firstDifferentByte <= Math.min(bytes, evidence.reuse.bytes),
        );
        assert.match(outputSha256, /^[a-f0-9]{64}$/);
        assert.notEqual(outputSha256, evidence.reuse.outputSha256);
      }
      for (const reading of [run.memory.before, run.memory.after]) {
        everyKey(reading, memoryKeys);
        assert(reading.rss > 0);
        assert(Object.values(reading).every((value) => Number.isSafeInteger(value) && value >= 0));
      }
    }
  }
  assert.deepEqual(data.summary, summarizePeerNode(data.blocks, expected));
  return data.summary;
}

function steadySeries(packages, blocks, label, unit, valueOf) {
  const series = {};
  for (const runtime of Object.keys(runtimes)) {
    series[runtime] = {};
    for (const id of Object.keys(packages)) {
      const observations = blocks.map(({ index, observations }) => ({
        block: index,
        value: valueOf(observations.find((run) => run.runtime === runtime && run.id === id)),
      }));
      const values = observations.map(({ value }) => value).sort((a, b) => a - b);
      series[runtime][id] = {
        median: median(values),
        p95: values[Math.ceil(values.length * 0.95) - 1],
        n: values.length,
        observations,
      };
    }
  }
  return { label, unit, series };
}

export function summarizeSteadyPeerNode(timingBlocks, memoryBlocks, packages) {
  const series = steadySeries.bind(null, packages);
  const summary = {};
  for (const [kind, label] of Object.entries(steadyWorkloads)) {
    summary[kind] = {};
    for (const size of ["short", "long"]) {
      summary[kind][size] = {
        elapsedMs: series(timingBlocks, `${label} wall time`, "ms", (run) => run.results[kind][size].elapsedMs),
        throughputMiBs: series(
          timingBlocks,
          `${label} throughput`,
          "MiB/s",
          (run) => run.results[kind][size].throughputMiBs,
        ),
      };
    }
    summary[kind].amortization = series(
      timingBlocks,
      `${label} long-to-short throughput`,
      "×",
      (run) => run.results[kind].long.throughputMiBs / run.results[kind].short.throughputMiBs,
    );
  }
  summary.memory = series(
    memoryBlocks,
    "Fresh-process RSS increase per populated pane",
    "MiB/pane",
    ({ memory }) => (memory.after.rss - memory.before.rss) / 2 ** 20 / panes,
  );
  return summary;
}

function verifySteadyPeerNode(data) {
  assert(Object.hasOwn(steadyProfiles, data.profile));
  const profile = steadyProfiles[data.profile];
  assert.deepEqual(data.sampling, profile);
  const { expected } = validatePackages(data);
  assert.deepEqual(data.runtimes, runtimes);
  assert.deepEqual(data.grid, grid);
  assert.equal(data.panes, panes);
  assert.deepEqual(data.method, steadyMethod);
  everyKey(data.environment, ["os", "release", "arch", "cpu"]);
  for (const field of Object.values(data.environment)) assert(typeof field === "string" && field.length > 0);
  const fixtures = steadyEvidence(data.profile);
  assert.deepEqual(data.fixtures, fixtures);

  for (const [memoryOnly, blocks] of [
    [false, data.timingBlocks],
    [true, data.memoryBlocks],
  ]) {
    assert(Array.isArray(blocks));
    assert.equal(blocks.length, profile.blockCount);
    for (const [index, block] of blocks.entries()) {
      assert.equal(block.index, index);
      assert(Array.isArray(block.observations));
      assert.deepEqual(
        block.observations.map(({ id, runtime }) => ({ id, runtime })),
        getOrder(index, expected),
      );
      for (const run of block.observations) {
        assert.equal(run.version, runtimes[run.runtime]);
        if (memoryOnly) {
          everyKey(run, ["id", "runtime", "version", "memory"]);
          assert.equal(run.memory.outputSha256, fixtures.memory, `${run.id} populated panes`);
          for (const reading of [run.memory.before, run.memory.after]) {
            everyKey(reading, memoryKeys);
            assert(reading.rss > 0);
            assert(Object.values(reading).every((value) => Number.isSafeInteger(value) && value >= 0));
          }
        } else {
          everyKey(run, ["id", "runtime", "version", "results"]);
          assert.deepEqual(Object.keys(run.results), steadyOrder(index));
          for (const [kind, cases] of Object.entries(run.results)) {
            assert.deepEqual(Object.keys(cases), index % 2 ? ["long", "short"] : ["short", "long"]);
            for (const [size, sample] of Object.entries(cases)) {
              const { elapsedMs, throughputMiBs, ...proof } = sample;
              assert.deepEqual(proof, fixtures.workloads[kind][size], `${run.id} ${kind} ${size} evidence`);
              assert(Number.isFinite(elapsedMs) && elapsedMs > 0);
              assert.equal(throughputMiBs, sample.inputBytes / 2 ** 20 / (elapsedMs / 1000));
            }
          }
        }
      }
    }
  }
  assert.deepEqual(data.summary, summarizeSteadyPeerNode(data.timingBlocks, data.memoryBlocks, expected));
  return data.summary;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const file = process.argv[2];
  assert(file, "Usage: bun scripts/check-peers-node.mjs <results.json>");
  const data = JSON.parse(readFileSync(file, "utf8"));
  verifyPeerNode(data);
  if (data.schema === 2) {
    console.log(
      `Verified ${data.timingBlocks.length} ${data.profile} timing and RSS blocks, and recomputed the summary.`,
    );
    process.exit(0);
  }
  const mismatches = data.blocks
    .flatMap(({ observations }) => observations)
    .filter(({ reuse }) => reuse.status === "output-mismatch");
  console.log(
    `Verified ${data.blocks.length} ${data.profile} peer benchmark block(s) and recomputed the summary. Found ${mismatches.length} sequential reuse mismatches.`,
  );
}
