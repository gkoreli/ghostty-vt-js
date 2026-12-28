// Vary WebGL2 surface placement independently of the host's message pattern.
// One control keeps an animation request pending without touching a terminal.
import assert from "node:assert/strict";
import { paneArms, verifyPagePairs } from "./frame-trace.mjs";
import { panePlan } from "./panes.mjs";
import { foregroundArrivals, sendPlan, streamMetrics, streamProbe, streamRates } from "./pane-streams.mjs";
import { chromeMetrics, performanceWindow } from "./trial.mjs";
import { checkCapturedPanes, checkClock } from "./verify.mjs";
import { schedule, seeds } from "./profiles.mjs";

export const surfaceModes = ["broadcast", "staggered", "on-demand", "continuous"];
export const surfacePairs = [...paneArms.map((arm) => [arm, arm]), ["vt", "offscreen"], ["offscreen", "vt"]];

// Measure the two uniform VT.js surfaces and the recommended split alongside
// the three peers. Rotate all six permutations of the rates once per cycle.
export const ratePairs = [...paneArms.filter((arm) => arm !== "canvas").map((arm) => [arm, arm]), ["vt", "offscreen"]];
export function rateOrder(smoke) {
  const orders = seeds.flatMap((seed) => {
    const rows = schedule(~seed, streamRates);
    const modes = [...rows, ...rows.map((row) => row.toReversed())];
    return schedule(seed, ratePairs).map((pairs, i) => ({ pairs, modes: modes[i] }));
  });
  return visits(orders, smoke);
}

export function surfaceOrder(smoke) {
  const orders = seeds.flatMap((seed) => {
    // Rotate the four browser conditions as well as the eight terminal pairs.
    const modes = schedule(~seed, surfaceModes);
    return schedule(seed, surfacePairs).map((pairs, i) => ({ pairs, modes: modes[i % modes.length] }));
  });
  return visits(orders, smoke);
}

function visits(orders, smoke) {
  return orders.slice(0, smoke ? 1 : orders.length).flatMap(({ pairs, modes }, block) =>
    modes.map((mode) => ({
      block,
      mode,
      arms: pairs.map(([id]) => id),
      neighbors: pairs.map(([, id]) => id),
    })),
  );
}

const cadence = (mode) => (streamRates.includes(mode) || mode === "staggered" ? mode : "together");
export const surfacePackets = (block, mode, smoke) =>
  mode === "broadcast" ? undefined : sendPlan(block, cadence(mode), smoke);

export function surfaceProbe(streams, mode, neighbor) {
  const probe = streams
    ? streamProbe(streams)
    : {
        search: "",
        results(_page, bridge, incoming, fixtures) {
          return { arrivals: foregroundArrivals(bridge, incoming, fixtures) };
        },
      };
  return {
    ...probe,
    search: probe.search + "&sideTarget=" + neighbor,
    async beforeNeighbors(page) {
      await page.evaluate((animate) => {
        const times = [];
        let request;
        function tick() {
          times.push(Math.round(performance.now() * 1000) / 1000);
          request = requestAnimationFrame(tick);
        }
        if (animate) request = requestAnimationFrame(tick);
        window.stopHostAnimation = () => {
          if (request !== undefined) window.cancelAnimationFrame(request);
          return times;
        };
      }, mode === "continuous");
    },
    async results(page, ...args) {
      const hostTicks = await page.evaluate(() => window.stopHostAnimation());
      return { ...probe.results(page, ...args), hostTicks };
    },
  };
}

function broadcastMetrics(row, smoke, neighbors) {
  // Keep the original shared output and its final text check. It has no
  // per-neighbor stripe, so it cannot supply an image age.
  const inputs = checkCapturedPanes(row, smoke, undefined, neighbors);
  assert.deepEqual(Object.keys(row.observation).sort(), ["arrivals", "hostTicks"]);
  const delivery = inputs.map(({ id }) => row.observation.arrivals[id][1] - row.samples[id].keyAt);
  const visible = inputs.map(({ id }) => row.samples[id].captured);
  return { delivery, visible };
}

export function surfaceMetrics(row, smoke = false) {
  const { mode, arm, neighbor, observation } = row;
  const fixedRate = streamRates.includes(mode);
  assert(fixedRate || surfaceModes.includes(mode));
  assert((fixedRate ? ratePairs : surfacePairs).some(([front, side]) => arm === front && neighbor === side));
  const neighbors = Array(6).fill(neighbor);
  const stats =
    mode === "broadcast"
      ? broadcastMetrics(row, smoke, neighbors)
      : streamMetrics({ ...row, mode: cadence(mode) }, smoke, neighbors);
  const { hostTicks } = observation;
  const entries = panePlan(row.block, smoke).at(-1).entries;
  const first = row.samples[entries[0].id].keyAt;
  const last = row.samples[entries.at(-1).id].keyAt;
  const during = hostTicks.filter((t) => t >= first && t <= last);
  if (mode === "continuous") {
    assert(hostTicks.every((t, i) => Number.isFinite(t) && t > (hostTicks[i - 1] ?? 0)));
    assert(hostTicks[0] < first && hostTicks.at(-1) > last && during.length, "Host animation missed the key interval");
  } else assert.deepEqual(hostTicks, []);
  // The trusted key must precede its arrival at the bridge. Retain the
  // enclosing controller duration for the post-delivery sensitivity check.
  const toBridge = entries.map(({ id }) => row.samples[id].start);
  return { ...stats, neighbor, ticks: during.length, toBridge };
}

export function verifySurfaces(lines, study) {
  assert(study.info.controls.includeOffscreen);
  return verifyPagePairs(lines, study, surfaceOrder(study.info.smoke), surfaceMetrics);
}

// Bracket the rate sweep with two performance samples. All seven panes
// have opened. Stop after settling, before decoding the first PNG.
export function rateProbe({ mode, streams, neighbor }, install) {
  const base = surfaceProbe(streams, mode, neighbor);
  let session, read, before, cost;
  return {
    ...base,
    async attach(page) {
      await page.evaluate(() => window.study.neighbors());
      await install?.(page);
      session = await page.context().newCDPSession(page);
      read = await chromeMetrics(session);
      before = await read();
    },
    async inspect(page, images) {
      const after = await read();
      await session.detach();
      assert.equal(before.NavigationStart, after.NavigationStart);
      cost = { start: (before.Timestamp - before.NavigationStart) * 1000, ...performanceWindow(before, after) };
      return base.inspect(page, images);
    },
    async results(page, ...args) {
      return { ...(await base.results(page, ...args)), cost };
    },
  };
}

export function rateMetrics(row, smoke = false) {
  assert(streamRates.includes(row.mode));
  const { cost } = row.observation;
  checkClock(cost);
  assert(cost.counters.thread > 0);
  const traffic = row.transport.background.filter(([name]) => name === "neighbors");
  assert(cost.start > 0 && cost.start <= traffic[0][4]);
  assert(cost.start + cost.elapsed >= traffic.at(-1)[5]);
  return { ...surfaceMetrics(row, smoke), thread: cost.counters.thread, elapsed: cost.elapsed };
}

export function verifyRates(lines, study) {
  assert(study.info.controls.includeOffscreen);
  return verifyPagePairs(lines, study, rateOrder(study.info.smoke), rateMetrics);
}
