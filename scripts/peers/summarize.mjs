// Keep computation in the evidence pipeline. Browsers get distributions,
// not trial logs or a copy of any terminal implementation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyPeerNode } from "../check-peers-node.mjs";
import { checkDispatch, checkPaneRuns, checkRendering, checkSurface, parseRecords, readStudy } from "./verify.mjs";
import { grid, visible, profiles, studyProfiles, workloadNames, workloadLabels } from "./profiles.mjs";
import { echoPlan, plan } from "./pty.mjs";
import { comparisonArms, directSuites, programSuites } from "./manifest.mjs";

export const archive = "docs/benchmarks/terminals/2026-12-27";
export const defaults = visible.filter((id) => !profiles[id].option);
const headIds = { xterm: "headless", coder: "coder", wterm: "wcore" };
function headId(id, series) {
  if (id !== "vt") return headIds[id];
  return Object.hasOwn(series, "vt119") ? "vt119" : "vt118";
}
export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
export const mapping = (items, map) => Object.fromEntries(items.map((key) => [key, map(key)]));
export const pathLabels = {
  echo: "One-byte echo",
  open: "Fresh page",
  quiet: "Quiet terminal",
  busy: "Output in the same terminal",
  neighbors: "Six streaming neighbors",
  ...Object.fromEntries(workloadNames.map((key, i) => [key, workloadLabels[i]])),
  stream30: "30 updates/s",
  stream120: "120 updates/s",
};
export const browserNames = directSuites;
export const nodeNames = ["node", "bun"];
export const agentLabels = {
  sparse: "One changed cell",
  dense: "Full redraw",
  colored: "Styled redraw",
  history: "Append and read history",
};
export const resourceLabels = {
  tasks: "Main thread busy",
  gap: "Animation callback gap",
  heap: "JavaScript heap",
  backing: "V8 backing storage",
};
function round(v) {
  const n = Number(v.toFixed(6));
  return Object.is(n, -0) ? 0 : n;
}
export function median(values) {
  assert(values.length && values.every(Number.isFinite));
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}
export function distribution(values) {
  const seen = values.filter((v) => v !== null).sort((a, b) => a - b);
  const n = values.length;
  return {
    median: seen.length ? round(median(seen)) : null,
    p95: seen.length ? round(seen[Math.ceil(0.95 * seen.length) - 1]) : null,
    n,
    ...(n === seen.length ? {} : { observed: seen.length }),
  };
}

// A missing capture cannot silently remove an offered update from a
// service-level question. Use the entire population to choose the rank.
export function captureTargets(values) {
  const seen = values.filter((v) => v !== null).sort((a, b) => a - b);
  const at = (fraction) => seen[Math.ceil(fraction * values.length) - 1] ?? null;
  return { half: at(0.5), ninetyFive: at(0.95) };
}

// Differences are measured in pairs. The difference of two separately
// sorted values may refer to different positions within a frame.
export function blockDifferences(a, b) {
  assert.equal(a.length, b.length);
  let kept = 0;
  const perBlock = a.map((values, i) => {
    assert.equal(values.length, b[i].length);
    const differences = [];
    for (const [j, value] of values.entries()) {
      const peer = b[i][j];
      if (value !== null && peer !== null) differences.push(value - peer);
    }
    kept += differences.length;
    // The source clocks record at most three decimal places of milliseconds.
    // Remove cancellation error before counting strict wins and ties.
    return differences.length ? round(median(differences)) : null;
  });
  return { perBlock, kept };
}

export function paired(a, b) {
  const { perBlock, kept } = blockDifferences(a, b);
  const n = perBlock.length;
  const available = perBlock.filter((x) => x !== null);
  const mid = (arr) => (arr.some((x) => x !== null) ? round(median(arr.filter((x) => x !== null))) : null);
  return {
    median: mid(perBlock),
    low: available.length ? round(Math.min(...available)) : null,
    high: available.length ? round(Math.max(...available)) : null,
    halves: [mid(perBlock.slice(0, n / 2)), mid(perBlock.slice(n / 2))],
    lower: available.filter((v) => v < 0).length,
    blocks: available.length,
    kept,
  };
}

export function headless(dir) {
  const short = readJson(join(dir, "headless.json"));
  const steady = readJson(join(dir, "steady.json"));
  assert.equal(short.profile, "full");
  assert.equal(steady.profile, "steady");
  assert.deepEqual(steady.environment, short.environment);
  assert.deepEqual(steady.packages, short.packages, "Headless runs use different packages");
  const agent = verifyPeerNode(short);
  const long = verifyPeerNode(steady);
  const reuse = mapping(defaults, (id) => {
    const rows = short.blocks.flatMap((b) =>
      b.observations.filter((x) => x.id === headId(id, short.packages)).map((x) => x.reuse),
    );
    return { n: rows.length, exact: rows.filter((x) => x.status === "exact").length };
  });
  return { short, steady, agent, long, reuse };
}

