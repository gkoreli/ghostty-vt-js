// Give every pane its own visible sequence. Inspect the same PNGs as the foreground after typing has stopped.
import assert from "node:assert/strict";
import { code, number, signature, update } from "./fixtures.mjs";
import { traceOrder, verifyPagePairs } from "./frame-trace.mjs";
import { panePlan } from "./panes.mjs";
import { checkCapturedPanes, verifyMarker } from "./verify.mjs";
import { viewport } from "./manifest.mjs";

export const cadences = ["together", "staggered"];
// Fixed rates use a common 1.4 s window, independent of the final key's phase.
export const streamRates = [30, 60, 120];
function planEvents(block, mode, smoke) {
  const fixed = streamRates.includes(mode);
  assert(fixed || cadences.includes(mode));
  const entries = panePlan(block, smoke).at(-1).entries;
  const events = [],
    last = [];
  // Keep the original 60/s marker encoding for the recorded cadence tests.
  // The rate test needs up to 168 unique markers on each of six panes.
  // Allocate 170 numbers per pane within the same 10-bit signature.
  const rate = fixed ? mode : 60;
  const duration = fixed ? (smoke ? 600 : 1400) : entries.at(-1).offset + 310;
  for (let tick = 0; (tick * 1000) / rate < duration; tick++) {
    assert(tick < (fixed ? 170 : 128));
    for (let slot = 0; slot < 6; slot++) {
      const pane = (block + slot) % 6;
      const id = (fixed ? pane * 170 + 1 : (pane + 1) * 128) + tick;
      const offset = -200 + ((tick + (mode === "staggered" ? slot / 6 : 0)) * 1000) / rate;
      events.push({ id, pane, offset });
      last[pane] = number(id);
    }
  }
  return { events, last };
}

function encodeUpdate({ id, pane }) {
  const stripe = "\x1b[10;1H" + signature(id, 3) + "\x1b[0m\x1b[K";
  return Buffer.concat([Buffer.from([0, pane]), Buffer.from(update(id, 9, stripe))]);
}

export function sendPlan(block, mode, smoke = false) {
  const plan = planEvents(block, mode, smoke);
  for (const e of plan.events) e.bytes = encodeUpdate(e);
  return plan;
}

// The two-byte routing prefix has fixed width. Only the ten-bit marker
// affects payload length. Measure each distinct marker with the real encoder
// once. Retain counts for verification, never the recorder's mutable bytes.
const lengths = [];
const byteCount = (event) => (lengths[event.id] ??= encodeUpdate(event).length);

// Runs in the test page after the screencast stops. Calibrate within each of the six host boxes
// in server.mjs. The 48 colored cells can differ in position and pitch across libraries.
async function readStripes({ images, regions, viewport }) {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rows = [];
  for (const png of images) {
    const raw = await window.createImageBitmap(new window.Blob([Uint8Array.fromBase64(png)], { type: "image/png" }));
    const { width: w, height: h } = raw;
    if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
      ctx.canvas.width = w;
      ctx.canvas.height = h;
    }
    ctx.drawImage(raw, 0, 0);
    raw.close();
    const pixels = ctx.getImageData(0, 0, w, h).data;
    const bit = (at) => {
      const r = pixels[at],
        g = pixels[at + 1],
        b = pixels[at + 2];
      return g > Math.max(r, b) + 80 ? 1 : g + 80 < Math.min(r, b) ? 0 : -1;
    };
    const locate = (index) => {
      const x0 = Math.floor(((index % 3) * 320 * w) / viewport.width);
      const y0 = Math.floor(((372 + Math.floor(index / 3) * 180) * h) / viewport.height);
      const width = Math.floor((315 * w) / viewport.width);
      const height = Math.floor((170 * h) / viewport.height);
      const lines = [];
      for (let y = y0; y < y0 + height; y++) {
        let left = w,
          right = 0,
          count = 0;
        for (let x = x0; x < x0 + width; x++) {
          if (bit(4 * (y * w + x)) < 0) continue;
          left = Math.min(left, x);
          right = x;
          count++;
        }
        if (count > 0.5 * width && count > 0.8 * (right - left)) lines.push({ left, right, y, w, h });
      }
      return lines.length >= 2 ? lines[Math.floor(lines.length / 2)] : null;
    };
    rows.push(
      regions.map((region, i) => {
        region ??= regions[i] = locate(i);
        if (!region) return null;
        if (region.w !== w || region.h !== h) throw Error("Pane capture dimensions changed");
        let word = 0,
          hex = "";
        for (let n = 0; n < 16; n++) {
          const x = region.left + Math.floor(((region.right - region.left + 1) * (n + 0.5)) / 16);
          const at = 4 * (region.y * w + x);
          const value = bit(at);
          if (value < 0) return null;
          word = word * 2 + value;
          hex += new Uint8Array(pixels.buffer, at, 3).toHex();
        }
        return [word, hex];
      }),
    );
  }
  return { rows, regions };
}

// Only the short sessions fit a complete foreground response in one message.
// Identify these by position at the bridge, independently of the page clock.
export function foregroundArrivals(bridge, incoming, fixtures) {
  const background = new Set(bridge.background.map((row) => row[4]));
  const arrivals = incoming.filter((_, i) => !background.has(i)).map(([bytes, at]) => [bytes, at]);
  assert.deepEqual(
    arrivals.map(([n]) => n),
    fixtures.expected.map((bytes) => bytes.length),
  );
  return arrivals;
}

