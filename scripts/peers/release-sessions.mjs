// Rebuild release tables from the two Chrome sessions without starting a browser.
// A packaging change can reuse evidence only when the files actually exercised match.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../benchmark-canvas.mjs";
import { identity } from "../benchmark-packages.mjs";
import { verifyCandidate } from "./assets.mjs";
import { featured, hundredths as f, names, presentations, setups } from "./pane-setups.mjs";
import { paneArchive, paneResources } from "./pane-tables.mjs";
import { seeds } from "./profiles.mjs";
import { collect, downloadTables, paired, pathLabels } from "./summarize.mjs";
import { readStudy } from "./verify.mjs";

const dir = "docs/benchmarks/1.19.0";
export { dir as releaseDir };
const suites = ["capture", "program"];
const read = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(read(path));
export const table = (headers, rows) =>
  [headers, headers.map((_, i) => (i ? "---:" : "---")), ...rows]
    .map((row) => "| " + row.join(" | ") + " |")
    .join("\n");
const fraction = (d) => (d.observed ?? d.n) + "/" + d.n;
const time = (d) => f(d.median) + " / " + f(d.p95);

export function checksums() {
  const files = ["manifest.json", ...suites.flatMap((name) => seeds.map((_, i) => name + "-" + (i + 1) + ".jsonl.gz"))];
  return Object.fromEntries(files.map((file) => [file, hash(readFileSync(join(dir, file)))]));
}

export function chromeSessions(pkg) {
  const build = json(join(dir, "build.json"));
  assert.deepEqual(checksums(), build.recordings, "Release recording checksums differ");
  const source = json(join(paneArchive, "build.json"));
  const candidate = source.package;
  assert.match(build.commit, /^[0-9a-f]{40}$/);
  assert.equal(build.version, "1.19.0");
  if (pkg)
    assert.deepEqual(
      identity(pkg),
      { ...candidate, version: build.version },
      "The release differs from the timed build",
    );
  const study = readStudy(dir, { candidate, includeOffscreen: true, only: suites });
  const { info, versions } = study;
  assert(info.latest);
  assert.equal(info.controls.packages.wterm.version, "0.6.2");
  assert.equal(versions.chromium, source.browsers.chromium);
  for (const id of ["vt", "canvas"]) assert.deepEqual(info.assets[id], source.assets[id]);
  const { tables, byBlock } = collect(study);
  const resources = paneResources(study.records.program, []);
  tables.resources.thread = Object.fromEntries(setups.map((id) => [id, resources[id].thread]));
  return { build, study, tables, byBlock, resources };
}

export function sessions(pkg) {
  return sessionTables(chromeSessions(pkg));
}

function sessionTables({ build, study: { info }, tables, byBlock, resources }) {
  const row = (label, fn) => [label, ...featured.map(fn)];
  const image = tables.capture.neighbors;
  const reply = tables.program.neighbors;
  const highlights = table(
    ["Six streaming neighbors", "VT.js default", "VT.js offscreen", "xterm.js WebGL2", "wterm WebGL2", "ghostty-web"],
    [
      row("Key to image, ms", (id) => time(image[id])),
      row("Images captured", (id) => fraction(image[id])),
      row("Images by 33.33 ms", (id) => image[id].scheduledWithin + "/" + image[id].n),
      row("Key to confirmed reply, ms", (id) => time(reply[id])),
      row("Main-thread CPU", (id) => (resources[id].thread === null ? "—" : f(resources[id].thread.median) + "%")),
    ],
  );
  const pairedRows = suites.flatMap((suite) =>
    presentations.flatMap(({ id, repeat, label }) =>
      ["addon", "wgpu", "coder", "xterm", "wterm", "canvas", repeat].map((other) => {
        const cells = byBlock[suite].neighbors;
        const d = paired(cells[id], cells[other]);
        return [
          suite === "capture" ? "Image" : "Reply",
          label,
          names[other],
          f(d.median),
          d.lower + "/" + d.blocks,
          d.kept,
          d.halves.map(f).join(" / "),
        ];
      }),
    ),
  );
  const comparisons = table(
    ["Endpoint", "VT.js", "Reference", "Difference, ms", "VT.js earlier", "Paired keys", "Cycle medians, ms"],
    pairedRows,
  );
  const detail = (suite, show) =>
    table(
      ["Workload", ...setups.map((id) => names[id])],
      Object.entries(tables[suite]).map(([key, group]) => [pathLabels[key], ...setups.map((id) => show(group[id]))]),
    );
  const downloads = downloadTables(info.assets);
  const size = table(
    ["Renderer", "JS", "CSS", "Separate WASM", "Brotli total", "gzip total", "Raw total"],
    Object.entries(downloads.brotli).map(([id, d]) => [
      names[id],
      d.js,
      d.css,
      d.wasm,
      d.total,
      downloads.gzip[id].total,
      downloads.raw[id].total,
    ]),
  );
  return {
    commit: build.commit,
    highlights,
    images: detail("capture", (d) => f(d.half) + " / " + f(d.ninetyFive) + " (" + fraction(d) + ")"),
    replies: detail("program", (d) => time(d) + " (" + fraction(d) + ")"),
    comparisons,
    size,
  };
}

export function verifySessions() {
  const samples = chromeSessions();
  const { commit, ...tables } = sessionTables(samples);
  const doc = read(dir + ".md");
  assert(doc.includes("/commit/" + commit));
  for (const [name, body] of Object.entries(tables))
    assert(doc.includes(body), "Regenerate the 1.19.0 " + name + " table");
  for (const path of ["README.md", "packages/ghostty-vt-js/README.md"])
    assert(read(path).includes(tables.highlights), "Stale Chrome results in " + path);
  return samples;
}

if (import.meta.main) {
  const samples = chromeSessions(process.argv[2]);
  if (process.argv[2]) await verifyCandidate(process.argv[2], samples.study.info);
  const { commit, ...tables } = sessionTables(samples);
  console.log(commit);
  for (const [key, md] of Object.entries(tables)) console.log("\n" + key + "\n\n" + md);
}
