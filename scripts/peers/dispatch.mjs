// The real application forwards an onData reply through its WebSocket.
// Observe that call only during this untimed control, without changing a
// library, attaching another listener, or asking for a completion callback.
import assert from "node:assert/strict";
import { report } from "./fixtures.mjs";
import { viewport } from "./manifest.mjs";
import { serve } from "./server.mjs";

export const variants = ["idle", "afterKey", "idleSplit", "afterKeySplit"];
export function dispatchPlan() {
  // For each pair of rounds reverse the order. Use the same cursor, marker
  // and data for all conditions. Each transaction starts on a blank screen.
  return Array.from({ length: 8 }, (_, i) => {
    const index = (i >> 1) % variants.length;
    const shifted = variants.slice(index).concat(variants.slice(0, index));
    return i % 2 ? shifted.reverse() : shifted;
  }).flat();
}

function observeSocket() {
  const send = WebSocket.prototype.send;
  window.outbound = [];
  WebSocket.prototype.send = function (data) {
    const result = send.call(this, data);
    window.outbound.push(data);
    return result;
  };
}

async function writeAndCheck(split) {
  const { marker, report } = await import("/peers/fixtures.mjs");
  const { term } = window.study.inspect;
  const payload = marker(17, true);
  const offset = payload.length - 4;
  const before = window.outbound.length;
  if (split) {
    term.write(payload.subarray(0, offset));
    term.write(payload.subarray(offset));
  } else term.write(payload);
  const inline = window.outbound.length > before;
  await window.study.state(17, "dispatch");
  const emitted = window.outbound.slice(before);
  if (emitted.length !== 1 || emitted[0] !== report) throw Error("Missing or unexpected cursor response");
  return inline;
}

export async function dispatchProbe(browser, id, build) {
  const errors = [],
    received = [],
    expected = [];
  const server = serve(id, build, {
    message(_, s) {
      received.push(s);
    },
  });
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.addInitScript(observeSocket);
    await page.goto(server.url + "&query&proof");
    await page.waitForFunction(() => Boolean(window.study?.inspect), undefined, { timeout: 6000 });
    const observations = [];
    for (const kind of dispatchPlan()) {
      await page.evaluate(async () => {
        const { term, row } = window.study.inspect;
        term.write("\x1b[2J\x1b[H");
        await window.study.settle();
        if (row(19).join("").trim()) throw Error("Stale marker");
      });
      if (kind.startsWith("afterKey")) {
        await page.keyboard.press("a");
        expected.push("a");
      }
      const inline = await page.evaluate(writeAndCheck, kind.endsWith("Split"));
      observations.push({ kind, inline });
      expected.push(report);
    }
    const { keys, view, errors: issues } = await page.evaluate(() => window.study.finish());
    assert.deepEqual(errors, []);
    assert.deepEqual(issues, []);
    assert.deepEqual(received, expected);
    assert.deepEqual(await page.evaluate(() => window.outbound), expected);
    for (const e of keys) assert(e.trusted && e.key === "a" && Number.isFinite(e.emitted));
    assert.equal(keys.length, expected.length - observations.length);
    assert.deepEqual(server.requests.toSorted(), Object.keys(build.files).sort());
    return { id, view, observations, trustedKeys: keys.length, forwarded: received };
  } finally {
    await page.close();
    await server.close();
  }
}
