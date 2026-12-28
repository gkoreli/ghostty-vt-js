// Run by check-offscreen.mjs. An untimed correctness check on the same
// browser and page, independent of the screencast and benchmark markers.
import assert from "node:assert/strict";

// Keep output going while one of the seven terminals loses and regains its
// surface. Split the UTF-8 and immediately reuse the caller's byte arrays.
async function stream(offscreenCanvas) {
  const { mount, verify, until, settle } = window.check;
  document.body.replaceChildren();
  const panes = Array.from({ length: 7 }, (_, i) => {
    const host = document.createElement("div");
    host.id = "pane-" + i;
    host.className = "pane";
    host.style.left = (i % 3) * 320 + "px";
    host.style.top = Math.floor(i / 3) * 160 + "px";
    document.body.append(host);
    return { ...mount(host.id, { offscreenCanvas }), expected: [] };
  });
  window.check.seven = panes;
  panes[0].terminal.focus();
  await settle();
  const checkTargets = () => {
    const targets = new Set();
    for (const { terminal } of panes) {
      const { renderer } = terminal;
      verify(renderer?.backend === "webgl2", "Streaming changed the backend");
      verify(Boolean(renderer.offscreenCanvas) === offscreenCanvas, "Unexpected streaming surface");
      const target = renderer.offscreenCanvas ?? renderer.getCanvas();
      const gl = target.getContext("webgl2");
      verify(
        gl && !gl.isContextLost() && gl.drawingBufferWidth === 400 && gl.drawingBufferHeight === 200,
        "Missing WebGL2 drawing buffer in a visible pane",
      );
      targets.add(target);
    }
    verify(targets.size === 7, "Panes shared a surface");
  };
  checkTargets();
  const held = panes[4];
  const first = held.terminal.renderer.getCanvas();
  for (const pane of panes)
    pane.terminal.onRender(() => {
      if (pane.replies.length !== 96) return;
      // preserveDrawingBuffer is false. Read during the submission, before
      // composition can clear it. This synchronous call stays out of timings.
      const gl = window.check.context(pane);
      const rgba = new Uint8Array(400 * 200 * 4);
      gl.readPixels(0, 0, 400, 200, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      verify(gl.getError() === gl.NO_ERROR, "Reading a final streaming image failed");
      pane.rgba = rgba;
    });
  const encode = new window.TextEncoder();
  for (let n = 0; n < 96; n++) {
    if (n === 24) {
      held.host.style.display = "none";
      await until(() => !held.terminal.renderer, "Hidden streaming pane kept its renderer");
      verify(!first.isConnected, "Hidden streaming pane kept its element");
    }
    if (n === 72) {
      await until(() => held.replies.length === n, "Hidden streaming pane stopped answering");
      held.host.style.display = "";
      await until(() => Boolean(held.terminal.renderer), "Streaming pane failed to resume");
      verify(held.terminal.renderer.getCanvas() !== first, "Reveal reused a retired element");
    }
    for (let j = 0; j < panes.length; j++) {
      const i = (j + n) % panes.length;
      const p = panes[i];
      const position = 3 + ((i + n) % 5) + ";" + (1 + ((i + n * 7) % 20));
      p.expected.push("\x1b[" + position + "R");
      p.color = [18 + i * 35, 30 + (n % 2) * 171, 80 + n];
      p.label = "Pane " + i + " update " + n + " 字";
      const bytes = encode.encode(
        "\x1b[?2026h\x1b[?25l\x1b[H\x1b[48;2;" +
          p.color.join(";") +
          "m    \x1b[0m\x1b[2;1H" +
          p.label +
          "\x1b[K\x1b[3;1H\x1b[4m→ é\x1b[0m\x1b[" +
          position +
          "H\x1b[6n\x1b[?2026l",
      );
      const split = bytes.indexOf(0xe5) + 1;
      verify(split > 0, "Missing multibyte character");
      p.terminal.write(bytes.subarray(0, split));
      p.terminal.write(bytes.subarray(split));
      bytes.fill(0);
    }
    if (n % 4 === 3) await new Promise((resolve) => window.setTimeout(resolve, 0));
  }
  await until(() => panes.every((p) => p.replies.length >= p.expected.length), "Missing reply in a streaming pane");
  await settle();
  checkTargets();
  if (!offscreenCanvas) window.check.backings = panes.map((p) => p.rgba);
  for (const [i, pane] of panes.entries()) {
    const direct = window.check.backings[i];
    verify(
      direct && pane.rgba && pane.rgba.every((value, n) => value === direct[n]),
      "Backing image differs in pane " + i,
    );
  }
  return panes.map(({ terminal, expected, replies, label, failures }) => {
    verify(failures.length === 0, "Renderer failure during streaming");
    verify(
      expected.length === replies.length && expected.every((s, i) => s === replies[i]),
      "Changed or reordered cursor reply",
    );
    const b = terminal.buffer.active;
    verify(
      b.getLine(b.length - terminal.rows + 1).translateToString(true) === label,
      "Wrong final line in streaming pane",
    );
    return expected.length;
  });
}

// Compare every color channel. The final update changes a known block in
// every pane, so two stale or blank images cannot pass by matching each other.
async function compareScreenshot({ png, offscreen, grid }) {
  const { seven } = window.check;
  const image = new window.Image();
  image.src = "data:image/png;base64," + png;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
  const scale = image.width / window.innerWidth;
  for (const [i, pane] of seven.entries()) {
    const cell = pane.terminal.cellClientRect(0, 0);
    const x = Math.round((cell.left + cell.width / 2) * scale);
    const y = Math.round((cell.top + cell.height / 2) * scale);
    const at = 4 * (y * image.width + x);
    if (!pane.color.every((v, j) => Math.abs(v - pixels[at + j]) <= 2)) return "Stale final color in pane " + i;
  }
  if (grid) {
    // Firefox can resample the middle row of direct canvases at fractional
    // scale. Record the difference and compare all pixels at a common y below.
    if (!offscreen) window.check.grid = pixels;
    let different = 0;
    const direct = window.check.grid;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] !== direct[i] || pixels[i + 1] !== direct[i + 1] || pixels[i + 2] !== direct[i + 2]) different++;
    }
    window.check.gridDifferences = different;
    return null;
  }
  if (!offscreen) window.check.reference = pixels;
  const { reference } = window.check;
  if (pixels.length !== reference.length) return "Screenshot sizes differ";
  const diff = pixels.findIndex((v, i) => v !== reference[i]);
  return diff === -1 ? null : "Streaming image differs at pixel " + Math.floor(diff / 4);
}

