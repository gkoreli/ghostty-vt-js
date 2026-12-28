// Diagnostic for a missed load window. Observe only calls that copy the
// shared WebGL surface to a visible 2D canvas. Always forward the native call.
import assert from "node:assert/strict";
import { verifyPagePairs } from "./frame-trace.mjs";
import { browsers } from "./manifest.mjs";
import { replyMetrics, replyProbe } from "./pane-replies.mjs";

const conditions = ["ordinary", "measured"];
export function copyOrder(smoke, _includeOffscreen, engine) {
  assert(browsers.includes(engine));
  return Array.from({ length: smoke ? 1 : 4 }, (_, block) =>
    (block % 2 ? conditions.toReversed() : conditions).map((condition) => ({
      block,
      mode: engine + "/" + condition,
      arms: ["wgpu"],
    })),
  ).flat();
}

function watchTiles() {
  const devices = new Set();
  const calls = [];
  const gl = window.WebGL2RenderingContext.prototype;
  for (const name of ["drawArraysInstanced", "drawElementsInstanced"]) {
    const draw = gl[name];
    gl[name] = function (...args) {
      devices.add(this.canvas);
      return draw.apply(this, args);
    };
  }
  const canvas = window.CanvasRenderingContext2D.prototype;
  const copy = canvas.drawImage;
  canvas.drawImage = function (source, ...args) {
    if (!devices.has(source)) return copy.call(this, source, ...args);
    const start = performance.now();
    const result = copy.call(this, source, ...args);
    const end = performance.now();
    calls.push([start, end, this.canvas, source.width, source.height]);
    return result;
  };
  window.tileLog = () => {
    const hosts = [document.querySelector("#terminal"), ...document.querySelectorAll("#panes .small")];
    const ms = (t) => Math.round(t * 1000) / 1000;
    return {
      devices: devices.size,
      calls: calls.map(([start, end, target, w, h]) => [
        ms(start),
        ms(end),
        hosts.findIndex((host) => host.contains(target)),
        w,
        h,
      ]),
    };
  };
}

export function copyProbe(mode) {
  const probe = replyProbe();
  if (!mode.endsWith("/measured")) return probe;
  return {
    async prepare(page) {
      await probe.prepare(page);
      await page.addInitScript(watchTiles);
    },
    async results(page, ...args) {
      const replies = await probe.results(page, ...args);
      return { ...replies, tiles: await page.evaluate(() => window.tileLog()) };
    },
  };
}

export function copyMetrics(row, smoke = false) {
  const [engine, condition] = row.mode.split("/");
  assert.equal(row.arm, "wgpu");
  assert(browsers.includes(engine) && conditions.includes(condition));
  const { matched, stages } = replyMetrics({ ...row, mode: engine }, smoke);
  const { tiles, sends } = row.observation;
  const traffic = row.transport.background.filter(([group]) => group === "neighbors");
  const start = traffic[0][4];
  const stop = Math.max(traffic.at(-1)[5], sends.at(-1)[1]);
  assert(stop > start);
  const first = row.samples.at(-stages.length);
  const last = row.samples.at(-1);
  const plain = { matched, span: last.at - first.at, elapsed: stop - start };
  if (condition === "ordinary") {
    assert.equal(tiles, undefined);
    return plain;
  }
  assert.equal(tiles.devices, 1);
  const seen = new Set();
  let previous = 0,
    inside = 0;
  const durations = [];
  const sizes = new Set();
  for (const [begin, end, target, width, height] of tiles.calls) {
    assert(Number.isFinite(begin) && Number.isFinite(end) && previous <= begin && begin <= end);
    previous = end;
    assert(Number.isSafeInteger(target) && target >= 0 && target <= 6);
    assert(Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0);
    if (end < start || begin > stop) continue;
    // Both endpoints use the same browser clock. Count only the overlap
    // for a call crossing a boundary, and only whole calls for percentiles.
    inside += Math.min(stop, end) - Math.max(start, begin);
    if (begin < start || end > stop) continue;
    seen.add(target);
    durations.push(end - begin);
    sizes.add(width + " × " + height);
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4, 5, 6]);
  assert(inside <= plain.elapsed + 0.001);
  return { ...plain, inside, durations, sizes: [...sizes] };
}

export function verifyCopies(lines, study, engine) {
  return verifyPagePairs(lines, study, copyOrder(study.info.smoke, true, engine), copyMetrics, engine);
}
