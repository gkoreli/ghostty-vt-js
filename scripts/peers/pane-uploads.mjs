// No clock. Settle each update, check all 60 rows and account for the calls targeting each neighbor.
import assert from "node:assert/strict";
import { hash } from "../benchmark-canvas.mjs";
import { number, update } from "./fixtures.mjs";
import { checkProbeHeader, watchTransfers } from "./frame-trace.mjs";
import { viewport } from "./manifest.mjs";
import { serve } from "./server.mjs";
import { view } from "./verify.mjs";

export const gpuArms = ["vt", "addon", "wgpu"];
export const allGpuArms = ["vt", "offscreen", "addon", "wgpu"];
export function uploadOrder(smoke, includeOffscreen = false) {
  const arms = includeOffscreen ? allGpuArms : gpuArms;
  return (smoke ? [1] : [1, 1.5, 2, 2, 1.5, 1]).map((scale, block) => ({
    block,
    scale,
    arms: block < 3 ? arms : arms.toReversed(),
  }));
}

// Installed before the first context is created. Account for typed source ranges in elements,
// including subviews. A byte-length reservation has no client data. Exclude index buffers.
function watch() {
  const proto = window.WebGL2RenderingContext.prototype;
  const devices = new Map();
  const textures = new Map();
  const reset = () => ({ buffers: [], draws: [], copies: [] });
  let sample = reset();
  const intercept = (method, observe) => {
    const original = proto[method];
    proto[method] = function (...args) {
      const result = original.apply(this, args);
      if (!devices.has(this)) devices.set(this, { unit: this.TEXTURE0, bound: new Map() });
      observe(this, devices.get(this), args);
      return result;
    };
  };
  const size = (src, first = 0, length = 0) => {
    const stride = src.BYTES_PER_ELEMENT ?? 1;
    const bytes = length ? length * stride : src.byteLength - first * stride;
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw Error("Unexpected buffer source");
    return bytes;
  };
  intercept("bufferData", (gl, _, [target, src, , first, length]) => {
    if (target === gl.ARRAY_BUFFER && typeof src !== "number") sample.buffers.push(size(src, first, length));
  });
  intercept("bufferSubData", (gl, _, [target, , src, first, length]) => {
    if (target === gl.ARRAY_BUFFER) sample.buffers.push(size(src, first, length));
  });
  const draw = (gl, _, args) => sample.draws.push([Array.from(devices.keys()).indexOf(gl), args.at(-1)]);
  intercept("drawElementsInstanced", draw);
  intercept("drawArraysInstanced", draw);
  const paneOf = (canvas) =>
    Array.from(document.querySelectorAll("#panes .small")).indexOf(
      (window.paneHosts?.get(canvas) ?? canvas).closest?.(".small"),
    );
  // A shared WebGL canvas has no pane of its own. Attribute its tile copies to the actual
  // destination canvases. Copy area and cost are separate from the typed vertex payload.
  const copy = window.CanvasRenderingContext2D.prototype.drawImage;
  window.CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
    const result = copy.call(this, source, ...args);
    for (const gl of devices.keys()) {
      if (source === gl.canvas) sample.copies.push(paneOf(this.canvas));
    }
    return result;
  };
  intercept("activeTexture", (_, d, [unit]) => {
    d.unit = unit;
  });
  intercept("bindTexture", (_, d, [target, texture]) => {
    d.bound.set(d.unit + "/" + target, texture);
  });
  intercept("deleteTexture", (_, d, [texture]) => {
    textures.delete(texture);
  });
  const allocate = (d, target, w, h, depth) => {
    const texture = d.bound.get(d.unit + "/" + target);
    if (!texture || ![w, h, depth].every(Number.isSafeInteger)) throw Error("Untracked texture");
    textures.set(texture, [w, h, depth]);
  };
  intercept("texStorage3D", (gl, d, [target, , format, w, h, depth]) => {
    if (format !== gl.RGBA8) throw Error("Unexpected texture format");
    allocate(d, target, w, h, depth);
  });
  intercept("texImage2D", (gl, d, args) => {
    const [target, level, format] = args;
    if (level !== 0) return;
    if (format !== gl.RGBA || args[args.length === 6 ? 4 : 7] !== gl.UNSIGNED_BYTE)
      throw Error("Unexpected texture format");
    const { width, height } = args.length === 6 ? args[5] : { width: args[3], height: args[4] };
    allocate(d, target, width, height, 1);
  });
  for (const method of ["texStorage2D", "texImage3D", "drawArrays", "drawElements"]) {
    intercept(method, () => {
      throw Error("Untracked WebGL call " + method);
    });
  }
  window.uploads = () => {
    const batch = sample;
    sample = reset();
    for (const gl of devices.keys())
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error("Inactive WebGL context");
    return {
      ...batch,
      targets: Array.from(devices.keys(), (gl) => paneOf(gl.canvas)),
      textures: [...textures.values()],
    };
  };
}

