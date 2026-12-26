// bun scripts/check-canvas-pixels.mjs <unpacked candidate> [chromium|firefox|webkit]
// Compare unchanged rendering against the released Canvas byte for byte.
// Deliberate fixes have independent expected pixels in check-appearance.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { artifact, canvasPage } from "./benchmark-canvas.mjs";
import { published } from "./benchmark-packages.mjs";

async function compare({ dpr, background }) {
  const { openCanvas, logBatch, burstCases, burstTail, visibleCells } = await import("./fixtures.js");
  if (window.devicePixelRatio !== dpr) throw Error("Unexpected DPR");
  const canvases = [];
  const draw = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const hashes = {};
  try {
    for (const id of ["release", "candidate"]) {
      const { term } = await openCanvas({ id, theme: { background } });
      canvases.push({ id, term, canvas: document.getElementById(id).querySelector("canvas") });
      await new Promise((done) => term.write("\x1b[?25l", done));
    }
    const cases = burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
    const rows = Array.from(
      { length: 20 },
      (_, i) =>
        "\x1b[" +
        (i + 1) +
        ";1H\x1b[48;2;23;34;45m漢字a\u0301 :: --> /tmp/24:01\x1b[4;1m---\x1b[7m  \x1b[0m  \x1b[44m\x1b[K\x1b[0m",
    );
    cases.mixed = [rows.join("")];
    cases.partial = ["\x1b[5;3H\x1b[42m A  B \x1b[0m\x1b[13;18H\x1b[K\x1b[18;7H🧑🏽‍💻"];
    let batch = 0;
    for (const [name, chunks] of Object.entries(cases)) {
      const burst = chunks.length > 1;
      const { tail, label } = burstTail(batch++);
      for (const { term } of canvases) {
        for (const chunk of chunks) term.write(chunk);
        await new Promise((done) => term.write(burst ? tail : "", done));
      }
      await draw();
      await draw();
      const images = canvases.map(({ canvas, term }) => {
        if (burst) visibleCells(term, label);
        return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      });
      const [a, b] = images;
      if (!a.width || !a.height || a.width !== b.width || a.height !== b.height) throw Error("Canvas bounds differ");
      const first = a.data.findIndex((value, i) => value !== b.data[i]);
      if (first !== -1)
        throw Error(
          JSON.stringify({
            name,
            dpr,
            background,
            x: Math.floor(first / 4) % a.width,
            y: Math.floor(first / 4 / a.width),
            channel: first % 4,
            release: a.data[first],
            candidate: b.data[first],
          }),
        );
      const digest = await window.crypto.subtle.digest("SHA-256", a.data);
      hashes[name] = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    if (new Set(Object.values(hashes)).size !== Object.keys(cases).length)
      throw Error("Unchanged canvas across distinct cases");
    return { width: canvases[0].canvas.width, height: canvases[0].canvas.height, hashes };
  } finally {
    for (const { term } of canvases) term.dispose();
  }
}
assert(process.argv.length === 3 || process.argv.length === 4, "Provide the unpacked candidate and optional browser");
const engine = process.argv[3] ?? "chromium";
const browsers = { chromium, firefox, webkit };
assert(Object.hasOwn(browsers, engine), "Use chromium, firefox or webkit");
const root = mkdtempSync(join(tmpdir(), "vt-pixels-"));
try {
  const name = "@gkoreli/ghostty-vt-js";
  const sets = [
    await artifact("release", await published(root, "vt117"), name, "1.17.0"),
    await artifact("candidate", resolve(process.argv[2]), name),
  ];
  assert.equal(sets[0].metadata.wasm, sets[1].metadata.wasm);
  const browser = await browsers[engine].launch({
    executablePath: process.env["PLAYWRIGHT_" + engine.toUpperCase() + "_EXECUTABLE"],
  });
  try {
    const comparisons = [];
    for (const dpr of [1, 1.25, 1.5, 2]) {
      for (const background of ["#102030", "rgba(16,32,48,0.35)"]) {
        const { page, errors } = await canvasPage(browser, sets, false, dpr);
        try {
          const result = await page.evaluate(compare, { dpr, background });
          assert.deepEqual(errors, []);
          comparisons.push({ dpr, background, ...result });
        } finally {
          await page.close();
        }
      }
    }
    console.log(
      JSON.stringify({ [engine]: browser.version(), artifacts: sets.map((s) => s.metadata), comparisons }, null, 2),
    );
  } finally {
    await browser.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
