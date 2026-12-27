// Follow up on missed command markers independently of the latency runs.
// An explicit surface copy can itself cause a redraw. Record the first
// screencast result before asking for a later image of the same terminal.
import assert from "node:assert/strict";
import { expectedVisibleHashes } from "../check-canvas-cells.mjs";
import { capture, scan } from "./capture.mjs";
import { connect, fixturesFor, plan } from "./pty.mjs";
import { viewport } from "./manifest.mjs";
import { profileFor, workloadNames } from "./profiles.mjs";
import { serve } from "./server.mjs";

const ms = (x) => Math.round(x * 1000) / 1000;
const now = () => performance.now();
const hashes = expectedVisibleHashes(false);
async function until(deadline) {
  while (now() < deadline) await Bun.sleep(Math.max(1, Math.ceil(deadline - now())));
}
export const inspectAfter = 125;
export const screenPlan = (block, smoke) =>
  plan(block, smoke).filter((g) => ["open", "warm", "quiet", ...workloadNames].includes(g.name));
export const modes = (block) => (block % 2 ? ["moving", "fixed"] : ["fixed", "moving"]);

function square(moving) {
  const item = document.createElement("div");
  item.style.cssText =
    "position:fixed;left:10px;bottom:10px;width:12px;height:12px;background:red;will-change:transform";
  document.body.append(item);
  if (moving)
    item.animate([{ transform: "translateX(0)" }, { transform: "translateX(500px)" }], {
      duration: 1000,
      iterations: Infinity,
      direction: "alternate",
      easing: "linear",
    });
}

export async function surfaceTrial(browser, builds, arm, block, mode, smoke) {
  const id = profileFor(arm);
  const groups = screenPlan(block, smoke);
  const fixtures = fixturesFor(groups);
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const bridge = await connect(groups, fixtures);
  const server = serve(id, builds[id], bridge.socket);
  try {
    const inspector = await page.context().newCDPSession(page);
    const stop = await capture(page);
    const copy = async () =>
      (
        await inspector.send("Page.captureScreenshot", {
          fromSurface: true,
          format: "png",
          captureBeyondViewport: false,
          optimizeForSpeed: true,
        })
      ).data;
    await page.goto(server.url);
    await bridge.complete(0);
    await Bun.sleep(250);
    await page.evaluate(square, mode === "moving");
    await page.evaluate(() => window.study.settle());
    const shots = [await copy()];
    const notes = [];
    const typed = [];
    for (const { name, entries } of groups.slice(1)) {
      const base = now() + 5;
      for (const { key, offset, id: serial } of entries) {
        typed.push(key);
        await until(base + offset);
        const at = now();
        await page.keyboard.press(key);
        if (!workloadNames.includes(name)) continue;
        await until(at + inspectAfter);
        const requested = now();
        shots.push(await copy());
        const completed = now();
        const checked = await page.evaluate(({ serial, name }) => window.study.state(serial, name), { serial, name });
        assert.equal(checked.screen, hashes[name]);
        notes.push({ serial, at, requested, completed, checked });
      }
      await bridge.complete(entries.at(-1).id);
      await Bun.sleep(100);
    }
    const { found, count, invalid } = await stop();
    await inspector.detach();
    const { keys, incoming, errors: issues, view } = await page.evaluate(() => window.study.finish());
    assert.deepEqual(errors, []);
    assert.deepEqual(issues, []);
    assert.deepEqual(server.requests.toSorted(), Object.keys(builds[id].files).sort());
    assert.deepEqual(
      keys.map((e) => e.key),
      typed,
    );
    assert(keys.every((e) => e.trusted && Number.isFinite(e.emitted)));
    const transport = bridge.finish(incoming);
    const { records, positions } = await page.evaluate(scan, { images: shots, region: null, trackSquare: true });
    const samples = notes.map(({ serial, at, requested, completed, checked }, i) => {
      const first = found.get(serial);
      return {
        serial,
        at: ms(at - notes[0].at),
        sent: ms(transport.completed[serial] - at),
        requested: ms(requested - at),
        completed: ms(completed - at),
        captured: first ? ms(first.at - at) : null,
        rgb: first?.hex ?? null,
        surface: records[i + 1]?.hex ?? null,
        position: positions[i + 1],
        screen: checked.screen,
        history: checked.history,
      };
    });
    return {
      arm,
      block,
      mode,
      view,
      frames: count,
      invalid,
      calibration: records[0]?.hex,
      trustedKeys: keys.length,
      bytes: fixtures.expected.reduce((sum, b) => sum + b.length, 0),
      packets: transport.packets,
      peak: transport.peak,
      samples,
    };
  } finally {
    await page.close();
    await server.close();
    await bridge.close();
  }
}