function fromHeadless(series, runtime) {
  return mapping(defaults, (id) => {
    const { median, p95, n } = series[runtime][headId(id, series[runtime])];
    return { median: round(median), p95: round(p95), n };
  });
}

export function headlessTables({ agent, long }) {
  const result = {};
  for (const runtime of nodeNames) {
    result[runtime] = {
      agent: mapping(Object.keys(agentLabels), (key) => fromHeadless(agent[key].series, runtime)),
      memory: fromHeadless(long.memory.series, runtime),
      ...mapping(["short", "long"], (size) =>
        mapping(["elapsedMs", "throughputMiBs"], (metric) =>
          mapping(workloadNames, (key) =>
            fromHeadless(long[key === "redraw" ? "tui" : key][size][metric].series, runtime),
          ),
        ),
      ),
    };
  }
  return result;
}

// Each block starts all four libraries in separate processes. Compare VT.js
// to the lowest observed alternative in that block, even if different
// libraries lead in different blocks. Memory deltas can be zero or negative.
export function blockComparison(series, memory = false) {
  const other = defaults.filter((id) => id !== "vt").map((id) => series[headIds[id]].observations);
  const baseline = series[headId("vt", series)].observations;
  let lower = 0;
  const ratios = [];
  for (const { block, value } of baseline) {
    const best = Math.min(
      ...other.map((values) => {
        assert.equal(values[block].block, block);
        return values[block].value;
      }),
    );
    if (value < best) lower++;
    if (!memory) ratios.push(best / value);
  }
  return {
    lower,
    blocks: baseline.length,
    ...(memory
      ? {}
      : {
          minimum: round(Math.min(...ratios)),
          median: round(median(ratios)),
          maximum: round(Math.max(...ratios)),
        }),
  };
}

export function repetitions({ agent, long }) {
  return mapping(nodeNames, (rt) => ({
    agent: mapping(Object.keys(agentLabels), (key) => blockComparison(agent[key].series[rt])),
    memory: blockComparison(long.memory.series[rt], true),
    ...mapping(["long", "short"], (size) =>
      mapping(workloadNames, (key) => blockComparison(long[key === "redraw" ? "tui" : key][size].elapsedMs.series[rt])),
    ),
  }));
}

export function collect(study) {
  const { info, records } = study;
  const includeOffscreen = info.controls?.includeOffscreen === true;
  const arms = comparisonArms(info.controls ?? {});
  const reported = info.controls?.peer ? arms : studyProfiles(includeOffscreen);
  const byBlock = {},
    tables = {};
  const add = (panel, key, samples, deadline = false) => {
    const missed = mapping(arms, (id) => samples.filter((s) => s.arm === id && s.unmatched).length);
    const perArm = mapping(arms, (id) =>
      samples.filter((s) => s.arm === id).map((s) => (missed[id] ? s.values.map(() => null) : s.values)),
    );
    const table = mapping(reported, (id) => {
      const values = perArm[id].flat();
      const d = distribution(values);
      if (missed[id]) Object.assign(d, { missedBlocks: missed[id], blocks: perArm[id].length });
      if (deadline) Object.assign(d, captureTargets(values));
      return d;
    });
    (tables[panel] ??= {})[key] = table;
    (byBlock[panel] ??= {})[key] = perArm;
  };
  for (const name of browserNames) {
    if (!records[name]) continue;
    for (const measure of ["reply", "returned"])
      for (const key of workloadNames) {
        const rows = records[name].map((r) => ({
          arm: r.arm,
          values: r.samples.filter((s) => s.name === key).map((sample) => sample[measure]),
        }));
        add(name + "-" + measure, key, rows);
      }
  }
  for (const suite of [...programSuites, "capture"]) {
    if (!records[suite]) continue;
    const ask = suite !== "capture";
    const pages = records[suite].map((row) => {
      const groups = plan(row.block, info.smoke, ask);
      const groupsByName = Object.fromEntries(groups.map((g) => [g.name, g.entries.map((e) => row.samples[e.id])]));
      return { arm: row.arm, groupsByName, cost: row.cost, unmatched: row.unmatched };
    });
    for (const key of Object.keys(pathLabels)) {
      if (!pages[0].groupsByName[key]) continue;
      const measurements = (fn) =>
        pages.map((p) => ({ arm: p.arm, values: p.groupsByName[key].map(fn), unmatched: p.unmatched?.includes(key) }));
      add(
        suite,
        key,
        measurements((s) => (ask ? s.ack : s.captured)),
        !ask,
      );
      if (ask) {
        const suffix = suite.slice("program".length);
        add(
          "scheduled" + suffix,
          key,
          measurements((s) => s.ack + s.late),
        );
        add(
          "sent" + suffix,
          key,
          measurements((s) => s.sent),
        );
        add(
          "afterSend" + suffix,
          key,
          measurements((s) => s.ack - s.sent),
        );
      } else {
        for (const id of reported) {
          const observations = pages.filter((p) => p.arm === id).flatMap((p) => p.groupsByName[key]);
          tables.capture[key][id].scheduledWithin = observations.filter(
            (s) => s.captured !== null && s.captured + s.late <= 1000 / 30,
          ).length;
        }
      }
    }
    if (suite === "program") {
      for (const key of Object.keys(resourceLabels)) {
        const rows = pages.map(({ arm, cost }) => ({
          arm,
          values: [
            key === "tasks"
              ? (100 * cost.tasks) / cost.elapsed
              : key === "gap"
                ? median(cost.gaps)
                : (key === "heap" ? cost.usedSize : cost.backingStorageSize) / 2 ** 20,
          ],
        }));
        add("resources", key, rows);
      }
    }
  }
  if (records.echo) {
    const pages = records.echo.map((row) => {
      const [warm] = echoPlan(row.block, info.smoke);
      return { arm: row.arm, values: row.samples.slice(warm.entries.length) };
    });
    add(
      "capture",
      "echo",
      pages.map((p) => ({ arm: p.arm, values: p.values.map((s) => s.captured) })),
      true,
    );
    for (const id of reported) {
      const samples = pages.filter((p) => p.arm === id).flatMap((p) => p.values);
      tables.capture.echo[id].scheduledWithin = samples.filter(
        (s) => s.captured !== null && s.captured + s.late <= 1000 / 30,
      ).length;
    }
  }
  return { tables, byBlock };
}

