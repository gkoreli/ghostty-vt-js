// Untimed browser control. Compare user input and chunking independently.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { prepare, browserAssets } from "./peers/assets.mjs";
import { assetsOf } from "./peers/manifest.mjs";
import { dispatchProbe } from "./peers/dispatch.mjs";
import { visible } from "./peers/profiles.mjs";

const [out] = process.argv.slice(2);
assert(out, "Usage: bun scripts/check-peer-dispatch.mjs <new-json-file>");
const temp = mkdtempSync(join(tmpdir(), "dispatch-check-"));
try {
  await prepare(temp);
  const builds = await browserAssets(temp);
  const browsers = {};
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    const browser = await engine.launch({
      executablePath: process.env["PLAYWRIGHT_" + name.toUpperCase() + "_EXECUTABLE"],
    });
    try {
      const results = [];
      for (const id of visible) {
        const r = await dispatchProbe(browser, id, builds[id]);
        console.log(name, id, r.observations.filter((o) => o.inline).length, "of", r.observations.length, "inline");
        results.push(r);
      }
      browsers[name] = { version: browser.version(), results };
    } finally {
      await browser.close();
    }
  }
  writeFileSync(out, JSON.stringify({ assets: assetsOf(builds), browsers }, null, 2) + "\n", { flag: "wx" });
} finally {
  rmSync(temp, { recursive: true, force: true });
}
