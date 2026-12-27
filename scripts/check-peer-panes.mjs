// bun scripts/check-peer-panes.mjs <new.jsonl> [--contexts] [--smoke]
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { prepare, browserAssets } from "./peers/assets.mjs";
import { schedule, seeds } from "./peers/profiles.mjs";
import { contextModes, paneModes, panePlan, observePanes } from "./peers/panes.mjs";
import { fixturesFor } from "./peers/pty.mjs";
import { pathTrial } from "./peers/trial.mjs";

const [out, ...flags] = process.argv.slice(2);
assert(
  out && flags.every((f) => ["--smoke", "--contexts"].includes(f)),
  "Supply a new .jsonl file and optionally --contexts and --smoke",
);
const smoke = flags.includes("--smoke");
const contexts = flags.includes("--contexts");
const tmp = mkdtempSync(join(tmpdir(), "terminal-panes-"));
try {
  await prepare(tmp);
  const builds = await browserAssets(tmp);
  let version;
  let block = 0;
  for (const seed of seeds) {
    for (const order of schedule(seed, contexts ? contextModes : paneModes)) {
      const groups = panePlan(block, smoke),
        fixtures = fixturesFor(groups);
      const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
      try {
        if (!block) {
          version = browser.version();
          writeFileSync(
            out,
            JSON.stringify({ asset: builds.vt.report, version, seeds, smoke, ...(contexts ? { contexts } : {}) }) +
              "\n",
            { flag: "wx" },
          );
        }
        assert.equal(version, browser.version());
        for (const mode of order) {
          const start = new Date().toISOString();
          console.log(start, block, mode);
          const row = await pathTrial(browser, builds, "vt", groups, fixtures, observePanes(mode));
          appendFileSync(out, JSON.stringify({ start, block, ...row }) + "\n");
        }
      } finally {
        await browser.close();
      }
      block++;
      if (smoke) break;
    }
    if (smoke) break;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
