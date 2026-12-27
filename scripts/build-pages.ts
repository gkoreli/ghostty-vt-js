import assert from "node:assert/strict";
import { mkdir, rename, rm, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { BenchmarkData, WebglMeasure } from "../packages/ghostty-vt-js/demo/benchmarks.ts";
import { summarizeCadence } from "./summarize-cadence.mjs";
import { verifyCanvas } from "./check-canvas-paired.mjs";
import { verifyReplies } from "./bench-replies.mjs";
import { verifyScreens } from "./bench-screens.mjs";
import { verifyWebglArchive } from "./check-webgl.mjs";

const output = resolve("dist/pages");
const demo = "packages/ghostty-vt-js/demo";
const benchmarkData = await benchmarks();
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const pages = ["landing", "playground", "showcase", "benchmarks"];
// The landing page also loads showcase.html in an iframe. HTML entries let Bun preload shared modules in both.
const build = await Bun.build({
  entrypoints: pages.map((page) => `${demo}/${page}.html`),
  outdir: output,
  target: "browser",
  splitting: true,
  naming: { asset: "[name].[ext]" },
  minify: true,
});
if (!build.success) throw new AggregateError(build.logs, "Pages build failed");
await rename(`${output}/landing.html`, `${output}/index.html`);
await Bun.write(`${output}/benchmarks.json`, JSON.stringify(benchmarkData));
await copyFile("packages/ghostty-vt-js/wasm/ghostty-vt.wasm", `${output}/ghostty-vt.wasm`);
for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) await copyFile(file, `${output}/${file}`);
await Bun.write(`${output}/.nojekyll`, "");
console.log(`Built GitHub Pages in ${output}`);

type Identity = { name: string; version: string };
type Times = { median: number; p95: number };
type Sizes = { raw: number; gzip: number; brotli: number };
type Bundle = Identity & {
  terminal: Sizes;
  canvas?: Sizes;
  wasm?: Sizes & { sha256: string };
  css?: Sizes;
};

function samePackage(a: Identity, b: Identity): boolean {
  return a.name === b.name && a.version === b.version;
}