export function streamProbe(streams) {
  let regions = Array(6).fill(null);
  const images = Array.from({ length: 6 }, () => []);
  const stamps = [];
  const invalid = Array(6).fill(0);
  return {
    search: "&addressed",
    streams,
    async inspect(page, frames) {
      for (let i = 0; i < frames.length; i += 30) {
        const imagesInBatch = frames.slice(i, i + 30);
        const result = await page.evaluate(readStripes, {
          images: imagesInBatch.map((frame) => frame.png),
          regions,
          viewport,
        });
        regions = result.regions;
        for (const [j, row] of result.rows.entries()) {
          stamps.push(imagesInBatch[j].at);
          for (const [index, marker] of row.entries()) {
            const seen = images[index];
            if (!marker) {
              if (seen.length) invalid[index]++;
              continue;
            }
            const [word, hex] = marker;
            const id = (word >> 3) & 1023;
            if (code(id) !== word) {
              invalid[index]++;
              continue;
            }
            if (id !== seen.at(-1)?.[1]) seen.push([i + j, id, hex]);
          }
        }
      }
    },
    results(_page, bridge, incoming, fixtures, { origin }) {
      const relative = (t) => Math.round((t - origin) * 1000) / 1000;
      const deadlines = bridge.background.filter(([name]) => name === "neighbors").map((row) => relative(row[5]));
      const arrivals = foregroundArrivals(bridge, incoming, fixtures);
      return { regions, images, invalid, stamps: stamps.map(relative), deadlines, arrivals };
    },
  };
}

export function streamMetrics(row, smoke = false, neighbors) {
  const streams = planEvents(row.block, row.mode, smoke);
  const expected = { lengths: streams.events.map(byteCount), last: streams.last };
  const inputs = checkCapturedPanes(row, smoke, expected, neighbors);
  const { images, regions, stamps, invalid, deadlines, arrivals } = row.observation;
  const traffic = row.transport.background.filter(([group]) => group === "neighbors");
  const keys = inputs.map(({ id }) => row.samples[id]);
  const delivery = inputs.map(({ id }) => arrivals[id][1] - row.samples[id].keyAt);
  const spacing = traffic.slice(1).map((message, i) => message[4] - traffic[i][4]);
  const visible = keys.map((sample) => sample.captured);
  const base = keys[0].at - keys[0].late - panePlan(row.block, smoke).at(-1).entries[0].offset;
  assert.equal(deadlines.length, traffic.length);
  const late = deadlines.map((deadline, i) => {
    assert(Math.abs(deadline - base - streams.events[i].offset) < 0.004, "Changed pane schedule");
    return traffic[i][2] - deadline;
  });
  assert.equal(stamps.length, row.capture.frames);
  assert(stamps.every((t, i) => Number.isFinite(t) && t >= (stamps[i - 1] ?? 0)));
  assert.equal(images.length, 6);
  assert.equal(regions.length, 6);
  assert.equal(invalid.length, 6);
  // A valid stripe copied from another pane must fail even if its tick is correct.
  const sentTo = Array.from({ length: 6 }, () => new Map());
  for (const [i, { pane, id }] of streams.events.entries()) sentTo[pane].set(id, traffic[i]);
  const delays = [],
    ages = [],
    counts = [];
  for (const [pane, seen] of images.entries()) {
    const { w, h, left, right, y } = regions[pane];
    const x0 = ((pane % 3) * 320 * w) / viewport.width,
      y0 = ((372 + Math.floor(pane / 3) * 180) * h) / viewport.height;
    assert(w === row.capture.region.w && h === row.capture.region.h);
    assert(left >= Math.floor(x0) && left < right && right < x0 + (315 * w) / viewport.width);
    assert(y >= Math.floor(y0) && y < y0 + (170 * h) / viewport.height);
    assert(Number.isSafeInteger(invalid[pane]) && invalid[pane] >= 0 && invalid[pane] + seen.length <= stamps.length);
    const issued = sentTo[pane];
    assert.equal(issued.size, streams.events.length / 6);
    const messages = [...issued.values()];
    const end = keys.at(-1);
    for (const [col, start, stop] of [
      [2, keys[0].at, end.at],
      [4, keys[0].keyAt, end.keyAt],
    ]) {
      assert(
        messages[0][col] < start &&
          messages.at(-1)[col] > stop &&
          messages.some((m) => m[col] > start && m[col] < stop),
      );
    }
    assert(seen.length > 0);
    for (const [i, [frame, id, hex]] of seen.entries()) {
      assert(Number.isSafeInteger(frame) && frame > (seen[i - 1]?.[0] ?? -1) && frame < stamps.length);
      assert(issued.has(id) && id > (seen[i - 1]?.[1] ?? -1));
      verifyMarker(hex, id);
      const sent = issued.get(id)[2];
      assert(stamps[frame] >= sent);
      delays.push(stamps[frame] - sent);
    }
    counts.push({ seen: seen.length, n: messages.length, final: number(seen.at(-1)[1]) === streams.last[pane] });
    for (const { at } of keys) {
      const image = seen.findLast(([frame]) => stamps[frame] <= at);
      ages.push(image ? at - issued.get(image[1])[2] : null);
    }
  }
  return { delivery, visible, counts, delays, ages, late, spacing, invalid: invalid.reduce((a, b) => a + b, 0) };
}

export const verifyStreams = (lines, study) =>
  verifyPagePairs(
    lines,
    study,
    traceOrder(study.info.smoke, cadences, study.info.controls.includeOffscreen),
    streamMetrics,
  );
