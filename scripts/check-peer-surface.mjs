// Independent verification of final command output in Chrome.
// bun scripts/check-peer-surface.mjs <new.jsonl> [--smoke]
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { prepare, browserAssets } from "./peers/assets.mjs";
import { assetsOf } from "./peers/manifest.mjs";
import { schedule, seeds } from "./peers/profiles.mjs";
import { inspectAfter, modes, surfaceTrial } from "./peers/surface.mjs";

const [out, flag] = process.argv.slice(2);
assert(out && (!flag || flag === "--smoke"), "Supply a new .jsonl file and optionally --smoke");
const smoke = flag === "--smoke";
const seed = seeds[0];
const tmp = mkdtempSync(join(tmpdir(), "surface-check-"));
try {
  await prepare(tmp);
  const builds = await browserAssets(tmp);
  let version;
  for (const [block, order] of schedule(seed).entries()) {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    try {
      if (!block) {
        version = browser.version();
        const header = { seed, smoke, inspectAfter, version, assets: assetsOf(builds) };
        writeFileSync(out, JSON.stringify(header) + "\n", { flag: "wx" });
      }
      assert.equal(version, browser.version());
      for (const arm of order)
        for (const mode of modes(block)) {
          const start = new Date().toISOString();
          console.log(start, block, arm, mode);
          const trial = await surfaceTrial(browser, builds, arm, block, mode, smoke);
          appendFileSync(out, JSON.stringify({ start, ...trial }) + "\n");
        }
    } finally {
      await browser.close();
    }
    if (smoke) break;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
