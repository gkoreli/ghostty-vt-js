import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

// The development study is an independent publication. The stable-package charts
// should still fetch just one script and their own JSON on the default route.
export async function checkPanePage(browser, base) {
  const root = base + "webgl2-panes/";
  const files = ["index.html", "style.css", "paired.svg", "offscreen.svg"];
  const asset = (name) => join("dist/pages/webgl2-panes", name);
  for (const name of files) {
    assert(
      readFileSync(asset(name)).equals(readFileSync(join("docs/benchmarks/webgl2-panes", name))),
      "Page asset differs: " + name,
    );
  }
  const received = new Set(),
    unexpected = [];
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    await page.route("**/*", (route) => {
      const url = route.request().url();
      const name = url.slice(root.length) || "index.html";
      if (route.request().method() !== "GET" || !url.startsWith(root) || !files.includes(name)) {
        unexpected.push(url);
        return route.abort();
      }
      received.add(name);
      return route.fulfill({ path: asset(name) });
    });
    await page.goto(root);
    assert.equal(await page.locator("script").count(), 0);
    assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), "Six streaming neighbors");
    const headings = await page.locator("h2").evaluateAll((nodes) => nodes.map((n) => n.id));
    assert.deepEqual(headings, ["typing", "reply", "work", "neighbors", "surfaces", "rates", "placement"]);
    const groups = ["stat", "engine", "schedule", "loop", "frequency", "placement"];
    const legend = ["VT.js default", "VT.js offscreen", "xterm.js", "wterm", "ghostty-web"];
    for (const name of [
      "Chrome",
      "Firefox",
      "WebKit",
      "Median",
      "95th percentile",
      "Six together",
      "Staggered",
      "Broadcast",
      "Six staggered",
      "Six simultaneous",
      "Six plus animation",
      "30 per second",
      "60 per second",
      "120 per second",
      "Same process",
      "Separate process",
    ])
      assert.equal(await page.getByRole("radio", { name, exact: true }).count(), 1);
    let checked = 0;
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 920 });
      for (const step of [0, 1, 2, 3, 0]) {
        for (const group of groups) {
          const i = group === "engine" || group === "frequency" ? step % 3 : group === "loop" ? step : step % 2;
          const field = page.locator("fieldset").filter({ has: page.locator("#" + group + "-0") });
          await field.locator('label[for="' + group + "-" + i + '"]').click();
          assert(await field.locator("#" + group + "-" + i).isChecked());
          assert.equal(await field.locator(".duo:visible").count(), 1);
          assert.equal(await field.locator(".duo:visible").getAttribute("data-choice"), String(i));
        }
        assert.equal(await page.locator(".trace:visible").count(), step % 3 === 0 ? 1 : 0);
        const charts = await page.locator("article:visible").evaluateAll((nodes) =>
          nodes.map((chart) => ({
            group: chart.closest("fieldset")?.querySelector("input").name,
            labels: Array.from(chart.querySelectorAll(".name"), (n) => n.textContent),
            cpu: Array.from(chart.querySelectorAll("li small"), (n) => n.textContent).filter((t) =>
              t.includes("CPU/run"),
            ),
            values: Array.from(chart.querySelectorAll("li b"), (n) => n.textContent),
            widths: Array.from(chart.querySelectorAll(".track i"), (n) => Number.parseFloat(n.style.width)),
            fits: [chart, ...chart.querySelectorAll("li")].every((e) => e.scrollWidth <= e.clientWidth + 1),
          })),
        );
        assert.equal(charts.length, 14);
        for (const group of groups) assert.equal(charts.filter((c) => c.group === group).length, 2);
        assert.equal(charts.flatMap((c) => c.cpu).length, 6);
        for (const { labels, values, widths, fits, group } of charts) {
          const expected = [...legend];
          if (group === "frequency" || group === "loop") expected.splice(2, 0, "VT.js · neighbors only");
          if (group === "loop") expected.splice(2, 0, "VT.js · active only");
          assert.deepEqual(labels, expected);
          assert.equal(values.length, expected.length);
          assert(values.every((value) => value && !/NaN|undefined|Infinity/.test(value)));
          assert(fits);
          assert(widths.every((w) => Number.isFinite(w) && w >= 0 && w <= 100));
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        checked += charts.length;
      }
    }
    await page.setViewportSize({ width: 320, height: 920 });
    await page.locator("#stat-0").press("ArrowRight");
    assert(await page.locator("#stat-1").isChecked());
    await page.locator("summary").click();
    const plots = page.locator("details img");
    assert.equal(await plots.count(), 2);
    for (const image of await plots.all()) await image.scrollIntoViewIfNeeded();
    // With page scripts disabled Firefox may never run a page-side animation
    // callback. Poll from the controller while the browser decodes each SVG.
    const until = performance.now() + 5000;
    while (
      !(await plots.evaluateAll((images) => images.length === 2 && images.every((img) => img.naturalWidth === 1072)))
    ) {
      assert(performance.now() < until, "Both study plots must load without JavaScript");
      await wait(50);
    }
    assert.equal(await page.locator("tbody tr").count(), 4);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(unexpected, []);
    assert.deepEqual([...received].sort(), files.toSorted());
    console.log("Verified", checked, "script-free study charts, keyboard controls and both paired images");
  } finally {
    await page.close();
  }
}
