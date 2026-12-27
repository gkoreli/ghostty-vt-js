// A diagnosis within the same release. Independently vary the two
// renderer choices and the observer while keeping the PTY traffic.
import assert from "node:assert/strict";
import { plan } from "./pty.mjs";

export const scenes = ["auto/auto", "auto/canvas", "canvas/auto", "canvas/canvas"];
export const paneModes = scenes.flatMap((scene) => [scene + "/event", scene + "/capture"]);
export function panePlan(block, smoke) {
  let next = 0;
  return plan(block, smoke)
    .filter((g) => ["open", "warm", "quiet", "busy", "neighbors"].includes(g.name))
    .map(({ name, entries }) => ({ name, entries: entries.map((e) => ({ ...e, id: next++ })) }));
}

function install() {
  const { term } = window.study.inspect;
  const submitted = (window.submitted = []);
  term.onRender(({ start, end }) => {
    if (start > 19 || end < 19) return;
    const at = performance.now();
    const b = term.buffer.active;
    const line = b.getLine(b.length - 1);
    let label = "";
    for (let i = 65; i < 74; i++) label += line.getCell(i).getChars();
    if (/^DONE-\d{4}$/.test(label) && submitted.at(-1)?.label !== label) submitted.push({ label, at });
  });
}

export function observePanes(mode) {
  const [foreground, neighbors, endpoint] = mode.split("/");
  return {
    search: "&proof&foreground=" + foreground + "&neighbors=" + neighbors,
    capture: endpoint === "capture",
    install,
    async results(page, bridge, incoming, fixtures) {
      const events = await page.evaluate(() => window.submitted);
      const background = new Set(bridge.background.map((packet) => packet[4]));
      const messages = incoming.filter((_, i) => !background.has(i));
      // Every status fits one WebSocket message. Align arrivals and the
      // earliest event carrying each exact, freshly decoded status.
      assert.deepEqual(
        messages.map((message) => message[0]),
        fixtures.expected.map((b) => b.length),
      );
      return {
        mode,
        arrivals: messages.map(([, start, end]) => [start, end]),
        events: events.map(({ label, at }) => [label, Math.round(at * 1000) / 1000]),
      };
    },
  };
}
