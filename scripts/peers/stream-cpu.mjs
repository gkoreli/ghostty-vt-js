// Paired CPU control. Co-resident terminals share a renderer main thread, but each application
// has its own document, stylesheet, browser globals, socket and seven visible panes.
import assert from "node:assert/strict";
import { update } from "./fixtures.mjs";
import { checkProbeHeader, traced } from "./frame-trace.mjs";
import { viewport } from "./manifest.mjs";
import { schedule, seeds } from "./profiles.mjs";
import { serveTogether } from "./server.mjs";
import { chromeMetrics, measureStream, performanceWindow } from "./trial.mjs";
import { checkClock, view } from "./verify.mjs";

const ready = Buffer.from("\x1b[?25lReady");
const passLength = 156;
// Whole multiples of 24 keep every progress bar and message size identical on the return visit.
// Distinct sequence numbers keep an old final screen from passing the next check.
const passes = [0, 168].map((base) =>
  Array.from({ length: passLength }, (_, i) => Buffer.from("\0" + update(base + i, 10))),
);
const last = ["0155", "0323"];

export function cpuOrder(smoke = false, includeOffscreen = false) {
  const choices = [...seeds, ...seeds.map((s) => ~s)].flatMap((s) => schedule(s, traced));
  // Preserve the same 2 × 2 display and WebGL context budget. Run the two
  // VT.js configurations in separate browsers, reversing their order by block.
  return choices.slice(0, smoke ? 1 : choices.length).flatMap((order, block) => {
    const modes = includeOffscreen ? ["vt", "offscreen"] : ["vt"];
    if (block % 2) modes.reverse();
    return modes.map((mode) => {
      const arm = (id) => (id === "vt" ? mode : id);
      return {
        block,
        arms: choices[(block + 3) % choices.length].map(arm),
        visits: [...order, ...order.toReversed()].map(arm),
      };
    });
  });
}

// The container's main thread must be able to synchronously inspect all four documents.
// A different origin, a hidden frame or an overlapping host invalidates the control.
function positions() {
  document.body.focus({ preventScroll: true });
  return Array.from(document.querySelectorAll("iframe"), (element) => {
    const child = element.contentWindow,
      box = element.getBoundingClientRect();
    return [
      element.name,
      box.left,
      box.top,
      child.innerWidth,
      child.innerHeight,
      child.document.hidden,
      Boolean(child.study),
      child.document.hasFocus(),
    ];
  });
}

async function quiet(read) {
  const begin = await read();
  await Bun.sleep(2000);
  return performanceWindow(begin, await read());
}

