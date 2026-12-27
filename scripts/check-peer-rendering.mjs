// Untimed, cross-browser replay. Preserve observed differences for review.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { prepare, browserAssets } from "./peers/assets.mjs";
import { assetsOf } from "./peers/manifest.mjs";
import { audit, expectedRows } from "./peers/proof.mjs";
import { visible } from "./peers/profiles.mjs";
import { code } from "./peers/fixtures.mjs";

const [out, ...selected] = process.argv.slice(2);
assert(out, "Usage: bun scripts/check-peer-rendering.mjs <new-json-file> [chromium firefox webkit]");
const temp = mkdtempSync(join(tmpdir(), "terminal-frames-"));
try {
  await prepare(temp);
  const builds = await browserAssets(temp);
  const expected = expectedRows();
  const browsers = {};
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    if (selected.length && !selected.includes(name)) continue;
    const browser = await engine.launch({
      executablePath: process.env["PLAYWRIGHT_" + name.toUpperCase() + "_EXECUTABLE"],
    });
    try {
      const results = [];
      for (const id of visible) {
        const r = await audit(browser, id, builds[id]);
        const mismatch = Object.keys(expected).filter((k) => expected[k] !== r.checks[k].sha256);
        const b = Buffer.from(r.markers[1] ?? "", "hex");
        let bits = 0;
        for (let i = 0; i < b.length; i += 3) bits = (bits << 1) | Number(b[i + 1] > b[i]);
        console.log(
          name,
          id,
          r.loaded.length,
          mismatch.length ? mismatch : "text verified",
          r.checks.styled.bold,
          r.checks.styled.colors,
          bits === code(1) ? "held" : "changed or missing",
        );
        results.push(r);
      }
      browsers[name] = { version: browser.version(), results };
    } finally {
      await browser.close();
    }
  }
  assert(Object.keys(browsers).length);
  writeFileSync(out, JSON.stringify({ assets: assetsOf(builds), browsers }, null, 2) + "\n", { flag: "wx" });
} finally {
  rmSync(temp, { recursive: true, force: true });
}
