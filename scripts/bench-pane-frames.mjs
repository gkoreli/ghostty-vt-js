// bun scripts/bench-pane-frames.mjs <new.jsonl> [--streams|--draw|--cpu|--host|--uploads|--replies engine] [--smoke] [--candidate unpacked-package]
// Trace only isolated pages served by the loopback fixture. Keep these recordings out of the main timing tables.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "playwright";
import { identity } from "./benchmark-packages.mjs";
import { browserAssets, prepare } from "./peers/assets.mjs";
import { frameMetrics, traceOrder, traceProbe } from "./peers/frame-trace.mjs";
import { drawMetrics, drawOrder, drawProbe } from "./peers/draw-order.mjs";
import { cadences, sendPlan, streamMetrics, streamProbe } from "./peers/pane-streams.mjs";
import { sites, hostMetrics, hostProbe } from "./peers/pane-host.mjs";
import { uploadMetrics, uploadOrder, uploadTrial } from "./peers/pane-uploads.mjs";
import { checkCpuBlock, cpuOrder, cpuTrial } from "./peers/stream-cpu.mjs";
import { panePlan } from "./peers/panes.mjs";
import { replyMetrics, replyProbe } from "./peers/pane-replies.mjs";
import { fixturesFor } from "./peers/pty.mjs";
import { pathTrial } from "./peers/trial.mjs";
import { manifest } from "./peers/manifest.mjs";

const trials = {
  frames: { schedule: traceOrder, check: frameMetrics, probe: ({ arm }) => traceProbe(arm) },
  streams: {
    schedule: (small) => traceOrder(small, cadences),
    check: streamMetrics,
    packets: sendPlan,
    probe: ({ streams }) => streamProbe(streams),
  },
  host: {
    schedule: (small) => traceOrder(small, sites),
    check: hostMetrics,
    packets: (block, _, small) => sendPlan(block, "together", small),
    probe: ({ streams, mode }) => hostProbe(streams, mode),
  },
  draw: { schedule: drawOrder, check: drawMetrics, probe: ({ mode }) => drawProbe(mode) },
  cpu: { schedule: cpuOrder },
  uploads: { schedule: uploadOrder },
  replies: { schedule: (small, engine) => traceOrder(small, [engine]), check: replyMetrics, probe: replyProbe },
};
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    smoke: { type: "boolean" },
    ...Object.fromEntries(Object.keys(trials).map((key) => [key, { type: key === "replies" ? "string" : "boolean" }])),
    candidate: { type: "string" },
  },
});
assert.equal(positionals.length, 1, "Supply a new output file");
const selected = Object.keys(trials).filter((key) => values[key] !== undefined);
assert(selected.length <= 1, "Choose just one diagnostic");
const engine = values.replies ?? "chromium";
assert(["chromium", "firefox", "webkit"].includes(engine), "Choose chromium, firefox or webkit");
const runner = { chromium, firefox, webkit }[engine];
const trial = trials[selected[0] ?? "frames"];
assert.equal(Bun.version, "1.5.0", "Use the pinned Bun toolchain");
const out = positionals[0];
const smoke = values.smoke ?? false;
const pkg = values.candidate && resolve(values.candidate);
const candidate = pkg ? identity(pkg) : undefined;
const dir = mkdtempSync(join(tmpdir(), "frame-trace-"));
try {
  await prepare(dir, pkg);
  const builds = await browserAssets(dir, candidate);
  const order = trial.schedule(smoke, values.replies);
  const assets = Object.fromEntries(order[0].arms.map((id) => [id, builds[id].report]));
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
        const controls = manifest(candidate);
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
      const fixtures = fixturesFor(groups, Boolean(values.replies));
      const streams = trial.packets?.(block, mode, smoke);
      if (streams) fixtures.neighbors = streams.events.map((e) => e.bytes);
      for (const arm of arms) {
        const start = new Date().toISOString();
        console.log(start, block, mode, arm);
        const probe = trial.probe({ arm, mode, streams, groups });
        const row = {
          start,
          block,
          mode,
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
