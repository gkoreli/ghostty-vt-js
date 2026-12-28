// A separate instrumented experiment. Keep only relative event times and counts from the synthetic page.
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { checkCapturedPanes } from "./verify.mjs";
import { schedule, seeds } from "./profiles.mjs";
import { median } from "./summarize.mjs";

export const traced = ["vt", "addon", "wgpu", "coder"];
// One binary, two distinct WebGL presentation paths. Canvas also uses the
// same input and parsing pipeline. Balance all six configurations together.
export const paneArms = ["vt", "offscreen", "addon", "wgpu", "coder", "canvas"];
export const switches = ["default", "without-input-deferral"];
export function traceOrder(smoke, conditions = switches, includeOffscreen = false) {
  const orders = seeds.flatMap((seed) => schedule(seed, includeOffscreen ? paneArms : traced));
  return orders
    .slice(0, smoke ? 1 : orders.length)
    .flatMap((arms, block) =>
      (block % 2 ? [...conditions].reverse() : conditions).map((mode) => ({ block, mode, arms })),
    );
}

// OffscreenCanvas itself is not in the DOM. Record the actual element that
// transferred control so draws can be attributed to the right visible pane.
export function watchTransfers() {
  const hosts = (window.paneHosts = new WeakMap());
  const proto = window.HTMLCanvasElement.prototype;
  const transfer = proto.transferControlToOffscreen;
  proto.transferControlToOffscreen = function () {
    const backing = transfer.call(this);
    hosts.set(backing, this);
    return backing;
  };
}

// Record actual allocations before the terminal opens. Only the VT.js glyph atlas uses this contract.
// Count distinct drawing opportunities too. Multiple draws in one animation tick still count once.
function watchAtlas() {
  const contexts = new Map();
  const prototype = window.WebGL2RenderingContext.prototype;
  const storage = prototype.texStorage3D;
  prototype.texStorage3D = function (target, levels, format, width, height, layers) {
    const result = storage.apply(this, arguments);
    if (target === this.TEXTURE_2D_ARRAY && format === this.RGBA8) {
      if (!contexts.has(this)) contexts.set(this, { allocations: [], draws: [] });
      contexts.get(this).allocations.push([levels, width, height, layers]);
    }
    return result;
  };
  const draw = prototype.drawArraysInstanced;
  prototype.drawArraysInstanced = function (...args) {
    const result = draw.apply(this, args);
    const stamps = contexts.get(this)?.draws;
    const tick = document.timeline.currentTime;
    if (stamps && tick !== stamps.at(-1)?.[0]) stamps.push([tick, performance.now()]);
    return result;
  };
  window.paneAtlas = () =>
    [...contexts].map(([gl, { allocations, draws }]) => ({
      main: Boolean((window.paneHosts?.get(gl.canvas) ?? gl.canvas).closest("#terminal")),
      allocations,
      draws: draws.map(([, at]) => Math.round(at * 1000) / 1000),
    }));
}

// Chrome traces use microseconds on a monotonic clock. No URLs, socket payloads, process IDs or raw traces leave memory.
export async function readTrace(session) {
  const complete = new Promise((resolve) => session.once("Tracing.tracingComplete", resolve));
  await session.send("Tracing.end");
  const { stream, dataLossOccurred } = await complete;
  assert(stream && !dataLossOccurred, "Incomplete trace");
  const chunks = [];
  try {
    for (;;) {
      const { data, base64Encoded, eof } = await session.send("IO.read", { handle: stream, size: 1024 * 1024 });
      chunks.push(Buffer.from(data, base64Encoded ? "base64" : "utf8"));
      if (eof) break;
    }
  } finally {
    await session.send("IO.close", { handle: stream });
    await session.detach();
  }
  return JSON.parse(gunzipSync(Buffer.concat(chunks))).traceEvents;
}