function median(values: number[]): number {
  assert(values.length > 0, "Expected benchmark rounds");
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Project the recorded measurements into chart values. Never publish the full samples in the Pages payload. */
async function benchmarks(): Promise<BenchmarkData> {
  const dir = "docs/benchmarks/1.18.0";
  const [parse, agent, bundles, artifact] = await Promise.all([
    Bun.file(`${dir}/parse.json`).json() as Promise<{
      machine: { cpu: string };
      results: {
        runtime: string;
        summary: { output: string; ghostty: { wallMs: Times }; xterm: { wallMs: Times } }[];
      }[];
    }>,
    Bun.file(`${dir}/agent.json`).json() as Promise<{
      runtime: string;
      lines: number;
      panes: number;
      rounds: (Identity & {
        results: Record<string, { median: number }>;
        memory: Record<"before" | "after", { rss: number; external: number }>;
      })[];
    }>,
    Bun.file(`${dir}/bundles.json`).json() as Promise<{ bun: string; results: Bundle[] }>,
    Bun.file(`${dir}/artifact.json`).json() as Promise<{ artifact: Identity & { wasm: { sha256: string } } }>,
  ]);
  const release = artifact.artifact;
  function bundle(name: string, version: string): Bundle {
    const result = bundles.results.find((entry) => samePackage(entry, { name, version }));
    assert(result, `Missing browser bundle for ${name} ${version}`);
    return result;
  }
  const vt = bundle(release.name, release.version);
  const coder = bundle("ghostty-web", "0.4.0");
  const next = bundle("ghostty-web", "0.4.0-next.66.gf027daf");
  const xterm = bundle("@xterm/xterm", "6.0.0");
  assert(vt.canvas && vt.wasm && xterm.css, "Missing a measured browser asset");
  assert.equal(vt.wasm.sha256, release.wasm.sha256, "Bundle and package WASM differ");

  const previous = { name: release.name, version: "1.17.0" };
  const screens = verifyScreens(await Bun.file(`${dir}/screens.json`).json(), release, previous.version);
  const replies = verifyReplies(await Bun.file(`${dir}/replies.json`).json(), release, previous.version);
  const screenLabels = new Map([
    ["sparse", "Sparse rows"],
    ["dense", "Dense rows"],
    ["color", "Colored spans"],
  ]);
  const direct = parse.results.map(({ runtime }) => {
    const costs: BenchmarkData["reads"]["direct"][number]["costs"] = [];
    for (const row of screens) {
      if (row.runtime !== runtime) continue;
      const label = screenLabels.get(row.name);
      assert(label);
      costs.push({ label, unit: "µs", prior: row.priorNs / 1000, current: row.candidateNs / 1000 });
    }
    for (const row of replies) {
      if (row.runtime !== runtime) continue;
      const label =
        row.perWrite === 1 ? (row.listeners === 1 ? "One listener" : "Three listeners") : "128 queries/write";
      costs.push({ label, unit: "ns", prior: row.priorNs, current: row.candidateNs });
    }
    assert.equal(costs.length, 6);
    return { runtime, costs };
  });
  const headless = { name: "@xterm/headless", version: "6.0.0" };
  const vtLabel = `Ghostty VT.js ${vt.version}`;
  const xtermLabel = `xterm.js ${headless.version}`;
  const ghosttyPackage = { label: vtLabel, tone: "vt" } as const;
  const xtermPackage = { label: xtermLabel, tone: "xterm" } as const;
  const readPackages = [
    ghosttyPackage,
    { label: `Ghostty VT.js ${previous.version}`, tone: "prior" as const },
    xtermPackage,
  ];
  const workloads = [
    {
      key: "unchanged",
      label: "Unchanged viewport",
      description: "Read the visible screen repeatedly with no intervening write.",
    },
    { key: "oneCell", label: "One changed cell", description: "Read the visible screen after one cell changes." },
    {
      key: "redraw",
      label: "Redraw then screen read",
      description: "Read screen rows after every line in the viewport changes.",
    },
    {
      key: "redrawText",
      label: "Redraw then formatted text",
      description: "Read plain text after a full redraw using the formatter where available.",
    },
    {
      key: "history",
      label: "Full history",
      description: `Read the full ${agent.lines.toLocaleString("en")} lines, including scrollback.`,
    },
  ];

  const asset = (label: string, tone: "js" | "wasm" | "css", { raw, gzip, brotli }: Sizes) => ({
    label,
    tone,
    bytes: { raw, gzip, brotli },
  });
  const wasm = asset("Separate WASM", "wasm", vt.wasm);
  const readOrder = [release, previous, headless].map((pkg) => agent.rounds.filter((entry) => samePackage(entry, pkg)));
  const browserCases = [
    ["plain", "Plain log"],
    ["styled", "Styled log"],
    ["unicode", "CJK text"],
    ["redraw", "Synchronized redraws"],
  ];
  const [first, repeat] = verifyWebglArchive();
  assert.equal(first.meta.v118.wasm, vt.wasm.sha256);
  assert.equal(first.cpu, parse.machine.cpu);
  const webgl: BenchmarkData["webgl"] = {
    browser: first.browser,
    packages: [
      { label: `VT.js ${release.version}`, tone: "vt" },
      { label: `VT.js ${previous.version}`, tone: "prior" },
      { label: `xterm.js ${xterm.version}`, tone: "xterm" },
    ],
    addon: first.bundle.addon.version,
    runs: [first, repeat].map(({ cases, sessions }) => {
      function project(key: WebglMeasure) {
        return browserCases.map(([workload, label], i) => {
          const row = cases.original[key][i];
          assert.equal(row.workload, workload);
          const [prior, current, peer] = row.measurements;
          return { label, measurements: [current, prior, peer] };
        });
      }
      return {
        metrics: {
          submitted: project("submitted"),
          reply: project("reply"),
          returned: project("returned"),
          draw: project("draw"),
          gpuMs: project("gpuMs"),
          pixel: project("pixel"),
        },
        quiet: sessions.quiet,
        busy: sessions.busy,
        thread: sessions.thread,
      };
    }),
  };
  const comparison = await verifyCanvas(`${dir}/canvas`);
  const stages = browserCases.map(([key, label]) => {
    const measurements = ["candidate", "coder"].map((id) => {
      const row = comparison.native.find(
        (r: { id: string; workload: string }) => r.id === id && r.workload === "burst " + key,
      );
      assert(row?.stages, "Missing cursor reply trace");
      return {
        returned: row.stages.returned.median,
        wait: row.stages.wait?.median ?? null,
        firstNative: row.stages.firstNative.median,
        native: row.stages.native.median,
        outsideNative: row.stages.outsideNative.median,
      };
    });
    return { label, measurements };
  });
  const summaryOf = ({ median, p95 }: { median: number; p95: number }) => ({ median, p95 });
  function pairedCases(kind: "default" | "queued") {
    return browserCases.map(([key, label]) => ({
      label,
      measurements: ["candidate", "release", "coder"].map((id) => {
        const matches = (row: { kind: string; workload: string; id: string }) =>
          row.kind === kind && row.workload === key && row.id === id;
        const draw = comparison.draw.find(matches);
        const readback = comparison.pixel.find(matches);
        assert(draw && readback, "Missing paired Canvas sample");
        return {
          returned: summaryOf(draw.returned),
          reply: summaryOf(draw.reply),
          draw: summaryOf(draw.draw),
          submit: summaryOf(draw.submit),
          pixel: summaryOf(readback.pixel),
        };
      }),
    }));
  }
  async function canvas(file: string, peer: Bundle) {
    const source = await Bun.file(`${dir}/${file}.jsonl`).text();
    const records = source
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const summary = summarizeCadence(records);
    const sameEngine = records[0].wasm === records[2].wasm;
    const speedBuild = records[3].speedBuild === true;
    const packages = [
      ghosttyPackage,
      { label: sameEngine ? "ghostty-web next" : "ghostty-web 0.4.0", tone: "coder" as const },
    ];
    const workloads = browserCases.map(([id, label]) => {
      const measurements = [release, peer].map((pkg) => {
        const row = summary.find((row) => samePackage(row, pkg) && row.workload === "burst " + id);
        assert(row, "Missing " + pkg.name + " " + id + " sample");
        return { reply: row.reply, pixel: row.afterCallbacks };
      });
      return { label, measurements };
    });
    return {
      version: peer.version,
      browser: records[3].chromium,
      sameEngine,
      speedBuild,
      repeat: file === "canvas/cadence",
      delivery: records[3].delivery ?? "default",
      packages,
      workloads,
    };
  }
  return {
    release: release.version,
    machine: parse.machine.cpu,
    webgl,
    writes: {
      packages: [ghosttyPackage, xtermPackage],
      runtimes: parse.results.map(({ runtime, summary }) => ({
        runtime,
        workloads: summary.map(({ output, ghostty, xterm }) => ({
          label: output,
          measurements: [ghostty, xterm].map(({ wallMs: { median, p95 } }) => ({ median, p95 })),
        })),
      })),
    },
    reads: {
      runtime: `Node ${agent.runtime}`,
      packages: readPackages,
      workloads: workloads.map(({ key, label, description }) => ({
        label,
        description,
        measurements: readOrder.map((rounds) => median(rounds.map((entry) => entry.results[key].median))),
      })),
      panes: agent.panes,
      direct,
      memory: readOrder.map((rounds) => {
        const delta = (k: "rss" | "external") => median(rounds.map(({ memory }) => memory.after[k] - memory.before[k]));
        return { resident: delta("rss"), external: delta("external") };
      }),
    },
    paired: {
      browser: comparison.chromium,
      packages: [
        { label: `VT.js ${release.version}`, tone: "vt" },
        { label: `VT.js ${previous.version}`, tone: "prior" },
        { label: "ghostty-web next", tone: "coder" },
      ],
      cases: { default: pairedCases("default"), queued: pairedCases("queued") },
    },
    stages,
    canvas: await Promise.all([
      canvas("same-engine", next),
      canvas("canvas/cadence", next),
      canvas("canvas/callback", next),
      canvas("canvas/parsed", next),
      canvas("canvas/fast", next),
      canvas("cadence", coder),
    ]),
    downloads: {
      bun: bundles.bun,
      builds: [
        { label: vtLabel + " (auto)", assets: [asset("JS", "js", vt.terminal), wasm] },
        { label: `${vtLabel} Canvas`, assets: [asset("JS", "js", vt.canvas), wasm] },
        { label: `Coder ghostty-web ${next.version}`, assets: [asset("JS with embedded WASM", "js", next.terminal)] },
        { label: `Coder ghostty-web ${coder.version}`, assets: [asset("JS with embedded WASM", "js", coder.terminal)] },
        {
          label: `xterm.js ${xterm.version} + WebGL addon`,
          assets: [asset("JS with addon", "js", first.bundle.terminal), asset("CSS", "css", xterm.css)],
        },
        {
          label: `xterm.js ${xterm.version} (DOM)`,
          assets: [asset("JS", "js", xterm.terminal), asset("CSS", "css", xterm.css)],
        },
      ],
    },
  };
}
