// Intrusive scheduling experiment with one packed build and identical callbacks on both paths.
// Never use these hooks in the library or the public package comparison.
import assert from "node:assert/strict";
import { frameMetrics, traceProbe, verifyPagePairs } from "./frame-trace.mjs";

export const drawModes = ["animation-frame", "after-parse"];
export function drawOrder(smoke) {
  return Array.from({ length: smoke ? 1 : 16 }, (_, block) =>
    (block % 2 ? [...drawModes].reverse() : drawModes).map((mode) => ({ block, mode, arms: ["vt"] })),
  ).flat();
}

export function drawProbe(mode) {
  const probe = traceProbe("vt");
  return {
    ...probe,
    search: "&proof",
    async beforeNeighbors(page) {
      await page.evaluate((early) => {
        const { term } = window.study.inspect;
        const write = term.write.bind(term);
        const records = (window.drawRequests = []);
        // The only foreground writes left are the PTY's single-packet answers.
        term.write = (data, done) =>
          write(data, () => {
            done?.();
            window.queueMicrotask(() => {
              const start = Math.round(performance.now() * 1000) / 1000;
              const request = { start, end: null };
              records.push(request);
              if (!early) return;
              // Explicitly drive the normal renderer for this one synthetic response. Prove
              // which calls really executed by checking GL submission inside each interval.
              if (!term.renderReady || term.animationFrameId === undefined) return;
              window.cancelAnimationFrame(term.animationFrameId);
              term.renderFrame(start);
              request.end = Math.round(performance.now() * 1000) / 1000;
            });
          });
      }, mode === "after-parse");
      await probe.beforeNeighbors(page);
    },
    async results(page, ...args) {
      const trace = await probe.results(page, ...args);
      const requests = await page.evaluate(() => window.drawRequests);
      return { ...trace, requests };
    },
  };
}

export function drawMetrics(row, smoke = false) {
  assert.equal(row.arm, "vt");
  assert(drawModes.includes(row.mode));
  const { submissions, references, captured, draws } = frameMetrics(row, smoke);
  const { delivered, atlas, requests } = row.observation;
  const arrivals = delivered.filter(([, multi]) => !multi).map((message) => message[2]);
  const ticks = atlas.find((p) => p.main).draws;
  assert.equal(requests.length, arrivals.length);
  for (const [i, { start, end }] of requests.entries()) {
    assert(Number.isFinite(start) && start >= arrivals[i]);
    const next = arrivals[i + 1] ?? Infinity;
    assert(start <= next);
    if (row.mode === "animation-frame") {
      assert.equal(end, null);
    } else {
      assert(Number.isFinite(end) && end >= start && end <= next);
      assert(
        ticks.some((t) => t >= start && t <= end),
        "Forced draw never reached WebGL",
      );
    }
  }
  return {
    draws: submissions.map((m) => m?.fromArrival ?? null),
    neighbors: draws,
    references,
    visible: captured,
  };
}

export const verifyDrawOrder = (lines, study) =>
  verifyPagePairs(lines, study, drawOrder(study.info.smoke), drawMetrics);
