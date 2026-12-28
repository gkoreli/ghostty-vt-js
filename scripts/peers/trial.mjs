import assert from "node:assert/strict";
import { capture } from "./capture.mjs";
import { connect } from "./pty.mjs";
import { serve } from "./server.mjs";
import { profileFor } from "./profiles.mjs";
import { viewport } from "./manifest.mjs";
import { expectedVisibleHashes } from "../check-canvas-cells.mjs";

const hashes = expectedVisibleHashes(false);
const now = () => performance.now();
const ms = (x) => Math.round(x * 1000) / 1000;

async function until(at) {
  const left = at - now();
  if (left > 0) await Bun.sleep(Math.ceil(left));
}
function listen(page) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 200));
  });
  return errors;
}
async function handleInputs(group, base, page, pty, times) {
  for (const { id, offset, key } of group.entries) {
    await until(base + offset);
    const at = now();
    times[id] = { at, late: ms(at - base - offset) };
    if (key === "m") pty.pulse();
    else await page.keyboard.press(key);
  }
}
async function load(group, base, pty, streams) {
  if (group.name === "neighbors" && streams) {
    for (const [i, { offset }] of streams.events.entries()) {
      await until(base + offset);
      pty.load(group.name, i, base + offset);
    }
    return;
  }
  const untilMs = group.entries.at(-1).offset + 110;
  for (let i = 0; (i * 1000) / 60 < untilMs + 200; i++) {
    await until(base - 200 + (i * 1000) / 60);
    pty.load(group.name, i);
  }
}

// TaskDuration uses elapsed time by default. The two CPU clocks come from the same
// two snapshots. Chromium can return zero when a platform clock is unavailable.
export function performanceWindow(before, after) {
  const delta = (key) => after[key] - before[key];
  const duration = (key) => ms(delta(key) * 1000);
  const cpu = (key) => (delta(key) > 0 ? duration(key) : null);
  return {
    elapsed: duration("Timestamp"),
    tasks: duration("TaskDuration"),
    counters: {
      thread: cpu("ThreadTime"),
      process: cpu("ProcessTime"),
      scripts: duration("ScriptDuration"),
      layouts: delta("LayoutCount"),
      restyles: delta("RecalcStyleCount"),
    },
  };
}

export async function chromeMetrics(cdp) {
  await cdp.send("Performance.enable");
  return async () =>
    Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
}

// Separate, post-latency window. Never treat animation callbacks as images.
export async function measureStream(page, read, send) {
  const warm = now();
  for (let i = 0; i < 36; i++) {
    await until(warm + (i * 1000) / 60);
    send(i);
  }
  await page.evaluate(() => window.study.startMonitor());
  const before = await read();
  const start = now();
  for (let i = 0; i < 120; i++) {
    await until(start + (i * 1000) / 60);
    send(i + 36);
  }
  await until(start + 2000);
  const after = await read();
  const { stamps, panes, messages, errors, offset, receipts } = await page.evaluate(() => window.study.endMonitor());
  assert.deepEqual(errors, []);
  assert.equal(before.NavigationStart, after.NavigationStart);
  // Timestamp and NavigationStart use the same monotonic clock. Keep the local start,
  // so that a message delivered after sampling remains visible in the replay.
  const startInPage = ms((before.Timestamp - before.NavigationStart) * 1000 - offset);
  assert(Number.isFinite(startInPage) && startInPage > 0);
  return {
    ...performanceWindow(before, after),
    delivery: { start: startInPage, receipts },
    gaps: stamps.slice(1).map((v, i) => ms(v - stamps[i])),
    panes,
    messages,
  };
}

