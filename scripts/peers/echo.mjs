// One printable cell per press, with no application-level marker or query
// in the timed path. A colored space makes its own position observable.
import assert from "node:assert/strict";
import { capture } from "./capture.mjs";
import { marker } from "./fixtures.mjs";
import { viewport } from "./manifest.mjs";
import { profileFor } from "./profiles.mjs";
import { echoPlan, rawTerminal } from "./pty.mjs";
import { serve } from "./server.mjs";

const now = () => performance.now();
const ms = (v) => Math.round(v * 1000) / 1000;
export async function echoTrial(browser, builds, arm, block, smoke = false) {
  const id = profileFor(arm);
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [],
    starts = [],
    sends = [],
    times = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 160));
  });
  let ready = false,
    client;
  const { pty, close } = rawTerminal("echo", (_, bytes) => {
    if (!ready) {
      if (Buffer.from(bytes).toString() !== "R") errors.push("Failed to enter raw mode");
      ready = true;
      return;
    }
    for (const b of bytes) {
      if (b !== 32 || !client) {
        errors.push("Expected an echoed space");
        return;
      }
      if (client.sendBinary(Buffer.from([b])) === 0) errors.push("Dropped echo");
      sends.push(now());
    }
  });
  const server = serve(id, builds[id], {
    open(ws) {
      client = ws;
    },
    message(_, key) {
      if (key !== " ") {
        errors.push("Unexpected input");
        return;
      }
      starts.push(now());
      pty.write(key);
    },
  });
  try {
    const groups = echoPlan(block, smoke);
    const n = groups.flatMap((g) => g.entries).length;
    const stop = await capture(page, n);
    await page.goto(server.url + "&proof");
    await page.waitForFunction(() => Boolean(window.study?.inspect), undefined, { timeout: 6000 });
    const end = now() + 4000;
    while (!ready || !client) {
      assert(now() < end);
      await Bun.sleep(5);
    }
    // Calibrate the cell pitch and clear the line before delivering input.
    client.sendBinary(Buffer.concat([Buffer.from("\x1b[?25l"), marker(0)]));
    await Bun.sleep(180);
    client.sendBinary(Buffer.from("\x1b[0m\x1b[20;1H\x1b[2K\x1b[48;2;0;240;64m"));
    await Bun.sleep(160);
    for (const group of groups) {
      const start = now() + 5;
      for (const { offset } of group.entries) {
        const left = start + offset - now();
        if (left > 0) await Bun.sleep(Math.ceil(left));
        const at = now();
        times.push({ at, late: ms(at - start - offset) });
        await page.keyboard.press("Space");
      }
      await Bun.sleep(150);
    }
    const { region, echoes, count, found, invalid } = await stop();
    const { keys, incoming, view, errors: issues } = await page.evaluate(() => window.study.finish());
    const cursor = await page.evaluate(() => {
      const { term } = window.study.inspect;
      if (!term.bridge) return [term.buffer.active.cursorX, term.buffer.active.cursorY];
      const c = term.bridge.getCursor();
      return [c.col, c.row];
    });
    assert.deepEqual(cursor, [n, 19]);
    assert.deepEqual(issues, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(server.requests.toSorted(), Object.keys(builds[id].files).sort());
    for (const list of [starts, sends, times, keys]) assert.equal(list.length, n);
    assert.equal(incoming.length, n + 2);
    assert(incoming.slice(2).every((r) => r[0] === 1));
    const base = times[0].at;
    const baseline = echoes.findLast((e) => e.at < base);
    assert(baseline && baseline.green === 0 && baseline.at > found.get(0).at, "No blank calibration frame");
    const images = echoes.filter((e) => e.at >= base).map((e) => ({ ...e, at: ms(e.at - base) }));
    const samples = times.map(({ at, late }, index) => {
      const e = keys[index];
      assert(e.trusted && e.key === " " && Number.isFinite(e.emitted));
      const first = images.find((image) => image.green > index);
      return {
        at: ms(at - base),
        late,
        start: ms(starts[index] - at),
        sent: ms(sends[index] - at),
        captured: first ? ms(first.at - ms(at - base)) : null,
        dispatch: ms(e.emitted - e.at),
      };
    });
    return {
      arm,
      view,
      cursor,
      calibration: found.get(0).hex,
      baseline: baseline.cells,
      region,
      frames: count,
      invalid,
      transport: {
        trustedKeys: keys.length,
        echoedSpaces: sends.length,
        bytes: incoming.slice(2).reduce((sum, event) => sum + event[0], 0),
      },
      images,
      samples,
    };
  } finally {
    await page.close();
    await server.close();
    await close();
  }
}
