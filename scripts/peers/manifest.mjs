import { hash } from "../benchmark-canvas.mjs";
import { packagePin } from "../benchmark-packages.mjs";
import { corpora, marker, packetSize, banner, report, update } from "./fixtures.mjs";
import { grid, visible } from "./profiles.mjs";

export const suites = ["chromium", "firefox", "webkit", "alternate", "program", "capture"];
export const session = (suite) => suite === "program" || suite === "capture";
export const engineFor = (suite) => (session(suite) || suite === "alternate" ? "chromium" : suite);
export const viewport = { width: 1000, height: 760 };
export const pins = ["vt118", "xterm", "webgl", "coder", "wterm", "wcore", "headless"];

export function manifest() {
  const inputs = {};
  for (const [name, chunks] of Object.entries(corpora())) {
    const data = Buffer.concat(chunks);
    inputs[name] = { bytes: data.length, sha256: hash(data), chunks: chunks.map((c) => c.length) };
  }
  return {
    schema: 1,
    packages: Object.fromEntries(pins.map((id) => [id, packagePin(id)])),
    viewport,
    grid,
    scrollback: 1000,
    dpr: 1,
    packetSize,
    inputs,
    report,
    banner: hash(banner),
    updates: hash(Array.from({ length: 256 }, (_, i) => update(i) + update(i, 10)).join("")),
    markers: hash(Buffer.concat(Array.from({ length: 256 }, (_, i) => marker(i)))),
  };
}
export const assetsOf = (builds) => Object.fromEntries(visible.map((id) => [id, builds[id].report]));
