// Hold the document layout, two WebSockets and addresses of all six streams constant.
// Check where Chrome ran each document using trace marks, never by assuming a process per site.
import assert from "node:assert/strict";
import { serve } from "./server.mjs";
import { readTrace, traceOrder, verifyPagePairs } from "./frame-trace.mjs";
import { streamMetrics, streamProbe } from "./pane-streams.mjs";
import { viewport } from "./manifest.mjs";

export const sites = ["same-site", "cross-site"];

function environment() {
  return [window.devicePixelRatio, window.crossOriginIsolated, document.hidden];
}

async function mark(page, frame) {
  await Promise.all([
    page.evaluate(() => {
      performance.mark("terminal-host");
    }),
    frame.evaluate(() => {
      performance.mark("terminal-side");
    }),
  ]);
}

async function placement(session) {
  const events = await readTrace(session);
  const pair = (name) => {
    const rows = events.filter((e) => e.name === name).map((e) => [e.pid, e.tid]);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], rows[1], "A document moved between samples");
    return rows[0];
  };
  const host = pair("terminal-host"),
    side = pair("terminal-side");
  const sameProcess = host[0] === side[0];
  return { sameProcess, sameThread: sameProcess && host[1] === side[1] };
}

export function hostProbe(streams, mode) {
  const probe = streamProbe(streams);
  let server, fact;
  return {
    ...probe,
    search: probe.search + "&proof",
    async attach(page, id, build) {
      const sent = [];
      const errors = [];
      let socket,
        peak = 0;
      server = serve(
        id,
        build,
        {
          open(ws) {
            if (socket) errors.push("Unexpected second socket");
            socket = ws;
          },
          message() {
            errors.push("Unexpected input from a neighbor");
          },
        },
        { localhost: mode === "cross-site", embedder: new URL(page.url()).origin },
      );
      const origin = await page.evaluate(
        ({ src, width, height }) => {
          const side = document.createElement("iframe");
          side.name = "neighbors";
          side.src = src;
          side.allow = "cross-origin-isolated";
          side.style.cssText =
            "position:absolute;left:0;top:372px;border:0;width:" + width + "px;height:" + (height - 372) + "px";
          document.body.append(side);
          return performance.timeOrigin;
        },
        { src: server.url + "&side&addressed", ...viewport },
      );
      const element = await page.locator('iframe[name="neighbors"]').elementHandle();
      const frame = await element.contentFrame();
      assert(frame, "Neighbor document has no frame");
      await frame.waitForFunction(() => Boolean(window.study), undefined, { timeout: 10000 });
      await frame.evaluate(() => window.study.neighbors());
      // Like the one-document fixture, return focus to the foreground after all six opens.
      await page.evaluate(async () => {
        window.study.inspect.term.focus();
        await window.study.settle();
      });
      assert(socket);
      const offset = (await frame.evaluate(() => performance.timeOrigin)) - origin;
      assert(await frame.evaluate(() => !document.hidden && !document.hasFocus()));
      assert(await page.evaluate(() => document.hasFocus() && document.activeElement.tagName !== "IFRAME"));
      const documents = [await page.evaluate(environment), await frame.evaluate(environment)];
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Tracing.start", {
        transferMode: "ReturnAsStream",
        streamFormat: "json",
        streamCompression: "gzip",
        traceConfig: {
          recordMode: "recordContinuously",
          includedCategories: ["blink.user_timing"],
          excludedCategories: ["*"],
        },
      });
      await mark(page, frame);
      return {
        load(name, i, deadline) {
          const { bytes } = streams.events[i];
          sent.push([name, i, performance.now(), bytes.length, deadline]);
          if (socket.sendBinary(bytes) === 0) throw Error("Dropped output in side frame");
          peak = Math.max(peak, socket.getBufferedAmount());
        },
        async finish(bridge, panes, incoming) {
          await mark(page, frame);
          const where = await placement(cdp);
          const side = await frame.evaluate(() => window.study.finish());
          assert.deepEqual(server.requests.toSorted(), Object.keys(build.files).sort());
          assert.deepEqual([errors, side.keys, side.errors, panes], [[], [], [], []]);
          assert.equal(side.incoming.length, streams.events.length);
          assert.equal(sent.length, streams.events.length);
          // Each socket is FIFO. Preserve their separate receipt clocks while numbering packets
          // for the common image and delivery checks. No ordering across sockets is assumed.
          assert.deepEqual([await page.evaluate(environment), await frame.evaluate(environment)], documents);
          fact = { ...where, documents };
          panes.push(...side.panes);
          bridge.peak = Math.max(peak, bridge.peak);
          for (const [name, i, at, length, deadline] of sent) {
            const [n, start, end, multi] = side.incoming[i];
            assert.equal(n, length);
            assert.equal(multi, 1);
            bridge.background.push([name, i, at, length, bridge.packets++, deadline]);
            const shift = (t) => Math.round((t + offset) * 1000) / 1000;
            incoming.push([n, shift(start), shift(end), multi]);
          }
        },
      };
    },
    results(...args) {
      return { ...probe.results(...args), ...fact };
    },
    close() {
      return server?.close();
    },
  };
}

export function hostMetrics(row, smoke = false) {
  const { sameThread, sameProcess } = row.observation;
  assert(sites.includes(row.mode));
  assert.equal(sameProcess, row.mode === "same-site");
  assert.equal(sameThread, sameProcess);
  assert.deepEqual(row.observation.documents, [
    [1, true, false],
    [1, true, false],
  ]);
  return streamMetrics({ ...row, mode: "together" }, smoke);
}

export const verifyHosts = (lines, study) =>
  verifyPagePairs(lines, study, traceOrder(study.info.smoke, sites, study.info.controls.includeOffscreen), hostMetrics);