export async function checkOffscreenStreams(page) {
  for (const offscreen of [false, true]) {
    await page.setViewportSize({ width: 960, height: 480 });
    const replies = await page.evaluate(stream, offscreen);
    assert.deepEqual(replies, Array(7).fill(96));
    for (const grid of [true, false]) {
      if (!grid) {
        // Move only the host boxes. Keep seven simultaneous WebGL2
        // contexts, their dimensions, text and rendering state intact.
        await page.setViewportSize({ width: 2240, height: 160 });
        await page.evaluate(() => {
          for (const [i, p] of window.check.seven.entries()) {
            p.host.style.top = "0px";
            p.host.style.left = i * 320 + "px";
          }
        });
      }
      let failure;
      for (let attempt = 0; attempt < 4; attempt++) {
        await page.evaluate(() => window.check.settle());
        const png = (await page.screenshot({ timeout: 3000 })).toString("base64");
        failure = await page.evaluate(compareScreenshot, { png, offscreen, grid });
        if (!failure) break;
      }
      assert.equal(failure, null);
    }
    if (offscreen)
      console.log(
        "  Grid screenshot differences at DPR 1.25:",
        await page.evaluate(() => window.check.gridDifferences),
        "pixels. GPU and aligned screenshots matched.",
      );
    await page.evaluate(() => {
      for (const pane of window.check.seven) pane.terminal.dispose();
      window.check.verify(!document.querySelector("canvas"), "Leaked a streaming surface");
    });
  }
}