async function finishTrace(session) {
  const traceEvents = await readTrace(session);
  const key = traceEvents.find((e) => e.name === "pane-key");
  assert(key, "Missing trusted input");
  const events = traceEvents.filter((e) => e.pid === key.pid).sort((a, b) => a.ts - b.ts);
  const main = events.filter((e) => e.tid === key.tid);
  const origin = main.find((e) => e.name === "WebSocketReceive")?.ts;
  assert(Number.isFinite(origin), "Missing WebSocket message completion");
  const time = (e) => e.ts - origin;
  const compositor = events.find((e) => e.name === "ActivateLayerTree").tid;
  const times = (name) => events.filter((e) => e.tid === compositor && e.name === name).map(time);
  return {
    origin,
    keys: main.filter((e) => e.name === "pane-key").map(time),
    messages: main.filter((e) => e.name === "WebSocketReceive").map((e) => [time(e), e.args.data.dataLength]),
    policy: main
      .filter((e) => e.name === "MainThreadScheduler:snapshot" && e.ph === "I")
      .map((e) => [time(e), e.args.snapshot.current_use_case]),
    mainFrames: main.filter((e) => e.name === "ProxyMain::BeginMainFrame" && e.ph === "X").map((e) => [time(e), e.dur]),
    activations: times("ActivateLayerTree"),
    draws: times("DrawFrame"),
  };
}

// Keep the reference on the very same image that matched the requested marker.
// Chrome's optional monotonicTimestamp is TimeTicks in seconds. Trace timestamps
// use microseconds. Never substitute the protocol's wall time or the host clock.
export function matchedFrames(images, first, count, origin) {
  return Array.from({ length: count }, (_, i) => {
    const match = images.get(first + i);
    if (!match) return null;
    const swap = Number.isFinite(match.reference) ? Math.round(match.reference * 1e6 - origin) : null;
    return { swap, bytes: match.bytes };
  });
}

export function traceProbe(arm) {
  let session;
  return {
    search: "",
    capture: true,
    async prepare(page) {
      if (arm === "offscreen") await page.addInitScript(watchTransfers);
      if (arm === "vt" || arm === "offscreen") await page.addInitScript(watchAtlas);
    },
    install: () => {
      document.addEventListener(
        "keydown",
        (e) => {
          if (e.isTrusted) performance.mark("pane-key");
        },
        true,
      );
    },
    async beforeNeighbors(page) {
      session = await page.context().newCDPSession(page);
      await session.send("Tracing.start", {
        transferMode: "ReturnAsStream",
        streamFormat: "json",
        streamCompression: "gzip",
        traceConfig: {
          recordMode: "recordContinuously",
          includedCategories: [
            "blink.user_timing",
            "benchmark",
            "devtools.timeline",
            "disabled-by-default-devtools.timeline.frame",
            "disabled-by-default-renderer.scheduler.debug",
          ],
          excludedCategories: ["*"],
        },
      });
    },
    async results(page, bridge, incoming, fixtures, { images }) {
      const { origin, ...trace } = await finishTrace(session);
      const start = bridge.background.find((packet) => packet[0] === "neighbors")[4];
      const delivered = incoming.slice(start).map(([length, at, , multi]) => [length, multi, at]);
      const atlas = arm === "vt" || arm === "offscreen" ? await page.evaluate(() => window.paneAtlas()) : undefined;
      // Link the page clock to the trace with the same named marks on both clocks.
      const marks = await page.evaluate(
        (count) =>
          performance
            .getEntriesByName("pane-key", "mark")
            .slice(-count)
            .map((e) => Math.round(e.startTime * 1000)),
        trace.keys.length,
      );
      const frames = matchedFrames(images, fixtures.expected.length - trace.keys.length, trace.keys.length, origin);
      return { trace, delivered, atlas, frames, marks };
    },
  };
}

