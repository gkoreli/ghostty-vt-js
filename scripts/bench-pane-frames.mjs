// bun scripts/bench-pane-frames.mjs <new.jsonl> [--streams|--draw|--cpu|--host|--uploads|--surfaces|--rates|--coalescing|--replies engine|--copies engine] [--smoke] [--candidate unpacked-package] [--include-offscreen]
// Trace only isolated pages served by the loopback fixture. Keep these recordings out of the main timing tables.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "playwright";
import { identity } from "./benchmark-packages.mjs";
import { browserAssets, prepare } from "./peers/assets.mjs";
import { frameMetrics, switches, traceOrder, traceProbe } from "./peers/frame-trace.mjs";
import { drawMetrics, drawOrder, drawProbe } from "./peers/draw-order.mjs";
import { cadences, sendPlan, streamMetrics, streamProbe } from "./peers/pane-streams.mjs";
import { sites, hostMetrics, hostProbe } from "./peers/pane-host.mjs";
import { coalescingTrial } from "./peers/pane-coalescing.mjs";
import {
  rateMetrics,
  rateOrder,
  rateProbe,
  surfaceMetrics,
  surfaceOrder,
  surfacePackets,
  surfaceProbe,
} from "./peers/pane-surfaces.mjs";
import { uploadMetrics, uploadOrder, uploadTrial } from "./peers/pane-uploads.mjs";
import { checkCpuBlock, cpuOrder, cpuTrial } from "./peers/stream-cpu.mjs";
import { panePlan } from "./peers/panes.mjs";
import { replyMetrics, replyProbe } from "./peers/pane-replies.mjs";
import { copyMetrics, copyOrder, copyProbe } from "./peers/pane-copies.mjs";
import { fixturesFor } from "./peers/pty.mjs";
import { pathTrial } from "./peers/trial.mjs";
import { manifest } from "./peers/manifest.mjs";

const surfaces = (schedule) => ({
  schedule,
  check: surfaceMetrics,
  packets: surfacePackets,
  probe: ({ streams, mode, neighbor }) => surfaceProbe(streams, mode, neighbor),
});

const trials = {
  frames: {
    schedule: (small, extra) => traceOrder(small, switches, extra),
    check: frameMetrics,
    probe: ({ arm }) => traceProbe(arm),
  },
  streams: {
    schedule: (small, extra) => traceOrder(small, cadences, extra),
    check: streamMetrics,
    packets: sendPlan,
    probe: ({ streams }) => streamProbe(streams),
  },
  host: {
    schedule: (small, extra) => traceOrder(small, sites, extra),
    check: hostMetrics,
    packets: (block, _, small) => sendPlan(block, "together", small),
    probe: ({ streams, mode }) => hostProbe(streams, mode),
  },
  surfaces: surfaces(surfaceOrder),
  rates: { schedule: rateOrder, probe: rateProbe, check: rateMetrics, packets: surfacePackets },
  coalescing: coalescingTrial,
  draw: { schedule: drawOrder, check: drawMetrics, probe: ({ mode }) => drawProbe(mode) },
  cpu: { schedule: cpuOrder },
  uploads: { schedule: uploadOrder },
  replies: {
    schedule: (small, extra, engine) => traceOrder(small, [engine], extra),
    check: replyMetrics,
    probe: replyProbe,
  },
  copies: { schedule: copyOrder, check: copyMetrics, probe: ({ mode }) => copyProbe(mode) },
};
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    smoke: { type: "boolean" },
    "include-offscreen": { type: "boolean" },
    ...Object.fromEntries(
      Object.keys(trials).map((key) => [key, { type: key === "replies" || key === "copies" ? "string" : "boolean" }]),
    ),
    candidate: { type: "string" },
  },
});
assert.equal(positionals.length, 1, "Supply a new output file");
const selected = Object.keys(trials).filter((key) => values[key] !== undefined);
assert(selected.length <= 1, "Choose just one diagnostic");
const engine = values.replies ?? values.copies ?? "chromium";
assert(["chromium", "firefox", "webkit"].includes(engine), "Choose chromium, firefox or webkit");
const runner = { chromium, firefox, webkit }[engine];
const trial = trials[selected[0] ?? "frames"];
assert.equal(Bun.version, "1.5.0", "Use the pinned Bun toolchain");
const out = positionals[0];
const smoke = values.smoke ?? false;
const pkg = values.candidate && resolve(values.candidate);
const candidate = pkg ? identity(pkg) : undefined;
const includeOffscreen = values["include-offscreen"] ?? false;
if (values.surfaces || values.rates || values.coalescing)
  assert(includeOffscreen, "Surface placement requires --include-offscreen");
const controls = manifest(candidate, { includeOffscreen });
const dir = mkdtempSync(join(tmpdir(), "frame-trace-"));
try {
  await prepare(dir, pkg, controls.packages);
  const builds = await browserAssets(dir, candidate);
  const order = trial.schedule(smoke, includeOffscreen, engine);
  const armsInStudy = [...new Set(order.flatMap((step) => step.arms))];
  const assets = Object.fromEntries(armsInStudy.map((id) => [id, builds[id].report]));
  let version;
  for (const step of order) {
    const { arms, block, mode } = step;
    const browser = await runner.launch({
      executablePath: process.env["PLAYWRIGHT_" + engine.toUpperCase() + "_EXECUTABLE"],
      args: mode === "without-input-deferral" ? ["--disable-features=DeferRendererTasksAfterInput"] : [],
    });
    try {
      if (!version) {
        version = browser.version();
        writeFileSync(out, JSON.stringify({ assets, controls, version, smoke }) + "\n", { flag: "wx" });
      }
      assert.equal(browser.version(), version);
      if (values.uploads) {
        for (const arm of arms) {
          console.log(new Date().toISOString(), block, "WebGL2", step.scale, arm);
          const row = await uploadTrial(browser, builds[arm], arm, step, smoke);
          uploadMetrics(row, step, smoke);
          appendFileSync(out, JSON.stringify(row) + "\n");
        }
        continue;
      }
      if (values.cpu) {
        console.log(new Date().toISOString(), block, "CPU", step.visits.join(" "));
        const row = await cpuTrial(browser, builds, step);
        checkCpuBlock(row, step);
        appendFileSync(out, JSON.stringify(row) + "\n");
        continue;
      }
      const groups = panePlan(block, smoke);
      const fixtures = fixturesFor(groups, Boolean(values.replies || values.copies));
      const streams = trial.packets?.(block, mode, smoke);
      if (streams) fixtures.neighbors = streams.events.map((e) => e.bytes);
      for (const [slot, arm] of arms.entries()) {
        const start = new Date().toISOString();
        const neighbor = step.neighbors?.[slot];
        console.log(start, block, mode, neighbor ? arm + "/" + neighbor : arm);
        const probe = trial.probe({ arm, mode, streams, groups, neighbor });
        const row = {
          start,
          block,
          mode,
          ...(neighbor ? { neighbor } : {}),
          ...(await pathTrial(browser, builds, arm, groups, fixtures, probe)),
        };
        trial.check(row, smoke);
        appendFileSync(out, JSON.stringify(row) + "\n");
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
