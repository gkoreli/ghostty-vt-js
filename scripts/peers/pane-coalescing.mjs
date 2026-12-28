// Causal control, isolated from the latency comparison. Use the same package
// and suppress only the opportunity for a second submission at the same time.
import assert from "node:assert/strict";
import { verifyPagePairs } from "./frame-trace.mjs";
import { rateMetrics, rateProbe, surfacePackets } from "./pane-surfaces.mjs";
import { schedule, seeds } from "./profiles.mjs";

const conditions = ["60/normal", "60/once", "120/normal", "120/once"];
export function coalescingOrder(smoke) {
  const orders = seeds.flatMap((seed) => [schedule(seed, conditions), schedule(~seed, conditions)].flat());
  return orders
    .slice(0, smoke ? 1 : orders.length)
    .flatMap((order, block) => order.map((mode) => ({ block, mode, arms: ["vt"], neighbors: ["offscreen"] })));
}

const rate = (mode) => Number(mode.split("/")[0]);
const limit = (mode) => mode.endsWith("/once");

// Executed only on the synthetic page. Leave the active terminal alone.
// Observe each neighboring terminal's real clock and WebGL2 context.
function observe(once) {
  const observations = (window.submitLogs = []);
  for (const { term } of window.study.inspect.others) {
    const clock = term.renderer.outputFrames;
    const gl = term.renderer.offscreenCanvas.getContext("webgl2");
    const events = [];
    observations.push(events);
    const available = clock.available.bind(clock),
      submitted = clock.submitted.bind(clock);
    let last,
      frame,
      inWindow = false;
    // A decision records the native result and what the isolated control allowed.
    clock.available = () => {
      const tick = document.timeline.currentTime;
      const eligible = available();
      const accepted = eligible && (!once || last !== tick);
      events.push([0, tick, eligible, accepted]);
      return accepted;
    };
    const callback = term.renderFrame;
    term.renderFrame = (ms) => {
      inWindow = true;
      try {
        return callback(ms);
      } finally {
        inWindow = false;
      }
    };
    clock.submitted = () => {
      last = document.timeline.currentTime;
      // Keep the WebGL uploads and draw sizes belonging to this submission.
      frame = [1, last, inWindow, [], []];
      events.push(frame);
      submitted();
    };
    const upload = gl.bufferData.bind(gl),
      draw = gl.drawArraysInstanced.bind(gl);
    gl.bufferData = (...args) => {
      if (args.length !== 3 || args[0] !== gl.ARRAY_BUFFER || !ArrayBuffer.isView(args[1]))
        throw Error("Unexpected vertex data");
      upload(...args);
      frame[3].push(args[1].byteLength);
    };
    gl.drawArraysInstanced = (...args) => {
      draw(...args);
      frame[4].push(args[3]);
    };
  }
}

function probe(options) {
  const base = rateProbe(options, (page) => page.evaluate(observe, limit(options.mode)));
  return {
    ...base,
    search: base.search + "&proof",
    async results(page, ...args) {
      return { ...(await base.results(page, ...args)), events: await page.evaluate(() => window.submitLogs) };
    },
  };
}

export function coalescingMetrics(row, smoke = false) {
  assert(conditions.includes(row.mode) && row.arm === "vt" && row.neighbor === "offscreen");
  const hz = rate(row.mode),
    once = limit(row.mode);
  const metrics = rateMetrics({ ...row, mode: hz }, smoke);
  const { events } = row.observation;
  assert.equal(events.length, 6);
  let accepted = 0,
    suppressed = 0,
    windows = 0,
    frames = 0,
    bytes = 0;
  for (const pane of events) {
    let time,
      count = 0,
      queued = 0,
      drawn = 0;
    for (const entry of pane) {
      const [type, tick] = entry;
      assert(Number.isFinite(tick));
      const prior = tick === time ? count : 0;
      if (type === 0) {
        const [, , eligible, used] = entry;
        assert.equal(eligible, prior < 2, "Inconsistent output clock");
        assert.equal(used, eligible && (!once || prior === 0), "Wrong coalescing control");
        if (prior === 1) {
          if (used) accepted++;
          else suppressed++;
        }
        queued++;
        continue;
      }
      assert.equal(type, 1);
      time = tick;
      count = prior + 1;
      const [, , fromWindow, uploads, instances] = entry;
      assert.equal(typeof fromWindow, "boolean");
      if (fromWindow) windows++;
      // The status stripe draws one rectangle pass and one glyph pass.
      assert.equal(instances.length, 2);
      assert(instances.every((n) => Number.isSafeInteger(n) && n > 0));
      assert.deepEqual(uploads, [20 * instances[0], 24 * instances[1]]);
      bytes += uploads[0] + uploads[1];
      drawn++;
    }
    assert(queued > 0 && drawn > 0);
    frames += drawn;
  }
  return {
    ...metrics,
    hz,
    once,
    accepted,
    suppressed,
    windows,
    frames,
    bytes,
  };
}

export const coalescingTrial = {
  schedule: coalescingOrder,
  packets: (block, mode, smoke) => surfacePackets(block, rate(mode), smoke),
  probe,
  check: coalescingMetrics,
};

export function verifyCoalescing(lines, study) {
  assert(study.info.controls.includeOffscreen);
  return verifyPagePairs(lines, study, coalescingOrder(study.info.smoke), coalescingMetrics);
}