async function streamingCost(page, pty, packets) {
  const cdp = await page.context().newCDPSession(page);
  const read = await chromeMetrics(cdp);
  const cost = await measureStream(page, read, pty.stream);
  const { panes, messages } = cost;
  assert.deepEqual(panes, Array(6).fill("0155"));
  assert.equal(messages, packets + 156);
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize, backingStorageSize } = await cdp.send("Runtime.getHeapUsage");
  await cdp.detach();
  return {
    ...cost,
    usedSize,
    backingStorageSize,
    messages: 156,
  };
}
export async function pathTrial(browser, builds, arm, groups, fixtures, probe) {
  const id = profileFor(arm);
  const build = builds[id];
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = listen(page);
  const pty = await connect(groups, fixtures);
  const server = serve(id, build, pty.socket);
  try {
    if (probe?.prepare) await probe.prepare(page);
    const stop = fixtures.ask || probe?.capture === false ? null : await capture(page);
    let side;
    const times = [];
    const checks = [];
    for (const group of groups) {
      const { name, entries } = group;
      const last = entries.at(-1).id;
      if (name === "open") {
        times[0] = { at: now(), late: 0 };
        await page.goto(server.url + (fixtures.ask ? "&query" : "") + (probe?.search ?? ""), { waitUntil: "load" });
        await pty.complete(0);
        await Bun.sleep(250);
        if (probe?.install) await page.evaluate(probe.install);
      } else {
        if (name === "neighbors") {
          if (probe?.beforeNeighbors) await probe.beforeNeighbors(page);
          if (probe?.attach) side = await probe.attach(page, id, build);
          else await page.evaluate(() => window.study.neighbors());
        }
        const busy = name === "busy" || name === "neighbors";
        const base = now() + (busy ? 201 : 5);
        await Promise.all([
          handleInputs(group, base, page, pty, times),
          busy ? load(group, base, side ?? pty, probe?.streams) : undefined,
        ]);
        await pty.complete(last);
        await Bun.sleep(100);
      }
      const checked = await page.evaluate(({ last, name }) => window.study.state(last, name), { last, name });
      if (checked.screen) assert.equal(checked.screen, hashes[name], id + " " + name + " visible screen differs");
      checks.push(checked);
    }
    const captureResult = stop ? await stop(probe?.inspect) : null;
    const { keys, incoming, errors: issues, view, panes } = await page.evaluate(() => window.study.finish());
    assert.deepEqual(errors, []);
    assert.deepEqual(issues, []);
    assert.deepEqual(server.requests.toSorted(), Object.keys(build.files).sort());
    const bridge = pty.finish(incoming);
    if (side) await side.finish(bridge, panes, incoming);
    const observation = probe
      ? await probe.results(page, bridge, incoming, fixtures, { origin: times[0].at, images: captureResult?.found })
      : undefined;
    const unmatched = [];
    let firstKey = 0;
    for (const { name, entries } of groups) {
      if (entries[0].key === "!" || entries[0].key === "m") continue;
      if (name === "busy" || name === "neighbors") {
        const traffic = bridge.background.filter(([group]) => group === name);
        const onPage = traffic.map((packet) => incoming[packet[4]][1]);
        const onHost = traffic.map((packet) => packet[2]);
        const spans = (stamps, start, end) =>
          stamps[0] < start && stamps.at(-1) > end && stamps.some((at) => at > start && at < end);
        if (
          !spans(onPage, keys[firstKey].at, keys[firstKey + entries.length - 1].at) ||
          !spans(onHost, times[entries[0].id].at, times[entries.at(-1).id].at)
        )
          unmatched.push(name);
      }
      firstKey += entries.length;
    }
    for (const name of ["busy", "neighbors"]) {
      const last = bridge.background.filter((row) => row[0] === name).at(-1)[1];
      const updates = name === "busy" ? [checks[groups.findIndex((g) => g.name === name)]] : panes;
      for (const [i, pane] of updates.entries()) {
        const expected = name === "neighbors" ? probe?.streams?.last[i] : undefined;
        assert.equal(pane.first, expected ?? String(last).padStart(4, "0"));
      }
    }
    let pressed = 0;
    const samples = [];
    for (const group of groups)
      for (const { id: serial, key } of group.entries) {
        const { at, late } = times[serial];
        const typed = key !== "!" && key !== "m";
        const event = typed ? keys[pressed++] : null;
        if (typed) assert(event.trusted && event.key === key && Number.isFinite(event.emitted));
        const pixel = captureResult?.found.get(serial);
        samples.push({
          at: ms(at - times[0].at),
          keyAt: typed ? ms(event.at) : null,
          late,
          dispatch: typed ? ms(event.emitted - event.at) : null,
          start: ms(bridge.started[serial] - at),
          output: ms(bridge.arrivals[serial] - at),
          sent: ms(bridge.completed[serial] - at),
          ...(fixtures.ask
            ? {
                answer: bridge.answers[serial],
                reply: ms(bridge.responses[serial] - at),
                ack: ms(bridge.acknowledgements[serial] - at),
              }
            : { captured: pixel ? ms(pixel.at - at) : null, rgb: pixel?.hex ?? null }),
        });
      }
    assert.equal(pressed, keys.length);
    // Chrome DevTools counters are available on Chromium only. Keep this
    // separate window outside the common three-browser latency test.
    const cost =
      fixtures.ask && browser.browserType().name() === "chromium"
        ? await streamingCost(page, pty, bridge.packets)
        : undefined;
    assert.deepEqual(errors, []);
    return {
      arm,
      view,
      panes,
      checks,
      samples,
      ...(unmatched.length ? { unmatched } : {}),
      observation,
      cost,
      transport: {
        bytes: fixtures.expected.reduce((sum, bytes) => sum + bytes.length, 0),
        verifiedResponses: bridge.acknowledgements.length,
        trustedKeys: keys.length,
        packets: bridge.packets,
        peak: bridge.peak,
        background: bridge.background.map(([name, i, at, len, packet]) => {
          const [bytes, began, returned, multi] = incoming[packet];
          assert.equal(multi, Number(name === "neighbors"));
          assert.equal(bytes, len);
          return [name, i, ms(at - times[0].at), len, began, returned];
        }),
      },
      ...(captureResult
        ? { capture: { region: captureResult.region, frames: captureResult.count, invalid: captureResult.invalid } }
        : {}),
    };
  } catch (e) {
    if (errors.length) console.error(errors);
    throw e;
  } finally {
    await page.close();
    await probe?.close?.();
    await server.close();
    await pty.close();
  }
}

export async function directTrial(browser, builds, arm, block, small = false, alternate = false) {
  const id = profileFor(arm);
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = listen(page);
  const server = serve(id, builds[id]);
  try {
    await page.goto(server.url);
    await page.waitForFunction(() => Boolean(window.study), undefined, { timeout: 8000 });
    const result = await page.evaluate((args) => window.study.direct(args), { block, small, alternate });
    assert.deepEqual(result.screens, hashes);
    assert.deepEqual(errors, []);
    assert.deepEqual(server.requests.toSorted(), Object.keys(builds[id].files).sort());
    return { arm, ...result };
  } catch (e) {
    if (errors.length) console.error(errors);
    throw e;
  } finally {
    await page.close();
    await server.close();
  }
}
