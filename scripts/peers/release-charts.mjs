// Release charts use disjoint session endpoints and the published headless workers.
// Do not substitute a later peer version in an earlier block.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../benchmark-canvas.mjs";
import { comparisonArms, engineFor } from "./manifest.mjs";
import { names, hundredths as f } from "./pane-setups.mjs";
import { profiles, seeds, studyProfiles } from "./profiles.mjs";
import { readHost } from "./release-headless.mjs";
import { chromeSessions, releaseDir, table } from "./release-sessions.mjs";
import { collect, comparisons, downloadTables, mapping, paired, pathLabels, readJson } from "./summarize.mjs";
import { readStudy } from "./verify.mjs";

const supplemental = join(releaseDir, "wterm");
const only = ["program-firefox", "program-webkit"];
const charts = join(releaseDir, "charts.json");

export function supplementalHashes() {
  return mapping(
    ["manifest.json", ...only.flatMap((s) => seeds.map((_, n) => s + "-" + (n + 1) + ".jsonl.gz"))],
    (name) => hash(readFileSync(join(supplemental, name))),
  );
}

function readSupplement(chrome) {
  const build = readJson(join(supplemental, "build.json"));
  assert.deepEqual(build.recordings, supplementalHashes());
  assert.match(build.commit, /^[0-9a-f]{40}$/);
  const original = chrome.study.info;
  const candidate = { ...original.controls.candidate, version: chrome.build.version };
  const study = readStudy(supplemental, { candidate, only, includeOffscreen: true, peer: "wterm" });
  assert.deepEqual(study.info.controls, { ...original.controls, candidate, peer: "wterm" });
  assert.deepEqual(study.info.environment, original.environment);
  assert.deepEqual(study.info.assets, original.assets);
  assert(study.info.latest);
  return study;
}

// Only display configurations actually timed in each pass.
export function releaseCharts(chrome = chromeSessions(), host = readHost(chrome)) {
  const { info, versions } = chrome.study;
  const extra = readSupplement(chrome);
  const { tables, byBlock } = collect(extra);
  const { versions: runtimes, ...results } = host;
  const packages = info.controls.packages;
  const entries = studyProfiles(true);
  const panels = { ...chrome.byBlock, ...byBlock };
  const offscreenPairs = mapping(["capture", "program"], (suite) =>
    mapping(Object.keys(panels[suite]), (key) => {
      const arms = panels[suite][key];
      return mapping(["vt", "addon", "wgpu", "coder", "offscreenRepeat"], (id) => paired(arms.offscreen, arms[id]));
    }),
  );
  const data = {
    date: info.latest.slice(0, 10),
    cpu: info.environment.cpu,
    versions: { ...versions, ...extra.versions, ...runtimes },
    profiles: mapping(entries, (id) => {
      const { name, pkg, backend } = profiles[id];
      const version = pkg === "vt118" ? chrome.build.version : packages[pkg].version;
      return { name: id === "offscreen" ? "VT.js offscreen" : name, version, backend };
    }),
    grid: info.controls.grid,
    addon: packages.webgl.version,
    downloads: downloadTables(info.assets),
    browser: { ...chrome.tables, ...tables },
    pairs: comparisons(panels),
    offscreenPairs,
    ...results,
  };
  const arms = comparisonArms(extra.info.controls);
  const rows = only.flatMap((suite) =>
    Object.entries(tables[suite]).map(([key, group]) => [
      (engineFor(suite) === "firefox" ? "Firefox" : "WebKit") + " · " + pathLabels[key],
      ...arms.map((id) => {
        const d = group[id];
        return d.missedBlocks
          ? "Withheld (" + d.missedBlocks + "/" + d.blocks + " missed)"
          : f(d.median) + " / " + f(d.p95) + " (" + d.n + ")";
      }),
    ]),
  );
  const blocks = only.flatMap((suite) =>
    ["vt", "offscreen"].flatMap((id) =>
      ["wterm", "wgpu"].map((peer) => {
        const d = paired(byBlock[suite].neighbors[id], byBlock[suite].neighbors[peer]);
        return [
          engineFor(suite) === "firefox" ? "Firefox" : "WebKit",
          names[id],
          names[peer],
          f(d.median),
          d.blocks ? d.lower + "/" + d.blocks : "—",
          d.kept,
          d.halves.map(f).join(" / "),
        ];
      }),
    ),
  );
  return {
    data,
    comparison: table(["Program response, ms", ...arms.map((id) => names[id])], rows),
    paired: table(
      ["Browser", "VT.js", "Reference", "Difference, ms", "VT.js earlier", "Pairs", "Cycle medians"],
      blocks,
    ),
  };
}

export function verifyReleaseCharts(chrome, host) {
  const report = releaseCharts(chrome, host);
  assert.deepEqual(readJson(charts), report.data, "Rebuild the release charts from the checked observations");
  const doc = readFileSync(releaseDir + ".md", "utf8");
  for (const section of [report.comparison, report.paired])
    assert(doc.includes(section), "Update the focused wterm comparison");
}
if (import.meta.main) {
  const { data, comparison, paired } = releaseCharts();
  if (process.argv[2] === "--json") console.log(JSON.stringify(data, null, 2));
  else console.log(comparison + "\n\n" + paired);
}