export function downloadTables(assets) {
  return mapping(["brotli", "gzip", "raw"], (encoding) =>
    mapping(visible, (id) => {
      const files = assets[id].assets;
      const js = files["terminal.js"][encoding];
      const css = files["terminal.css"]?.[encoding] ?? 0;
      const wasm = files["ghostty-vt.wasm"]?.[encoding] ?? 0;
      return { js, css, wasm, total: js + css + wasm };
    }),
  );
}

export function comparisons(byBlock) {
  // Pair identical workload positions before taking medians. Retain
  // the duplicate only as a noise control, outside the library chart.
  const panels = Object.keys(byBlock).filter(
    (k) => programSuites.includes(k) || k === "capture" || k.endsWith("-reply"),
  );
  return mapping(panels, (panel) =>
    mapping(Object.keys(byBlock[panel]), (key) => {
      const arms = byBlock[panel][key];
      const references = ["xterm", "coder", "wterm", "addon", "wgpu", "duplicate", "canvas", "offscreen"];
      return mapping(
        references.filter((id) => Object.hasOwn(arms, id)),
        (id) => (id === "canvas" ? paired(arms.canvas, arms.coder) : paired(arms.vt, arms[id])),
      );
    }),
  );
}

export function summary(study, host) {
  const { info, versions } = study;
  const { smoke, environment, controls, assets } = info;
  assert(!smoke);
  for (const [key, value] of Object.entries(host.short.environment)) assert.equal(environment[key], value);
  // The same library must appear across the browser, short headless and
  // sustained workloads, even when each archive is independently valid.
  for (const [id, pkg] of Object.entries(host.short.packages)) {
    const pin = controls.packages[id];
    assert.equal(pkg.name, pin.name, "Different package in headless and browser measurements");
    assert.equal(pkg.version, pin.version, "Different versions in headless and browser measurements");
  }
  const { tables, byBlock } = collect(study);
  const publicData = {
    date: info.latest.slice(0, 10),
    cpu: environment.cpu,
    versions: { ...versions, ...host.short.runtimes },
    profiles: mapping(visible, (id) => {
      const { name, pkg, backend } = profiles[id];
      const { version } = controls.packages[pkg];
      return { name, version, backend };
    }),
    addon: controls.packages.webgl.version,
    grid,
    downloads: downloadTables(assets),
    browser: tables,
    pairs: comparisons(byBlock),
    headless: headlessTables(host),
    repetitions: repetitions(host),
    reuse: host.reuse,
  };
  return { publicData, byBlock };
}

export function verifiedReport(dir = archive) {
  const study = readStudy(dir);
  assert(study.info.latest, "Missing check against npm latest");
  const rendering = readJson(join(dir, "rendering.json"));
  const hold = checkRendering(rendering, study);
  const dispatch = checkDispatch(readJson(join(dir, "dispatch.json")), study);
  const lines = (file) => parseRecords(readFileSync(join(dir, file)));
  const surface = checkSurface(lines("surface.jsonl"), study);
  const panes = checkPaneRuns(lines("panes.jsonl"), study);
  const contexts = checkPaneRuns(lines("contexts.jsonl"), study, false, true);
  const host = headless(dir);
  const result = summary(study, host);
  return {
    study,
    host,
    ...result,
    dispatch,
    rendering,
    surface,
    panes,
    contexts,
    publicData: { ...result.publicData, hold },
  };
}