export function frameMetrics(row, smoke = false) {
  const inputs = checkCapturedPanes(row, smoke);
  const { trace, delivered, atlas, frames, marks } = row.observation;
  const { keys, messages, mainFrames, policy, activations, draws } = trace;
  const traffic = row.transport.background.filter(([group]) => group === "neighbors");
  assert.equal(messages.length, delivered.length);
  assert.equal(messages.length, inputs.length + traffic.length);
  assert.equal(keys.length, inputs.length);
  for (const stream of [keys, messages, mainFrames, policy, activations, draws]) {
    assert(stream.length > 0);
    const stamps = stream.map((e) => (Array.isArray(e) ? e[0] : e));
    assert(stamps.every(Number.isFinite));
    assert.deepEqual(
      stamps,
      stamps.toSorted((a, b) => a - b),
    );
  }
  for (const [, duration] of mainFrames) assert(Number.isFinite(duration) && duration >= 0);
  for (const [, state] of policy) assert(typeof state === "string" && state.length > 0);
  if (row.mode === "without-input-deferral") {
    assert(!policy.some(([, state]) => state === "discrete_input_response"), "Input deferral still active");
  }
  assert.equal(messages[0][0], 0);
  assert.equal(marks.length, keys.length);
  const offsets = marks.map((mark, i) => {
    assert(Number.isSafeInteger(mark) && mark >= row.samples[inputs[i].id].keyAt * 1000 - 1);
    return mark - keys[i];
  });
  // A page clock can be rounded to 100 µs. Allow one quantum on each side.
  assert(Math.max(...offsets) - Math.min(...offsets) <= 200, "Key clocks disagree");
  const fromTrace = median(offsets);
  const deliveryGaps = [];
  let next = 0;
  const foreground = [];
  for (const [i, [bytes, multi, at]] of delivered.entries()) {
    // Blink emits one receive when a message is complete, with only its final fragment's
    // length (websocket_channel_impl.cc). Validate every complete payload at the page boundary.
    const fragment = messages[i][1];
    assert(Number.isSafeInteger(fragment) && fragment >= 0 && fragment <= bytes);
    assert(Number.isFinite(at) && at >= (delivered[i - 1]?.[2] ?? 0));
    const gap = (at * 1000 - fromTrace - messages[i][0]) / 1000;
    assert(gap >= -0.2, "The browser handled a packet before the recorded receive");
    deliveryGaps.push(gap);
    if (multi === 1) {
      assert.equal(bytes, traffic[next][3]);
      assert.equal(at, traffic[next++][4]);
    } else {
      assert.equal(multi, 0);
      const { id, bytes: expected } = inputs[foreground.length];
      assert(at >= row.samples[id].keyAt);
      assert.equal(bytes, expected);
      foreground.push(messages[i][0]);
    }
  }
  assert.equal(next, traffic.length);
  const receives = keys.map((k, i) => {
    const arrived = foreground[i];
    assert(arrived >= k);
    return (arrived - k) / 1000;
  });
  const held = keys.filter((k, i) =>
    policy.some(([t, state]) => t >= k && t <= foreground[i] && state === "discrete_input_response"),
  ).length;
  const afterMain = keys.filter((k, i) =>
    mainFrames.some(([t, duration]) => {
      const end = t + duration;
      return end > k && end <= foreground[i] && foreground[i] - end <= 300;
    }),
  ).length;
  const waits = activations
    .filter((t) => t >= keys[0] && t <= keys.at(-1))
    .map((t) => {
      const draw = draws.find((d) => d >= t);
      assert(Number.isFinite(draw));
      return (draw - t) / 1000;
    });
  assert(waits.length);
  assert.equal(frames.length, inputs.length);
  const captured = inputs.map(({ id }) => row.samples[id].captured);
  let stale = 0;
  const references = frames.map((frame, i) => {
    assert.equal(frame === null, captured[i] === null);
    if (!frame) return null;
    assert(Number.isSafeInteger(frame.bytes) && frame.bytes > 0);
    if (frame.swap === null) return null;
    assert(Number.isSafeInteger(frame.swap));
    // An old deadline is not evidence that the response could have appeared before receipt.
    if (frame.swap < foreground[i]) {
      stale++;
      return null;
    }
    return (frame.swap - keys[i]) / 1000;
  });
  const png = frames.map((frame) => (frame ? frame.bytes / 1024 : null));
  const stats = { receives, held, afterMain, drawWait: median(waits), references, stale, captured, png, deliveryGaps };
  if (row.arm === "vt" || row.arm === "offscreen") {
    assert.equal(atlas.length, 7);
    assert.equal(atlas.filter((p) => p.main).length, 1);
    let reserved = 0;
    for (const pane of atlas) {
      assert.equal(typeof pane.main, "boolean");
      assert(pane.draws.length && pane.draws.every((at) => Number.isFinite(at) && at >= 0));
      assert(pane.allocations.length);
      for (const [levels, w, h, layers] of pane.allocations) {
        for (const n of [levels, w, h, layers]) assert(Number.isSafeInteger(n) && n > 0);
        assert.equal(levels, 1);
        assert.equal(w, h);
      }
      const [, w, h, layers] = pane.allocations.at(-1);
      reserved += 4 * w * h * layers;
      assert.deepEqual(
        pane.draws,
        pane.draws.toSorted((a, b) => a - b),
      );
    }
    const first = traffic[0][4],
      last = traffic.at(-1)[4];
    stats.bytes = reserved;
    stats.draws = atlas.filter((p) => !p.main).map((p) => p.draws.filter((t) => t >= first && t < last).length);
    assert(stats.draws.every((n) => n > 0));
    // The foreground receives only responses during this group. Both clocks below
    // belong to the page. Only attribute an interval with exactly one drawing tick.
    const ticks = atlas.find((p) => p.main).draws;
    const arrivals = delivered.filter(([, multi]) => !multi).map(([, , at]) => at);
    stats.submissions = arrivals.map((at, i) => {
      const next = arrivals[i + 1] ?? Infinity;
      const hits = ticks.filter((t) => t >= at && t < next);
      if (hits.length !== 1) return null;
      return { fromArrival: hits[0] - at, fromKey: hits[0] - row.samples[inputs[i].id].keyAt };
    });
  } else assert.equal(atlas, undefined);
  return stats;
}