export async function uploadTrial(browser, build, arm, { block, scale }, smoke) {
  const server = serve(arm, build);
  const page = await browser.newPage({ viewport, deviceScaleFactor: scale });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const start = new Date().toISOString();
  try {
    if (arm === "offscreen") await page.addInitScript(watchTransfers);
    await page.addInitScript(watch);
    await page.goto(server.url + "&proof");
    await page.waitForFunction(() => Boolean(window.study));
    const inputs = Array.from({ length: smoke ? 3 : 24 }, (_, i) => update(i, 10));
    const observations = await page.evaluate(
      async (inputs) => {
        const { inspect, neighbors, settle } = window.study;
        inspect.term.write("\x1b[?25lReady");
        await neighbors();
        const write = async (input) => {
          const bytes = new TextEncoder().encode(input);
          for (const pane of inspect.others) pane.term.write(bytes);
          await settle();
        };
        // Warm all ten digits and every bar length with different sequence numbers.
        for (const text of inputs.warmup) await write(text);
        window.uploads();
        const all = [];
        for (const text of inputs.measured) {
          await write(text);
          const calls = window.uploads();
          const lines = inspect.others.flatMap(({ term }) =>
            Array.from({ length: 10 }, (_, y) => inspect.row(y, term).join("")),
          );
          all.push({ calls, lines });
        }
        return { all, dpr: window.devicePixelRatio, ...(await window.study.finish()) };
      },
      { measured: inputs, warmup: inputs.map((_, i) => update(24 + i, 10)) },
    );
    assert.deepEqual(server.requests.toSorted(), Object.keys(build.files).sort());
    assert.deepEqual([errors, observations.errors, observations.keys], [[], [], []]);
    const samples = observations.all.map(({ calls, lines }) => ({
      ...calls,
      screen: hash(Buffer.from(JSON.stringify(lines))),
    }));
    return { start, block, arm, dpr: observations.dpr, view: observations.view, panes: observations.panes, samples };
  } finally {
    await page.close();
    await server.close();
  }
}

export function uploadMetrics(row, step, smoke) {
  const { arm, panes, samples } = row;
  assert.equal(row.block, step.block);
  assert.equal(row.dpr, step.scale);
  view(row.view, arm, false, row.dpr);
  assert.equal(samples.length, smoke ? 3 : 24);
  assert.equal(panes.length, 6);
  for (const pane of panes) {
    view(pane, arm, true, row.dpr);
    assert.equal(pane.first, number(samples.length - 1));
  }
  const positive = (v) => assert(Number.isSafeInteger(v) && v > 0);
  let glyphStride;
  const sizes = samples.map(({ targets, copies, textures, draws, buffers, screen }, i) => {
    const text = Array.from({ length: 60 }, (_, r) =>
      (number(i) + " task " + number(r % 10) + " " + "=".repeat((i + (r % 10)) % 24)).padEnd(50),
    );
    assert.equal(screen, hash(Buffer.from(JSON.stringify(text))));
    const contexts = targets.length;
    const six = [0, 1, 2, 3, 4, 5];
    assert.deepEqual(targets.toSorted(), arm === "wgpu" ? [-1] : [-1, ...six]);
    assert(draws.length >= 6 && buffers.length >= 6 && textures.length > 0);
    const active = draws.filter(([, n]) => n > 0);
    assert(active.length >= 6);
    const shown = arm === "wgpu" ? copies : active.map(([device]) => targets[device]);
    assert.deepEqual([...new Set(shown)].sort(), six, "Each neighbor needs a draw or shared tile copy");
    if (arm !== "wgpu") assert.deepEqual(copies, []);
    for (const [device, count] of draws) {
      assert(Number.isSafeInteger(device) && device >= 0 && device < contexts);
      // A hidden xterm.js cursor can still submit a buffer and draw zero instances.
      assert(Number.isSafeInteger(count) && count >= 0);
    }
    buffers.forEach(positive);
    const bytes = buffers.reduce((sum, n) => sum + n, 0);
    const instances = draws.reduce((sum, [, n]) => sum + n, 0);
    if (arm === "vt" || arm === "offscreen") {
      // The fixture hides the cursor and changes only foreground glyphs.
      assert.equal(draws.length, 6);
      glyphStride ??= buffers[0] / draws[0][1];
      positive(glyphStride / 4);
      assert.deepEqual(
        buffers,
        draws.map(([, n]) => glyphStride * n),
      );
    }
    const texels = textures.reduce((sum, dims) => {
      assert.equal(dims.length, 3);
      dims.forEach(positive);
      return sum + dims[0] * dims[1] * dims[2];
    }, 0);
    return {
      bytes,
      instances,
      draws: active.length,
      empty: draws.length - active.length,
      copies: copies.length,
      storage: 4 * texels,
    };
  });
  return { arm, scale: step.scale, sizes, glyphStride };
}

export function verifyUploads(lines, study) {
  const [header, ...pages] = lines;
  const order = uploadOrder(study.info.smoke, study.info.controls.includeOffscreen);
  checkProbeHeader(header, study, order[0].arms);
  const results = [];
  let previous = 0;
  for (const step of order)
    for (const arm of step.arms) {
      const page = pages[results.length];
      assert.equal(page.arm, arm);
      assert(Date.parse(page.start) >= previous);
      previous = Date.parse(page.start);
      results.push(uploadMetrics(page, step, study.info.smoke));
    }
  assert.equal(results.length, pages.length);
  assert.equal(
    new Set(results.filter((p) => p.arm === "vt" || p.arm === "offscreen").map((p) => p.glyphStride)).size,
    1,
  );
  return results;
}
