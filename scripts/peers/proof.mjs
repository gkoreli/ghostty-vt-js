// Untimed intermediate-state audit. Keep the per-write barrier and forced
// screenshots out of the latency recordings.
import assert from "node:assert/strict";
import { hash } from "../benchmark-canvas.mjs";
import { scan } from "./capture.mjs";
import { code } from "./fixtures.mjs";
import { viewport } from "./manifest.mjs";
import { serve } from "./server.mjs";

export const checkpoints = { plain: 32, styled: 32, unicode: 32, redraw: 512 };
export function expectedRows() {
  const result = {};
  for (const [name, n] of Object.entries(checkpoints)) {
    const pages = Array.from({ length: n }, (_, index) => {
      const block = index + 1;
      return Array.from({ length: 20 }, (_, y) => {
        const i = block * 512 - 20 + y;
        if (name === "plain")
          return y === 19
            ? "BATCH_" + block
            : "status transfer complete for queued terminal output #" + block + ":" + (493 + y);
        if (name === "styled") return "WARN " + i + " pass pass pass pass pass";
        if (name === "unicode") return i + " 漢字テキスト 你好世界 日本語の端末";
        return "frame " + index + " row " + y;
      });
    });
    result[name] = hash(JSON.stringify(pages));
  }
  return result;
}

function observe() {
  const modules = new Map();
  const loaded = [];
  const sha = async (data) => {
    if (data instanceof WebAssembly.Module) return modules.get(data);
    const bytes = data instanceof Response ? await data.clone().arrayBuffer() : data;
    const d = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(d), (n) => n.toString(16).padStart(2, "0")).join("");
  };
  for (const name of ["compile", "compileStreaming", "instantiate", "instantiateStreaming"]) {
    const fn = WebAssembly[name];
    WebAssembly[name] = async (source, ...rest) => {
      const input = await source;
      const fingerprint = sha(input);
      const result = await fn(input, ...rest);
      const digest = await fingerprint;
      if (name.startsWith("compile")) modules.set(result, digest);
      else loaded.push(digest);
      return result;
    };
  }
  window.modules = loaded;
}
async function inspect() {
  const { term, row } = window.study.inspect;
  const { corpora } = await import("/peers/fixtures.mjs");
  const digest = async (pages) => {
    const bytes = new TextEncoder().encode(JSON.stringify(pages));
    return Array.from(new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
  };
  const put = async (bytes) => {
    if (term.bridge) term.write(bytes);
    else await new Promise((done) => term.write(bytes, done));
  };
  const checks = {};
  for (const [name, blocks] of Object.entries(corpora())) {
    const pages = [];
    const atCompletion = [];
    let bold = 0;
    const colors = new Set();
    for (const block of blocks) {
      const closing = "\x1b[?2026l";
      const pieces =
        name !== "redraw"
          ? [block]
          : new window.TextDecoder()
              .decode(block)
              .split(closing)
              .slice(0, -1)
              .map((s) => new TextEncoder().encode(s + closing));
      for (const bytes of pieces) {
        await put(bytes);
        // A parser completion can precede the public frame snapshot. Record
        // that observation too. Apply the same two ticks to every backend.
        const read = () => Array.from({ length: 20 }, (_, i) => row(i).join("").trimEnd());
        atCompletion.push(read());
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        pages.push(read());
        if (name === "styled") {
          for (let y = 0; y < 20; y++) {
            if (term.bridge) {
              const c = term.bridge.getCell(y, 0);
              bold += Number(Boolean(c.flags & 1));
              colors.add(c.fgRgb ?? c.fg);
            } else {
              const b = term.buffer.active;
              const c = b.getLine(b.length - 20 + y).getCell(0);
              bold += Number(Boolean(c.isBold()));
              colors.add(c.getFgColor());
            }
          }
        }
      }
    }
    checks[name] = {
      count: pages.length,
      sha256: await digest(pages),
      completionSha256: await digest(atCompletion),
      currentAtCompletion: atCompletion.filter((lines, i) => lines.every((line, y) => line === pages[i][y])).length,
      ...(name === "styled" ? { bold, colors: colors.size } : {}),
    };
  }
  return { checks, loaded: window.modules };
}

export async function audit(browser, id, build) {
  const server = serve(id, build);
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.addInitScript(observe);
    await page.goto(server.url + "&proof");
    await page.waitForFunction(() => !!window.study?.inspect, undefined, { timeout: 8000 });
    const evidence = await page.evaluate(inspect);
    const shots = [];
    // Observe release, a delayed frame and an unrelated write. A renderer
    // can show the old pixels even when its model has already advanced.
    const model = [];
    for (const step of [0, 1, 2, 3, 4, 5]) {
      if (step === 3) await page.waitForTimeout(250);
      const state = await page.evaluate(async (n) => {
        const { marker } = await import("/peers/fixtures.mjs");
        const { term, row } = window.study.inspect;
        if (n === 0) {
          term.write("\x1b[?25l");
          term.write(marker(1));
        }
        if (n === 1) {
          term.write("\x1b[?2026h");
          term.write(marker(2));
        }
        if (n === 2) term.write("\x1b[?2026l");
        if (n === 4) term.write("\x1b[5;1HX");
        if (n === 5) term.write(marker(3));
        await window.study.settle();
        return row(19).join("").trim();
      }, step);
      model.push(state);
      shots.push((await page.screenshot({ type: "png" })).toString("base64"));
    }
    const { records } = await page.evaluate(scan, { images: shots, region: null });
    assert.equal(records[0]?.word, code(1));
    assert.equal(records[5]?.word, code(3));
    assert.deepEqual(errors, []);
    return { id, ...evidence, model, markers: records.map((frame) => frame?.hex ?? null) };
  } finally {
    await page.close();
    await server.close();
  }
}
