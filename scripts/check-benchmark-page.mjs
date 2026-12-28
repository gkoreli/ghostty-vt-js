// bun scripts/build-pages.ts && bun scripts/check-benchmark-page.mjs [chromium|firefox|webkit]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { checkPanePage } from "./check-pane-page.mjs";
import { releaseCharts } from "./peers/release-charts.mjs";
import { verifiedReport } from "./peers/summarize.mjs";

const root = "https://pages.test/ghostty-vt-js/";
const pageFile = (name) => join("dist/pages", name);
const previous = JSON.parse(readFileSync(pageFile("benchmarks-2026-12-27.json")));
assert.deepEqual(previous, verifiedReport().publicData);
let data = JSON.parse(readFileSync(pageFile("benchmarks.json")));
assert.deepEqual(data, releaseCharts().data);
let entry = "benchmarks.html";
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const ids = { default: ["vt", "xterm", "coder", "wterm"], webgl: ["vt", "addon", "wgpu"], canvas: ["canvas", "coder"] };
const setups = {
  ...ids,
  offscreen: ["offscreen", "vt", "addon", "wgpu", "coder"],
  matched: ["vt", "offscreen", "wterm", "wgpu"],
};
const bursts = ["plain", "styled", "unicode", "redraw"];
const scenarios = {
  typing: ["quiet", "busy", "neighbors"],
  echo: ["echo"],
  bursts,
  open: ["open"],
  stream: ["stream30", "stream120"],
};
const engines = { chromium, firefox, webkit };
const engine = process.argv[2] ?? "chromium";
assert(Object.hasOwn(engines, engine), "Expected chromium, firefox or webkit");
const browser = await engines[engine].launch({
  executablePath: process.env["PLAYWRIGHT_" + engine.toUpperCase() + "_EXECUTABLE"],
});
try {
  const page = await browser.newPage();
  const errors = [],
    assets = new Set();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    assert(url.startsWith(root), url);
    const name = url.slice(root.length).split("?")[0];
    assert.match(
      name,
      /^(?:benchmarks\.(?:html|json)|benchmarks-2026-12-27\.json|chunk-[a-z0-9]+\.(?:js|css)|favicon\.svg)$/,
    );
    assets.add(name);
    return route.fulfill({ path: pageFile(name) });
  });
  let checked = 0;
  const compare = async (rows, keys, group, stat, unit, factor = 1, coverage = false) => {
    const expected = [],
      names = [],
      details = [];
    for (const key of keys)
      for (const id of setups[group]) {
        const v = rows[key][id],
          seen = v.observed ?? v.n;
        const numeric =
          stat === "deadline" ? (100 * v.scheduledWithin) / v.n : stat === "coverage" ? (100 * seen) / v.n : v[stat];
        expected.push(
          numeric === null
            ? v.missedBlocks
              ? "Load missed"
              : ["half", "ninetyFive"].includes(stat)
                ? "Unreached"
                : "No capture"
            : format.format(numeric * factor) + (unit === "%" ? "" : " ") + unit,
        );
        names.push(data.profiles[id].name);
        if (coverage)
          details.push(
            (stat === "deadline" ? v.scheduledWithin : seen) +
              " / " +
              v.n +
              (stat === "deadline" ? " in time" : " captured"),
          );
      }
    const cells = await page.locator("#chart").evaluate((chart) => ({
      values: [...chart.querySelectorAll(".value")].map((e) => e.textContent),
      names: [...chart.querySelectorAll(".name")].map((e) => e.textContent),
      details: [...chart.querySelectorAll(".detail")].map((e) => e.textContent),
      missing: chart.querySelectorAll(".result.missing").length,
      valid: [...chart.querySelectorAll(".bar i")].every(
        (s) => s.style.width.endsWith("%") && Number.parseFloat(s.style.width) <= 100.001,
      ),
      width: document.documentElement.scrollWidth,
      screen: window.innerWidth,
    }));
    assert.deepEqual(cells.values, expected, page.url());
    assert.equal(cells.missing, expected.filter((v) => ["Unreached", "No capture", "Load missed"].includes(v)).length);
    if (expected.includes("Load missed"))
      assert((await page.locator("#caveat").innerText()).includes("missed the full load"));
    assert.deepEqual(cells.names, names);
    if (coverage) assert.deepEqual(cells.details, details);
    assert(cells.valid);
    assert.equal(cells.width, cells.screen);
    checked++;
  };
  const goto = async (hash) => {
    await page.goto(root + entry + "#" + hash);
    await page.locator("#benchmark-panels").waitFor();
    const panel = hash.split("/")[0];
    await page.locator('#experiments a[aria-current][href="#' + panel + '"]').waitFor();
  };
  const select = async (id, value) => {
    const control = page.locator("#" + id);
    if ((await control.inputValue()) === value) return;
    await control.selectOption(value);
    assert.equal(await control.inputValue(), value);
  };
  // Check the current release first. Never fetch a prior release to fill a
  // missing renderer, input type or browser in these results.
  await goto("session");
  assert(assets.has("benchmarks.json"));
  assert(!assets.has("benchmarks-2026-12-27.json"));
  assert((await page.locator(".methods").getAttribute("href")).endsWith("/docs/benchmarks/1.19.0.md"));
  assert((await page.locator("#legend").innerText()).includes("1.19.0"));
  assert.equal(await page.locator("#scenario option[value=echo]").count(), 0);
  assert.equal(await page.locator("#renderers").inputValue(), "default");
  await compare(data.browser.capture, scenarios.typing, "default", "median", "ms", 1, true);
  await select("renderers", "offscreen");
  assert((await page.locator("#context").innerText()).includes("20 pages per setup"));
  const releasePairs = page.locator("#pairing");
  await releasePairs.locator("summary").click();
  for (const peer of ["vt", "addon", "wgpu", "coder", "offscreenRepeat"]) {
    await select("against", peer);
    const values = scenarios.typing.map((key) => data.offscreenPairs.capture[key][peer]);
    assert.deepEqual(
      await releasePairs.locator(".delta").allTextContents(),
      values.map((p) => format.format(p.median) + " ms"),
    );
    assert.equal(await page.locator("#repeat-note").isVisible(), peer === "offscreenRepeat");
  }
  for (const width of [1440, 1000, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await compare(data.browser.capture, scenarios.typing, "offscreen", "median", "ms", 1, true);
    if (process.env.PAGE_SCREENSHOTS && (width === 1440 || width === 390)) {
      await page.screenshot({ path: join(process.env.PAGE_SCREENSHOTS, "release-" + width + ".png"), fullPage: true });
    }
  }
  await select("endpoint", "program");
  await compare(data.browser.program, scenarios.typing, "offscreen", "median", "ms");
  await select("stat", "p95");
  await page.waitForURL(root + "benchmarks.html#session/typing/program/chromium/offscreen/p95");
  await page.reload();
  await page.locator("#benchmark-panels").waitFor();
  await compare(data.browser.program, scenarios.typing, "offscreen", "p95", "ms");
  for (const platform of ["firefox", "webkit"]) {
    await select("session-browser", platform);
    assert.equal(await page.locator("#renderers option").count(), 1);
    assert.equal(await page.locator("#renderers").inputValue(), "matched");
    assert.equal(await page.locator("#against option").count(), 3);
    assert((await page.locator("#context").innerText()).includes("8 pages per setup"));
    assert((await page.locator("#source").getAttribute("href")).endsWith("#firefox-and-webkit"));
    for (const group of ["typing", "bursts", "open"]) {
      await select("scenario", group);
      for (const metric of ["program", "scheduled", "sent", "afterSend"]) {
        await select("endpoint", metric);
        await compare(data.browser[metric + "-" + platform], scenarios[group], "matched", "p95", "ms");
      }
    }
  }
  await select("endpoint", "capture");
  assert.equal(await page.locator("#renderers").inputValue(), "default");
  await select("scenario", "bursts");
  await select("endpoint", "targets");
  await select("stat", "ninetyFive");
  await select("renderers", "offscreen");
  await compare(data.browser.capture, bursts, "offscreen", "ninetyFive", "ms", 1, true);
  for (const runtime of ["node", "bun"]) {
    await goto("headless");
    await select("runtime", runtime);
    await select("measure", "elapsedMs");
    await compare(data.headless[runtime].long.elapsedMs, bursts, "default", "median", "ms");
    await goto("agents");
    await select("runtime", runtime);
    await compare(data.headless[runtime].agent, ["sparse", "dense", "colored", "history"], "default", "median", "µs");
  }
  await goto("resources");
  await compare(
    { node: data.headless.node.memory, bun: data.headless.bun.memory },
    ["node", "bun"],
    "default",
    "median",
    "MiB",
  );
  await select("resource", "thread");
  await select("renderers", "offscreen");
  await compare(data.browser.resources, ["thread"], "offscreen", "median", "%");
  await goto("downloads");
  const totals = Object.fromEntries(ids.default.map((id) => [id, { median: data.downloads.brotli[id].total, n: 1 }]));
  await compare({ bytes: totals }, ["bytes"], "default", "median", "KiB", 1 / 1024);
  assert.equal(await page.locator("#renderers option[value=offscreen]").count(), 0);
  await page.locator("#browser-api").click();
  await page.locator("#browser").waitFor();
  assert((await page.locator("#platform").innerText()).includes("Archive"));
  assert((await page.locator("#legend").innerText()).includes("1.18.0"));
  await page.locator("#other-study").click();
  await page.locator("#scenario").waitFor();
  assert((await page.locator("#legend").innerText()).includes("1.19.0"));
  await page.goto(root + "benchmarks.html#session/echo/capture/canvas/median");
  await page.waitForURL(root + "benchmarks.html?study=2026-12-27#session/echo/capture/canvas/median");
  await page.locator("#scenario").waitFor();
  assert.equal(await page.locator("#scenario").inputValue(), "echo");
  assert((await page.locator("#platform").innerText()).includes("Archive"));
  await page.setViewportSize({ width: 1280, height: 800 });
  data = previous;
  entry = "benchmarks.html?study=2026-12-27";
  await goto("session");
  assert(assets.has("benchmarks-2026-12-27.json"));
  assert.equal(
    await page.getByRole("link", { name: "Six streaming neighbors on WebGL2" }).getAttribute("href"),
    "./webgl2-panes/",
  );
  for (const ext of [".css", ".js"]) assert.equal([...assets].filter((name) => name.endsWith(ext)).length, 1);
  assert((await page.locator("#platform").innerText()).includes(data.cpu));
  assert.equal(await page.locator("#renderers").inputValue(), "default");
  await compare(data.browser.capture, scenarios.typing, "default", "median", "ms", 1, true);
  const pairing = page.locator("#pairing");
  await pairing.locator("summary").click();
  for (const id of ["coder", "wterm", "duplicate", "xterm"]) {
    await select("against", id);
    const expected = scenarios.typing.map((key) => data.pairs.capture[key][id]);
    assert.deepEqual(
      await pairing.locator(".delta").allTextContents(),
      expected.map((m) => (m.median === null ? "—" : format.format(m.median) + " ms")),
    );
    assert.deepEqual(
      await pairing.locator(".freq").allTextContents(),
      expected.map((m) => m.lower + "/" + m.blocks + " blocks lower · " + m.kept + " pairs"),
    );
    assert.equal(await page.locator("#repeat-note").isVisible(), id === "duplicate");
  }
  await select("renderers", "webgl");
  await select("stat", "p95");
  await select("endpoint", "program");
  await select("session-browser", "webkit");
  await page.waitForURL(root + entry + "#session/typing/program/webkit/webgl/p95");
  await page.reload();
  await page.locator("#benchmark-panels").waitFor();
  await compare(data.browser["program-webkit"], scenarios.typing, "webgl", "p95", "ms");
  await select("scenario", "echo");
  await page.waitForURL(root + entry + "#session/echo/capture/webgl/p95");
  await compare(data.browser.capture, scenarios.echo, "webgl", "p95", "ms", 1, true);
  await goto("session");
  await pairing.locator("summary").click();
  const panels = ["session", "api", "headless", "agents", "resources", "downloads"];
  const repetitions = page.locator("#process-blocks");
  for (const width of [1440, 1000, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const panel of panels) {
      await page.locator('#experiments a[href="#' + panel + '"]').click();
      await page.locator('#experiments a[href="#' + panel + '"][aria-current]').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (["agents", "headless", "resources"].includes(panel)) {
        assert(await repetitions.isVisible());
        if (!(await repetitions.evaluate((node) => node.open))) await repetitions.locator("summary").click();
      } else assert(await repetitions.isHidden());
      const box = await page.locator("#chart").boundingBox();
      assert(box.width > 0 && box.height > 0);
      assert(
        await page
          .locator("#chart .value")
          .evaluateAll((values) => values.every((v) => v.scrollWidth <= v.clientWidth + 1)),
      );
      if (process.env.PAGE_SCREENSHOTS && (width === 1440 || width === 390 || panel === "session"))
        await page.screenshot({
          path: join(process.env.PAGE_SCREENSHOTS, panel + "-" + width + ".png"),
          fullPage: true,
        });
    }
  }
  await goto("session");
  for (const [group, keys] of Object.entries(scenarios)) {
    await select("scenario", group);
    const controls =
      group === "stream" || group === "echo"
        ? ["coverage", "deadline", "capture", "targets"]
        : ["capture", "program", "scheduled", "sent", "afterSend", "coverage", "deadline", "targets"];
    assert.deepEqual(
      (await page.locator("#endpoint option").evaluateAll((o) => o.map((e) => e.value))).sort(),
      [...controls].sort(),
    );
    for (const measure of controls) {
      await select("endpoint", measure);
      const share = ["coverage", "deadline"].includes(measure);
      const captured = share || measure === "capture" || measure === "targets";
      assert.equal(await page.locator("#stat").count(), Number(!share));
      assert.equal(await page.locator("#session-browser").count(), Number(!captured));
      for (const browser of captured ? ["chromium"] : ["chromium", "firefox", "webkit"]) {
        if (!captured) await select("session-browser", browser);
        const field = captured ? "capture" : measure + (browser === "chromium" ? "" : "-" + browser);
        for (const variant of Object.keys(ids)) {
          await select("renderers", variant);
          for (const stat of share ? [measure] : measure === "targets" ? ["half", "ninetyFive"] : ["median", "p95"]) {
            if (!share) await select("stat", stat);
            await compare(data.browser[field], keys, variant, stat, share ? "%" : "ms", 1, captured);
          }
        }
      }
    }
  }
  await goto("api");
  for (const engine of ["chromium", "firefox", "webkit", "alternate"]) {
    await select("browser", engine);
    for (const metric of ["reply", "returned"]) {
      await select("measure", metric);
      for (const variant of Object.keys(ids)) {
        await select("renderers", variant);
        for (const stat of ["median", "p95"]) {
          await select("stat", stat);
          await compare(
            data.browser[engine + "-" + metric],
            bursts,
            variant,
            stat,
            metric === "reply" ? "ms" : "µs",
            metric === "reply" ? 1 : 1000,
          );
        }
      }
    }
  }
  // WebKit can reject more than 100 History API calls in ten seconds.
  // Stress the actual selectors, then verify the final link after reload.
  await page.evaluate(() => {
    for (let i = 0; i < 120; i++) {
      const stat = document.querySelector("#stat");
      stat.value = i % 2 ? "p95" : "median";
      stat.dispatchEvent(new window.Event("change", { bubbles: true }));
    }
  });
  const saved = root + entry + "#api/alternate/returned/canvas/p95";
  await page.waitForURL(saved);
  await page.reload();
  await page.locator("#benchmark-panels").waitFor();
  assert.equal(saved, page.url());
  await compare(data.browser["alternate-returned"], bursts, "canvas", "p95", "µs", 1000);
  const compareBlocks = async (records) => {
    assert.deepEqual(
      await repetitions.locator(".delta").allTextContents(),
      records.map((r) => r.lower + "/" + r.blocks + " lower"),
    );
    const ratios = records.filter((r) => r.median !== undefined);
    assert.deepEqual(
      await repetitions.locator(".spread").allTextContents(),
      ratios.map((r) => "Median " + format.format(r.median) + "×"),
    );
    assert.deepEqual(
      await repetitions.locator(".freq").allTextContents(),
      ratios.map((r) => format.format(r.minimum) + "× to " + format.format(r.maximum) + "×"),
    );
  };
  for (const runtime of ["node", "bun"]) {
    await goto("headless");
    await select("runtime", runtime);
    const host = data.headless[runtime];
    for (const volume of ["short", "long"]) {
      await select("volume", volume);
      await compareBlocks(Object.values(data.repetitions[runtime][volume]));
      for (const measure of ["throughputMiBs", "elapsedMs"]) {
        await select("measure", measure);
        for (const stat of ["median", "p95"]) {
          await select("stat", stat);
          await compare(host[volume][measure], bursts, "default", stat, measure === "elapsedMs" ? "ms" : "MiB/s");
        }
      }
    }
    await goto("agents");
    await select("runtime", runtime);
    await compareBlocks(Object.values(data.repetitions[runtime].agent));
    for (const stat of ["median", "p95"]) {
      await select("stat", stat);
      await compare(host.agent, ["sparse", "dense", "colored", "history"], "default", stat, "µs");
    }
  }
  await goto("resources");
  await compareBlocks(Object.values(data.repetitions).map((runtime) => runtime.memory));
  for (const stat of ["median", "p95"]) {
    await select("stat", stat);
    await compare(
      { node: data.headless.node.memory, bun: data.headless.bun.memory },
      ["node", "bun"],
      "default",
      stat,
      "MiB",
    );
  }
  for (const resource of ["tasks", "gap", "heap", "backing"]) {
    await select("resource", resource);
    assert(await repetitions.isHidden());
    for (const group of Object.keys(ids)) {
      await select("renderers", group);
      for (const stat of ["median", "p95"]) {
        await select("stat", stat);
        await compare(
          data.browser.resources,
          [resource],
          group,
          stat,
          resource === "tasks" ? "%" : resource === "gap" ? "ms" : "MiB",
        );
      }
    }
  }
  await goto("downloads");
  for (const encoding of ["raw", "gzip", "brotli"]) {
    await select("encoding", encoding);
    for (const group of Object.keys(ids)) {
      await select("renderers", group);
      const totals = Object.fromEntries(
        ids[group].map((id) => [id, { median: data.downloads[encoding][id].total, n: 1 }]),
      );
      await compare({ bytes: totals }, ["bytes"], group, "median", "KiB", 1 / 1024);
    }
  }
  for (const [hash, group] of [
    ["webgl", "webgl"],
    ["paired-canvas", "canvas"],
    ["cursor-replies", "canvas"],
    ["headless-costs", "default"],
  ]) {
    await page.goto(root + entry + "#" + hash);
    await page.reload();
    await page.locator("#benchmark-panels").waitFor();
    assert(await page.locator("#historical").isVisible());
    assert((await page.locator("#previous").getAttribute("href")).includes("1.18.0.md#"));
    if (hash === "headless-costs") await page.locator("#runtime").waitFor();
    else assert.equal(await page.locator("#renderers").inputValue(), group);
  }
  await page.route("**/benchmarks-2026-12-27.json", (route) => route.fulfill({ status: 404 }));
  await page.reload();
  await page.getByRole("status").filter({ hasText: "could not load" }).waitFor();
  assert(await page.locator("#benchmark-panels").isHidden());
  assert((await page.locator(".methods").getAttribute("href")).endsWith("/docs/benchmarks/terminals.md"));
  assert.deepEqual(errors, []);
  await checkPanePage(browser, root);
  console.log(
    "Verified",
    checked,
    "chart states, five viewport widths, package order, captured markers, rapid changes, deep links, requests and unavailable data in",
    engine,
  );
} finally {
  await browser.close();
}
