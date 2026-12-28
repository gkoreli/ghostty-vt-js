// bun scripts/check-pane-observer.mjs [path/to/manifest.json]
// A causal check for the second wterm grid submission. Never included in the timed runs.
// Forward every native call. Then trigger the same class operation alone, with no terminal output.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { browserAssets, prepare } from "./peers/assets.mjs";
import { update } from "./peers/fixtures.mjs";
import { viewport } from "./peers/manifest.mjs";
import { serve } from "./peers/server.mjs";

function watch() {
  const blank = () => ({ removes: 0, rendering: 0, watching: 0 });
  let counts = blank(),
    inObserver = false;
  const remove = window.DOMTokenList.prototype.remove;
  window.DOMTokenList.prototype.remove = function (...tokens) {
    if (tokens.length === 1 && tokens[0] === "has-image-flow" && !this.contains(tokens[0]) && this.contains("small"))
      counts.removes++;
    return remove.apply(this, tokens);
  };
  window.MutationObserver = class extends window.MutationObserver {
    constructor(handler) {
      super(function (records, observer) {
        inObserver = records.some((r) => r.attributeName === "class" && r.target.matches("#panes .small"));
        try {
          return handler.call(this, records, observer);
        } finally {
          inObserver = false;
        }
      });
    }
  };
  const gl = window.WebGL2RenderingContext.prototype;
  const draw = gl.drawArraysInstanced;
  gl.drawArraysInstanced = function (...args) {
    const value = draw.apply(this, args);
    if (args[3] === 50 * 10) counts[inObserver ? "watching" : "rendering"]++;
    return value;
  };
  window.takeCounts = () => {
    const previous = counts;
    counts = blank();
    return previous;
  };
}

async function exercise(inputs) {
  const { inspect, neighbors, settle } = window.study;
  inspect.term.write("\x1b[?25lReady");
  await neighbors();
  const write = async (text) => {
    const bytes = new TextEncoder().encode(text);
    for (const { term } of inspect.others) term.write(bytes);
    await settle();
  };
  const lines = () =>
    inspect.others.flatMap(({ term }) => Array.from({ length: 10 }, (_, y) => inspect.row(y, term).join("")));
  await write(inputs[0]);
  window.takeCounts();
  await write(inputs[1]);
  const output = window.takeCounts(),
    before = lines();
  await settle();
  const idle = window.takeCounts();
  const hosts = Array.from(document.querySelectorAll("#panes .small"));
  const names = () => hosts.map((el) => el.className);
  const original = names();
  for (const element of hosts) element.classList.remove("has-image-flow");
  await settle();
  const alone = window.takeCounts();
  return {
    output,
    idle,
    alone,
    original,
    current: names(),
    before,
    after: lines(),
    state: await window.study.finish(),
  };
}

const dir = mkdtempSync(join(tmpdir(), "pane-observer-"));
try {
  const manifest = await Bun.file(process.argv[2] ?? "docs/benchmarks/webgl2-panes/data/manifest.json").json();
  await prepare(dir, undefined, manifest.controls.packages);
  const build = (await browserAssets(dir)).wgpu;
  assert.deepEqual(build.report, manifest.assets.wgpu);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const server = serve("wgpu", build);
  try {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(watch);
    await page.goto(server.url + "&proof");
    await page.waitForFunction(() => Boolean(window.study));
    const { output, idle, alone, original, current, before, after, state } = await page.evaluate(exercise, [
      update(0, 10),
      update(1, 10),
    ]);
    assert.deepEqual([errors, state.errors, state.keys], [[], [], []]);
    assert.deepEqual(
      state.panes.map((p) => p.backend),
      Array(6).fill("webgl2"),
    );
    assert.deepEqual(current, original);
    assert.equal(original.length, 6);
    assert.deepEqual(after, before);
    assert.equal(before.length, 60);
    assert(before.every((s) => s.startsWith("0001 task ")));
    console.log(JSON.stringify({ browser: browser.version(), output, idle, alone }));
    assert.deepEqual(output, { removes: 6, rendering: 6, watching: 6 });
    assert.deepEqual(idle, { removes: 0, rendering: 0, watching: 0 });
    assert.deepEqual(alone, { removes: 6, rendering: 0, watching: 6 });
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
