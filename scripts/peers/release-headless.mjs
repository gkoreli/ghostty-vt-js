// Only combine measurements whose software, engine and host match.
// Never reinterpret the earlier stable archive as a newer release.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../benchmark-canvas.mjs";
import { packagePin } from "../benchmark-packages.mjs";
import { hundredths as f } from "./pane-setups.mjs";
import { profiles, workloadNames } from "./profiles.mjs";
import { releaseDir as dir, table } from "./release-sessions.mjs";
import {
  agentLabels,
  defaults,
  headless,
  headlessTables,
  nodeNames,
  pathLabels,
  readJson,
  repetitions,
} from "./summarize.mjs";

const read = (path) => readFileSync(path, "utf8");
const artifacts = ["headless.json", "steady.json"];
const agentKeys = Object.keys(agentLabels);
const titles = defaults.map((id) => profiles[id].name);
const writeLabels = { ...pathLabels, redraw: "Full-screen redraws" };
const row = (title, fn) => [title, ...defaults.map(fn)];
const summary = (name, rows) => table([name, ...titles], rows);
const time = (d) => f(d.median) + " / " + f(d.p95);
const runtimeName = (id) => (id === "node" ? "Node.js" : "Bun");
export function hostHashes() {
  return Object.fromEntries(artifacts.map((name) => [name, hash(readFileSync(join(dir, name)))]));
}

export function readHost(chrome) {
  const host = headless(dir);
  const record = readJson(join(dir, "packages.json"));
  assert.match(record.recorder, /^[a-f0-9]{40}$/);
  assert.deepEqual(record.recordings, hostHashes());
  const { controls, environment } = chrome.study.info;
  const vt = packagePin("vt119");
  assert.deepEqual(record.vt, vt);
  assert.equal(chrome.build.version, vt.version);
  assert.equal(host.short.packages.vt119.wasmSha256, controls.candidate.wasm.sha256);
  for (const [id, pkg] of Object.entries(host.short.packages)) {
    const pin = id === "vt119" ? vt : controls.packages[id];
    assert.equal(pkg.name, pin.name);
    assert.equal(pkg.version, pin.version);
  }
  for (const [key, value] of Object.entries(host.short.environment)) assert.equal(value, environment[key]);
  return {
    headless: headlessTables(host),
    repetitions: repetitions(host),
    reuse: host.reuse,
    versions: host.short.runtimes,
  };
}

export function hostReport({ headless, repetitions, reuse }) {
  const node = headless.node;
  const overview = summary("Node.js task", [
    ...workloadNames.map((k) => row(writeLabels[k], (id) => f(node.long.elapsedMs[k][id].median) + " ms")),
    ...agentKeys.map((k) => row(agentLabels[k], (id) => f(node.agent[k][id].median) + " µs")),
  ]);
  const writes = summary(
    "Sustained writes, ms",
    nodeNames.flatMap((rt) =>
      workloadNames.map((k) =>
        row(runtimeName(rt) + " · " + writeLabels[k], (id) => time(headless[rt].long.elapsedMs[k][id])),
      ),
    ),
  );
  const reads = summary(
    "Write and read, µs",
    nodeNames.flatMap((rt) =>
      agentKeys.map((k) => row(runtimeName(rt) + " · " + agentLabels[k], (id) => time(headless[rt].agent[k][id]))),
    ),
  );
  const rss = summary(
    "RSS, MiB per pane",
    nodeNames.map((rt) => row(runtimeName(rt), (id) => time(headless[rt].memory[id]))),
  );
  const exact = summary("Second terminal", [row("Exact outputs", (id) => reuse[id].exact + "/" + reuse[id].n)]);
  const comparisons = ["long", "agent"].flatMap((task) =>
    nodeNames.flatMap((rt) =>
      Object.entries(repetitions[rt][task]).map(([key, result]) => ({
        task,
        label: runtimeName(rt) + " · " + (task === "long" ? writeLabels[key] : agentLabels[key]),
        ...result,
      })),
    ),
  );
  const wins = table(
    ["Task", "VT.js fastest", "Fastest peer time / VT.js", "Range of ratios"],
    comparisons.map((d) => [
      d.label,
      d.lower + "/" + d.blocks,
      f(d.median) + "×",
      f(d.minimum) + "–" + f(d.maximum) + "×",
    ]),
  );
  const count = (task) => {
    const all = comparisons.filter((d) => d.task === task);
    return all.reduce((n, d) => n + d.lower, 0) + " of " + all.reduce((n, d) => n + d.blocks, 0);
  };
  const note =
    "Across Node.js and Bun, VT.js finished first in **" +
    count("long") +
    "** sustained-write comparisons and **" +
    count("agent") +
    "** agent reads.";
  return { overview, writes, reads, rss, exact, wins, note };
}

export function verifyHost(chrome) {
  const data = readHost(chrome);
  const { overview, note, ...details } = hostReport(data);
  const doc = read(dir + ".md");
  for (const [key, md] of Object.entries(details)) assert(doc.includes(md), "Regenerate the " + key + " table");
  for (const path of ["README.md", "packages/ghostty-vt-js/README.md"]) {
    const text = read(path);
    assert(text.includes(overview) && text.includes(note), "Stale 1.19.0 headless results in " + path);
  }
  return data;
}
