// bun scripts/bench-queue-storage.mjs <unpacked candidate>
// Change only whether a retired storage buffer can be reused. The two
// terminals use identical code and both must own each input before returning.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { artifact, canvasPage, hash } from "./benchmark-canvas.mjs";

async function sample({ ids, trace }) {
  const { openCanvas, burstCases, logBatch, burstTail, visibleCells } = await import("./fixtures.js");
  if (!window.crossOriginIsolated || document.hidden) throw Error("Expected a visible isolated page");
  const cases = burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
  const frames = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const samples = [];
  const screens = {};
  const schedule = [];
  const terminals = (window.testPanes = []);
  window.testBuffers = {};
  for (const id of ids) {
    const { term } = await openCanvas({ id });
    terminals.push(term);
    const queue = term.writeBuffer;
    if (typeof queue.release !== "function" || typeof queue.action !== "function")
      throw Error("Cannot observe this queue");
    if (id === "fresh") queue.release = () => {};
    await new Promise((done) => term.write("\x1b[?25l", done));
    let current;
    term.onData((data) => {
      if (!current || current.reply !== undefined || data !== current.answer)
        throw Error("Unexpected reply " + JSON.stringify(data));
      current.reply = performance.now();
      current.done();
    });
    if (trace) {
      const past = new WeakSet();
      const references = (window.testBuffers[id] = []);
      const action = queue.action;
      queue.action = (chunk) => {
        if (chunk.length >= 4096) {
          const { buffer } = chunk;
          if (current.caller.has(buffer) || current.buffers.has(buffer)) throw Error("Aliased bytes");
          current.buffers.add(buffer);
          if (past.has(buffer)) current.reused++;
          else {
            current.fresh += buffer.byteLength;
            references.push(new WeakRef(buffer));
          }
          past.add(buffer);
        }
        action(chunk);
      };
    }
    schedule.push(async (workload, batch) => {
      const chunks = cases[workload];
      const { tail, label } = burstTail(batch % 6);
      const state = (current = { reused: 0, fresh: 0, answer: "\x1b[20;" + (label.length + 1) + "R" });
      if (trace) {
        state.caller = new Set(chunks.map((c) => c.buffer));
        state.buffers = new Set();
      }
      const { promise, resolve, reject } = Promise.withResolvers();
      state.done = resolve;
      await frames();
      const timeout = setTimeout(() => reject(Error("No cursor reply for " + id)), 5000);
      const start = performance.now();
      for (const chunk of chunks) term.write(chunk);
      term.write(tail);
      const returned = performance.now();
      if (state.reply !== undefined) throw Error("Parse was synchronous");
      await promise;
      clearTimeout(timeout);
      if (trace) {
        if (state.buffers.size !== chunks.length) throw Error("Missing queue entry");
        if (id === "fresh" && state.reused !== 0) throw Error("Reuse in fresh control");
      }
      current = undefined;
      const spare = trace ? (queue.spare?.deref()?.bytes ?? 0) : 0;
      if (spare > 2 * 1024 * 1024 || (id === "fresh" && spare)) throw Error("Invalid spare budget");
      await frames();
      const image = JSON.stringify(visibleCells(term, label));
      screens[workload] ??= image;
      if (screens[workload] !== image) throw Error("Different " + workload + " screen");
      const ms = (t) => +(t - start).toFixed(3);
      return trace
        ? { id, reused: state.reused, fresh: state.fresh, spare }
        : { id, returned: ms(returned), reply: ms(state.reply) };
    });
  }
  for (const workload of Object.keys(cases)) {
    for (let batch = 0; batch < 12; batch++) {
      const pair = [];
      for (const run of schedule) pair.push(await run(workload, batch));
      if (batch >= 4) samples.push({ workload, pair });
    }
  }
  return { samples, screens };
}

assert.equal(process.argv.length, 3, "Supply an unpacked package");
const pkg = await artifact("candidate", resolve(process.argv[2]), "@gkoreli/ghostty-vt-js");
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  console.log(JSON.stringify({ artifact: pkg.metadata, chromium: browser.version(), warmups: 4, rounds: 6 }));
  for (const trace of [false, true]) {
    for (let i = 0; i < 6; i++) {
      const ids = i % 2 ? ["fresh", "reuse"] : ["reuse", "fresh"];
      const { page, errors } = await canvasPage(
        browser,
        ids.map((id) => ({ ...pkg, id })),
        true,
      );
      try {
        const results = await page.evaluate(sample, { ids, trace });
        for (const key of Object.keys(results.screens)) results.screens[key] = hash(results.screens[key]);
        let afterGc;
        if (trace) {
          // Keep both terminals live. Never collect during a timing run.
          const devtools = await page.context().newCDPSession(page);
          await devtools.send("HeapProfiler.collectGarbage");
          afterGc = await page.evaluate(
            (ids) =>
              ids.map((id, j) => {
                const refs = window.testBuffers[id];
                return {
                  id,
                  buffers: refs.length,
                  reachable: refs.filter((r) => r.deref() !== undefined).length,
                  spare: window.testPanes[j].writeBuffer.spare?.deref()?.bytes ?? 0,
                };
              }),
            ids,
          );
        }
        await page.evaluate(() => {
          for (const t of window.testPanes) t.dispose();
        });
        assert.deepEqual(errors, []);
        console.log(JSON.stringify({ trace, ids, afterGc, ...results }));
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
}