export async function cpuTrial(browser, builds, order) {
  const { arms, block, visits } = order;
  const failures = [],
    sockets = new Map();
  const desk = serveTogether(
    arms,
    builds,
    {
      open(ws) {
        if (sockets.has(ws.data) || ws.sendBinary(ready) === 0) failures.push("Unexpected connection");
        sockets.set(ws.data, ws);
      },
      message() {
        failures.push("Unsolicited input");
      },
    },
    viewport,
  );
  const page = await browser.newPage({
    viewport: { width: 2 * viewport.width, height: 2 * viewport.height },
    deviceScaleFactor: 1,
  });
  page.on("pageerror", (err) => failures.push(err.message));
  page.on("console", (m) => {
    if (m.type() === "error") failures.push(m.text());
  });
  const start = new Date().toISOString();
  try {
    await page.goto(desk.url);
    for (const name of arms) {
      const frame = page.frame({ name });
      await frame.waitForFunction(() => Boolean(window.study), undefined, { timeout: 10000 });
      await frame.evaluate(() => window.study.neighbors());
    }
    assert.equal(sockets.size, arms.length);
    const boxes = await page.evaluate(positions);
    const cdp = await page.context().newCDPSession(page);
    const read = await chromeMetrics(cdp);
    const before = await quiet(read);
    const windows = [];
    for (const [index, arm] of visits.entries()) {
      const frame = page.frame({ name: arm });
      const pass = Number(index >= arms.length);
      const socket = sockets.get(arm);
      const packets = passes[pass];
      const sent = [];
      const base = performance.now();
      const cost = await measureStream(frame, read, (i) => {
        sent.push(Math.round((performance.now() - base) * 1000) / 1000);
        if (socket.sendBinary(packets[i]) === 0) throw Error("Missed streaming packet");
      });
      const { incoming, errors, keys, view, panes } = await frame.evaluate(() => window.study.finish());
      assert.deepEqual([errors, keys], [[], []]);
      assert.equal(incoming[0][0], ready.length);
      assert.equal(incoming.length, cost.messages);
      const receipts = incoming.slice(-passLength).map(([bytes, at, , multi]) => {
        assert.equal(multi, 1);
        return [bytes, at];
      });
      windows.push({ arm, pass, cost, view, panes, sent, receipts });
    }
    const after = await quiet(read);
    await cdp.detach();
    assert.deepEqual(await page.evaluate(positions), boxes);
    for (const arm of arms) {
      const state = await page.frame({ name: arm }).evaluate(() => window.study.finish());
      assert.deepEqual([state.errors, state.keys], [[], []]);
      assert.equal(state.incoming.length, 1 + 2 * passLength);
      assert.deepEqual(
        state.panes.map((p) => p.first),
        Array(6).fill(last[1]),
      );
      assert.deepEqual(desk.pages.get(arm).requests.toSorted(), Object.keys(builds[arm].files).sort());
    }
    assert.deepEqual(failures, []);
    return { start, block, boxes, before, after, windows };
  } catch (error) {
    if (failures.length) console.error(failures);
    throw error;
  } finally {
    await page.close();
    await desk.close();
  }
}

function ordered(values) {
  assert(values.every((t, i) => Number.isFinite(t) && t >= (values[i - 1] ?? 0)));
}

export function checkCpuBlock(page, order) {
  const { block, visits, arms } = order;
  assert.equal(page.block, block);
  assert.deepEqual(
    page.boxes,
    arms.map((name, i) => [
      name,
      (i % 2) * viewport.width,
      Math.floor(i / 2) * viewport.height,
      viewport.width,
      viewport.height,
      false,
      true,
      false,
    ]),
  );
  for (const idle of [page.before, page.after]) {
    assert(idle.elapsed > 0 && idle.tasks >= 0);
    assert(idle.counters);
  }
  assert.equal(page.windows.length, visits.length);
  for (const [i, window] of page.windows.entries()) {
    const { arm, pass, cost, panes, sent, receipts } = window;
    assert.equal(arm, visits[i]);
    assert.equal(pass, Number(i >= arms.length));
    view(window.view, arm);
    assert.equal(panes.length, 6);
    for (const pane of panes) {
      view(pane, arm, true);
      assert.equal(pane.first, last[pass]);
    }
    assert(cost.counters);
    checkClock(cost);
    assert.deepEqual(
      cost.delivery.receipts.map(([length, start]) => [length, start]),
      receipts.slice(-120),
    );
    assert.equal(cost.messages, 1 + (pass + 1) * passLength);
    assert.deepEqual(cost.panes, Array(6).fill(last[pass]));
    assert(cost.gaps.length > 0 && cost.gaps.every((n) => Number.isFinite(n) && n >= 0));
    assert.equal(sent.length, passLength);
    ordered(sent);
    assert.deepEqual(
      receipts.map(([bytes]) => bytes),
      passes[pass].map((p) => p.length),
    );
    ordered(receipts.map(([, time]) => time));
  }
}

export function verifyCpu(lines, study) {
  const [header, ...pages] = lines;
  const order = cpuOrder(study.info.smoke, study.info.controls.includeOffscreen);
  checkProbeHeader(header, study, [...new Set(order.flatMap((s) => s.arms))]);
  assert.equal(pages.length, order.length);
  let at = 0;
  for (const [i, page] of pages.entries()) {
    assert(Date.parse(page.start) >= at);
    at = Date.parse(page.start);
    checkCpuBlock(page, order[i]);
  }
  return pages;
}
