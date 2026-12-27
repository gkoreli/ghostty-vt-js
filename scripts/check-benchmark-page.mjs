// bun scripts/build-pages.ts && bun scripts/check-benchmark-page.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { verifyWebglArchive } from "./check-webgl.mjs";

const root = "https://pages.test/ghostty-vt-js/";
const pageFile = (name) => join("dist/pages", name);
const data = JSON.parse(readFileSync(pageFile("benchmarks.json")));
// Verify the published order as well as the DOM. The raw measurements list
// the older build first, while the charts lead with the current release.
const runs = verifyWebglArchive();
assert.deepEqual(
  data.webgl.packages.map((p) => p.label),
  ["VT.js 1.18.0", "VT.js 1.17.0", "xterm.js 6.0.0"],
);
for (const [i, { cases, sessions }] of runs.entries()) {
  const view = data.webgl.runs[i];
  for (const [metric, rows] of Object.entries(cases.original)) {
    const expected = rows.map(({ measurements: [prior, current, xterm] }) => [current, prior, xterm]);
    assert.deepEqual(
      view.metrics[metric].map((w) => w.measurements),
      expected,
    );
  }
  for (const key of ["quiet", "busy", "thread"]) assert.deepEqual(view[key], sessions[key]);
}
const xtermGpu = data.downloads.builds.find((b) => b.label.includes("WebGL addon"));
for (const encoding of ["raw", "gzip", "brotli"]) {
  const { terminal, base } = runs[0].bundle;
  assert.equal(
    xtermGpu.assets.reduce((n, a) => n + a.bytes[encoding], 0),
    terminal[encoding] + base.css[encoding],
  );
}
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  const page = await browser.newPage();
  const errors = [];
  const assets = new Set();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    assert(url.startsWith(root), url);
    const name = url.slice(root.length);
    assert.match(name, /^(?:benchmarks\.(?:html|json)|chunk-[a-z0-9]+\.(?:js|css)|favicon\.svg)$/);
    assets.add(name);
    return route.fulfill({ path: pageFile(name) });
  });
  const select = (id, value) => page.locator("#" + id).selectOption(value);
  const values = async (chart, expected, unit) => {
    const shown = await page.locator("#" + chart + "-chart .value").allTextContents();
    assert.deepEqual(
      shown,
      expected.map((value) => format.format(value) + " " + unit),
    );
  };
  await page.goto(root + "benchmarks.html#paired-canvas");
  await page.locator("#benchmark-panels").waitFor();
  const top = await page.locator("#paired-canvas").evaluate((el) => el.getBoundingClientRect().top);
  assert(top >= 0 && top < 32);
  assert(assets.has("benchmarks.json"));
  // The charts only read the recorded results. A terminal engine chunk would be an extra download.
  for (const extension of [".css", ".js"])
    assert.equal([...assets].filter((name) => name.endsWith(extension)).length, 1);
  assert((await page.locator("#release").textContent()).includes(data.release));
  assert.equal(data.webgl.runs.length, 2);
  assert.equal(await page.locator("#webgl-run").inputValue(), "1");
  assert.equal(await page.locator("#webgl-measure").inputValue(), "submitted");
  assert.equal(await page.locator("#webgl-addon").textContent(), "@xterm/addon-webgl " + data.webgl.addon);
  assert.deepEqual(
    await page.locator("#webgl-legend li").allTextContents(),
    data.webgl.packages.map((pkg) => pkg.label),
  );
  const sessions = page.locator("#webgl-sessions");
  await sessions.locator("summary").click();
  assert.deepEqual(
    await page.locator("#memory td").allTextContents(),
    data.reads.memory.flatMap(({ resident, external }) => [resident, external].map((b) => format.format(b / 1e6))),
  );
  const stageFormat = new Intl.NumberFormat("en", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const direct = page.locator("#headless-costs");
  await direct.locator("summary").click();
  assert.deepEqual(
    await direct.locator("caption").allTextContents(),
    data.reads.direct.map((row) => row.runtime),
  );
  assert.deepEqual(
    await direct.locator("td").allTextContents(),
    data.reads.direct.flatMap((row) =>
      row.costs.flatMap(({ prior, current, unit }) => [prior, current].map((v) => format.format(v) + " " + unit)),
    ),
  );
  const trace = page.locator("#reply-trace");
  await trace.locator("summary").click();
  assert.deepEqual(
    await trace.locator("caption").allTextContents(),
    data.stages.map((row) => row.label),
  );
  assert.deepEqual(
    await trace.locator("td").allTextContents(),
    data.stages.flatMap((row) =>
      ["returned", "wait", "firstNative", "native", "outsideNative"].flatMap((k) =>
        row.measurements.map((m) => (m[k] === null ? "—" : stageFormat.format(m[k]))),
      ),
    ),
  );

  for (const width of [1440, 1000, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.equal(await page.locator("select").count(), 13);
    assert(
      await page.locator(".bar").evaluateAll((bars) => bars.length > 0 && bars.every((bar) => bar.offsetWidth > 0)),
    );
    if (process.env.PAGE_SCREENSHOTS) {
      await page.locator("#webgl").screenshot({
        path: join(process.env.PAGE_SCREENSHOTS, "webgl-" + width + ".png"),
      });
      await direct.screenshot({ path: join(process.env.PAGE_SCREENSHOTS, "headless-" + width + ".png") });
      await page.locator("#cursor-replies").screenshot({
        path: join(process.env.PAGE_SCREENSHOTS, "cursor-" + width + ".png"),
      });
      await page.locator("#paired-canvas").screenshot({
        path: join(process.env.PAGE_SCREENSHOTS, "paired-" + width + ".png"),
      });
      await page.screenshot({
        path: join(process.env.PAGE_SCREENSHOTS, "benchmarks-" + width + ".png"),
        fullPage: true,
      });
    }
  }
  for (const [i, run] of data.webgl.runs.entries()) {
    await select("webgl-run", String(i));
    for (const metric of ["submitted", "reply", "returned", "draw", "gpuMs", "pixel"]) {
      await select("webgl-measure", metric);
      const micros = ["returned", "draw", "gpuMs"].includes(metric);
      for (const stat of ["median", "p95"]) {
        await select("webgl-statistic", stat);
        await values(
          "webgl",
          run.metrics[metric].flatMap((w) => w.measurements.map((m) => m[stat] * (micros ? 1000 : 1))),
          micros ? "µs" : "ms",
        );
        assert.deepEqual(
          await sessions.locator("td").allTextContents(),
          [...run.quiet, ...run.busy].map((m) => format.format(m[stat]) + " ms"),
        );
        const thread = await page.locator("#webgl-thread").textContent();
        for (const n of run.thread) assert(thread.includes(format.format(n) + "%"));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      }
    }
  }
  for (const run of data.writes.runtimes) {
    await select("write-runtime", run.runtime.split(" ")[0]);
    for (const stat of ["median", "p95"]) {
      await select("write-statistic", stat);
      await values(
        "write",
        run.workloads.flatMap((w) => w.measurements.map((m) => m[stat])),
        "ms",
      );
    }
  }
  for (const work of data.reads.workloads) {
    await select("read-workload", work.label);
    await values("read", work.measurements, "µs");
  }
  for (const encoding of ["gzip", "brotli", "raw"]) {
    await select("download-encoding", encoding);
    await values(
      "download",
      data.downloads.builds.map((row) => row.assets.reduce((sum, part) => sum + part.bytes[encoding], 0) / 1024),
      "KiB",
    );
  }
  for (const kind of ["default", "queued"]) {
    await select("paired-writes", kind);
    for (const metric of ["draw", "returned", "reply", "submit", "pixel"]) {
      await select("paired-measure", metric);
      for (const stat of ["median", "p95"]) {
        await select("paired-statistic", stat);
        await values(
          "paired",
          data.paired.cases[kind].flatMap((w) => w.measurements.map((m) => m[metric][stat])),
          "ms",
        );
      }
    }
  }
  for (const [index, run] of data.canvas.entries()) {
    await select("canvas-build", { index });
    assert.equal(
      await trace.isVisible(),
      run.sameEngine && !run.speedBuild && !run.repeat && run.delivery === "default",
    );
    for (const measure of ["reply", "pixel"]) {
      await select("canvas-measure", measure);
      const explanation = await page.locator("#canvas-profile").textContent();
      assert.equal(explanation.includes("This repeat"), run.repeat);
      assert(explanation.includes(run.speedBuild ? "optional speed" : run.sameEngine ? "same signed" : "older engine"));
      assert(
        explanation.includes(
          run.delivery === "callback"
            ? "33 chunks"
            : run.delivery === "parsed"
              ? "onWriteParsed"
              : "No completion callbacks",
        ),
      );
      assert(explanation.includes(measure === "reply" ? "cursor query" : "changed pixel"));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      for (const stat of ["median", "p95"]) {
        await select("canvas-statistic", stat);
        await values(
          "canvas",
          run.workloads.flatMap((w) => w.measurements.map((m) => m[measure][stat])),
          "ms",
        );
      }
    }
  }
  await page.goto(root + "benchmarks.html#webgl");
  await page.reload();
  await page.locator("#webgl-chart .value").first().waitFor();
  const webglTop = await page.locator("#webgl").evaluate((el) => el.getBoundingClientRect().top);
  assert(webglTop >= 0 && webglTop < 32);
  await page.goto(root + "benchmarks.html#cursor-replies");
  await page.locator("#benchmark-panels").waitFor();
  const cursorTop = await page.locator("#cursor-replies").evaluate((el) => el.getBoundingClientRect().top);
  assert(cursorTop >= 0 && cursorTop < 32);
  await page.goto(root + "benchmarks.html#headless-costs");
  await page.reload();
  await direct.locator("table").first().waitFor();
  assert(await direct.evaluate((el) => el.open && Math.abs(el.getBoundingClientRect().top) < 32));
  await page.route("**/benchmarks.json", (route) => route.fulfill({ status: 404 }));
  await page.reload();
  await page.getByRole("status").filter({ hasText: "could not load" }).waitFor();
  assert(await page.locator("#benchmark-panels").isHidden());
  assert((await page.locator(".methods").getAttribute("href")).endsWith("/docs/benchmarks/" + data.release + ".md"));
  assert.deepEqual(errors, []);
  console.log("Verified benchmark charts, file requests, viewport widths, all selectors and unavailable data");
} finally {
  await browser.close();
}
