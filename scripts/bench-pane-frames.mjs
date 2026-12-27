// bun scripts/bench-pane-frames.mjs <new.jsonl> [--smoke] [--candidate unpacked-package]
// Trace only isolated pages served by the loopback fixture. Keep these recordings out of the main timing tables.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { identity } from "./benchmark-packages.mjs";
import { browserAssets, prepare } from "./peers/assets.mjs";
import { frameMetrics, traceOrder, traceProbe, traced } from "./peers/frame-trace.mjs";
import { panePlan } from "./peers/panes.mjs";
import { fixturesFor } from "./peers/pty.mjs";
import { pathTrial } from "./peers/trial.mjs";
import { manifest } from "./peers/manifest.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { smoke: { type: "boolean" }, candidate: { type: "string" } },
});
assert.equal(positionals.length, 1, "Supply a new output file");
assert.equal(Bun.version, "1.5.0", "Use the pinned Bun toolchain");
const out = positionals[0];
const smoke = values.smoke ?? false;
const pkg = values.candidate && resolve(values.candidate);
const candidate = pkg ? identity(pkg) : undefined;
const dir = mkdtempSync(join(tmpdir(), "frame-trace-"));
try {
  await prepare(dir, pkg);
  const builds = await browserAssets(dir, candidate);
  const assets = Object.fromEntries(traced.map((id) => [id, builds[id].report]));
  let version;
  for (const { arms, block, mode } of traceOrder(smoke)) {
    const groups = panePlan(block, smoke);
    const fixtures = fixturesFor(groups);
    const browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: mode === "default" ? [] : ["--disable-features=DeferRendererTasksAfterInput"],
    });
    try {
      if (!version) {
        version = browser.version();
        const controls = manifest(candidate);
        writeFileSync(out, JSON.stringify({ assets, controls, version, smoke }) + "\n", { flag: "wx" });
      }
      assert.equal(browser.version(), version);
      for (const arm of arms) {
        const start = new Date().toISOString();
        console.log(start, block, mode, arm);
        const row = {
          start,
          block,
          mode,
          ...(await pathTrial(browser, builds, arm, groups, fixtures, traceProbe(arm))),
        };
        frameMetrics(row, smoke);
        appendFileSync(out, JSON.stringify(row) + "\n");
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
