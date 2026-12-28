// Vary WebGL2 surface placement independently of the host's message pattern.
// One control keeps an animation request pending without touching a terminal.
import assert from "node:assert/strict";
import { paneArms, verifyPagePairs } from "./frame-trace.mjs";
import { panePlan } from "./panes.mjs";
import { foregroundArrivals, sendPlan, streamMetrics, streamProbe } from "./pane-streams.mjs";
import { checkCapturedPanes } from "./verify.mjs";
import { schedule, seeds } from "./profiles.mjs";

export const surfaceModes = ["broadcast", "staggered", "on-demand", "continuous"];
export const surfacePairs = [...paneArms.map((arm) => [arm, arm]), ["vt", "offscreen"], ["offscreen", "vt"]];

export function surfaceOrder(smoke) {
  const orders = seeds.flatMap((seed) => {
    // Rotate the four browser conditions as well as the eight terminal pairs.
    const modes = schedule(~seed, surfaceModes);
    return schedule(seed, surfacePairs).map((pairs, i) => ({ pairs, modes: modes[i % modes.length] }));
  });
  return orders.slice(0, smoke ? 1 : orders.length).flatMap(({ pairs, modes }, block) =>
    modes.map((mode) => ({
      block,
      mode,
      arms: pairs.map(([id]) => id),
      neighbors: pairs.map(([, id]) => id),
    })),
  );
}

const cadence = (mode) => (mode === "staggered" ? "staggered" : "together");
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
  assert(surfaceModes.includes(mode));
  assert(surfacePairs.some(([front, side]) => arm === front && neighbor === side));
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
  return { ...stats, neighbor, ticks: during.length };
}

export function verifySurfaces(lines, study) {
  assert(study.info.controls.includeOffscreen);
  return verifyPagePairs(lines, study, surfaceOrder(study.info.smoke), surfaceMetrics);
}