export function verifyFrameTraces(lines, study) {
  return verifyPagePairs(
    lines,
    study,
    traceOrder(study.info.smoke, switches, study.info.controls.includeOffscreen),
    frameMetrics,
  );
}

export function checkProbeHeader(header, study, arms, engine = "chromium") {
  const { info, versions } = study;
  const smoke = info.smoke;
  assert.deepEqual(header, {
    assets: Object.fromEntries(arms.map((arm) => [arm, info.assets[arm === "offscreen" ? "vt" : arm]])),
    controls: info.controls,
    version: versions[engine],
    smoke,
  });
}

export function verifyPagePairs(lines, study, order, measure, engine = "chromium") {
  const pages = lines[Symbol.iterator]();
  const header = pages.next().value;
  const smoke = study.info.smoke;
  checkProbeHeader(header, study, order[0].arms, engine);
  const metrics = [];
  let previous = 0;
  for (const { block, mode, arms, neighbors } of order) {
    for (const [slot, arm] of arms.entries()) {
      const page = pages.next().value;
      assert(page);
      assert.deepEqual([page.block, page.mode, page.arm], [block, mode, arm]);
      assert.equal(page.neighbor, neighbors?.[slot]);
      assert(Date.parse(page.start) >= previous);
      previous = Date.parse(page.start);
      metrics.push({ block, mode, arm, ...measure(page, smoke) });
    }
  }
  assert(pages.next().done, "Unexpected page after the scheduled benchmark visits");
  return metrics;
}
