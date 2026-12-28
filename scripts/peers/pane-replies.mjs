// Keyboard input to outgoing cursor report on a single browser clock. Use a separate
// session so the main comparison never instruments WebSocket.send or terminal.write.
import assert from "node:assert/strict";
import { traceOrder, verifyPagePairs } from "./frame-trace.mjs";
import { checkProgramPanes } from "./verify.mjs";
import { expectedReply } from "./fixtures.mjs";
import { browsers } from "./manifest.mjs";

// This runs only inside the isolated synthetic terminal page before the socket opens.
function watchSends() {
  const log = (window.paneSends = []);
  const send = window.WebSocket.prototype.send;
  window.WebSocket.prototype.send = function (data) {
    const at = window.performance.now();
    const result = send.call(this, data);
    log.push([data, Math.round(at * 1000) / 1000]);
    return result;
  };
}

export function replyProbe() {
  return {
    prepare: (page) => page.addInitScript(watchSends),
    async results(page, bridge, incoming) {
      const background = new Set(bridge.background.map((packet) => packet[4]));
      const arrivals = incoming.filter((_, i) => !background.has(i));
      const sends = await page.evaluate(() => window.paneSends);
      return { arrivals, sends };
    },
  };
}

export function replyMetrics(row, smoke = false) {
  const groups = checkProgramPanes(row, smoke);
  const { arrivals, sends } = row.observation;
  const keys = [],
    reports = [];
  let previous = 0;
  for (const [data, at] of sends) {
    assert(Number.isFinite(at) && at >= previous);
    if (data === "a") keys.push(at);
    else {
      assert.equal(data, expectedReply(reports.length));
      reports.push(at);
    }
    previous = at;
  }
  // The program emits its opening banner without a key. All other responses use one
  // trusted letter and one foreground message. A reply can precede the return from write.
  assert.equal(keys.length, row.samples.length - 1);
  assert.equal(reports.length, row.samples.length);
  let overrun = 0;
  const stages = row.samples.map(({ keyAt, dispatch, ack, start, output, reply }, id) => {
    const [, begin, end, multi] = arrivals[id];
    assert.equal(multi, 0);
    assert(Number.isFinite(end) && end >= begin && end <= (arrivals[id + 1]?.[1] ?? Infinity));
    const answer = reports[id];
    assert(answer >= begin);
    if (!id) return null;
    const key = keys[id - 1];
    // Same page clock. keyAt and dispatch were rounded independently to microseconds.
    assert(key >= keyAt + dispatch - 0.002 && key <= begin);
    // The controller measures enclosing intervals on a different clock. Report the
    // largest discrepancy. The browser is free to reduce resolution and add jitter.
    // Start at output, before sendBinary. Its return can come after the message is on the wire.
    overrun = Math.max(overrun, answer - begin - (reply - output), answer - keyAt - ack, key - keyAt - start);
    return {
      input: key - keyAt,
      trip: begin - key,
      report: answer - begin,
      total: answer - keyAt,
      // These observations share a page clock. A tie may reflect rounding,
      // so keep it distinct from a report sent before write returned.
      call: end - begin,
      fromReturn: answer - end,
    };
  });
  return {
    matched: !row.unmatched?.includes("neighbors"),
    overrun,
    stages: groups.find((g) => g.name === "neighbors").entries.map(({ id }) => stages[id]),
  };
}

export function verifyReplyPaths(lines, study, engine) {
  assert(browsers.includes(engine));
  return verifyPagePairs(
    lines,
    study,
    traceOrder(study.info.smoke, [engine], study.info.controls.includeOffscreen),
    replyMetrics,
    engine,
  );
}
