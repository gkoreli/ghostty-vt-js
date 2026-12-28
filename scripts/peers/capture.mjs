import assert from "node:assert/strict";
import { code } from "./fixtures.mjs";

// Runs in the page only AFTER screencasting stops. Decode the captured PNG,
// find the startup marker without using renderer internals, and retain the
// 16 RGB observations for each distinct marker. Different renderers can
// place the last row at different offsets, even on an identical grid.
export async function scan({ images, region, echoCells = 0, trackSquare = false }) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const records = [];
  const positions = [];
  const bit = (r, g, b) => (g > r + 80 && g > b + 80 ? 1 : r > g + 80 && b > g + 80 ? 0 : -1);
  for (const png of images) {
    const bytes = Uint8Array.fromBase64(png);
    const raw = await window.createImageBitmap(new window.Blob([bytes], { type: "image/png" }));
    const { width: w, height: h } = raw;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(raw, 0, 0);
    raw.close();
    if (trackSquare) {
      // In the separate observation control the only object at this
      // height is a red square outside the terminal.
      const bottom = ctx.getImageData(0, h - 16, w, 1).data;
      let x = 0;
      while (x < w && !(bottom[4 * x] > 200 && bottom[4 * x + 1] < 60 && bottom[4 * x + 2] < 60)) x++;
      if (x === w) throw Error("Missing external square");
      positions.push(x);
    }
    if (!region) {
      const data = ctx.getImageData(0, 0, w, h).data;
      const rows = [];
      for (let y = Math.floor(h * 0.24); y < h * 0.49; y++) {
        let left = w,
          right = 0,
          n = 0;
        for (let x = 0; x < w * 0.71; x++) {
          const i = 4 * (w * y + x);
          if (bit(data[i], data[i + 1], data[i + 2]) < 0) continue;
          left = Math.min(left, x);
          right = x;
          n++;
        }
        if (n > w * 0.4 && n > 0.85 * (right - left)) rows.push({ left, right, y, w, h });
      }
      if (rows.length >= 3) region = rows[Math.floor(rows.length / 2)];
    }
    if (!region) {
      records.push(null);
      continue;
    }
    if (region.w !== w || region.h !== h) throw Error("Capture size changed");
    const { left, right, y } = region;
    const stripe = ctx.getImageData(left, y, right - left + 1, 1).data;
    if (echoCells) {
      // The one-byte control leaves an expanding run of green spaces. A
      // partial prefix can be read only when the next cell is also sampled.
      let cells = "",
        green = 0,
        valid = true;
      for (let n = 0; n <= echoCells; n++) {
        const at = 4 * Math.floor(((right - left + 1) * (n + 0.5)) / 64);
        const rgb = stripe.subarray(at, at + 3);
        const shade = bit(...rgb);
        if (shade === 0 || (shade === 1 && n !== green)) {
          valid = false;
          break;
        }
        if (shade === 1) green++;
        cells += new Uint8Array(rgb).toHex();
      }
      if (valid && green <= echoCells) {
        records.push({ cells, green });
        continue;
      }
    }
    let word = 0,
      hex = "";
    for (let n = 0; n < 16; n++) {
      const at = 4 * Math.floor(((right - left + 1) * (n + 0.5)) / 16);
      const rgb = stripe.subarray(at, at + 3);
      const value = bit(...rgb);
      if (value < 0) {
        hex = "";
        break;
      }
      word = (word << 1) | value;
      hex += new Uint8Array(rgb).toHex();
    }
    records.push(hex ? { word, hex } : null);
  }
  return { records, region, positions };
}

export async function capture(page, echoCells = 0) {
  const session = await page.context().newCDPSession(page);
  const frames = [],
    errors = [];
  session.on("Page.screencastFrame", (event) => {
    const at = performance.now();
    frames.push({ at, png: event.data, reference: event.metadata.monotonicTimestamp });
    session.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch((e) => errors.push(e));
  });
  await session.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: 500, maxHeight: 380 });
  return async function stop(inspect) {
    await session.send("Page.stopScreencast");
    assert.deepEqual(errors, []);
    await session.detach();
    if (inspect) await inspect(page, frames);
    let region = null;
    const found = new Map();
    const echoes = [];
    let invalid = 0;
    for (let begin = 0; begin < frames.length; begin += 30) {
      const result = await page.evaluate(scan, {
        images: frames.slice(begin, begin + 30).map((f) => f.png),
        region,
        echoCells,
      });
      region = result.region;
      for (const [i, sample] of result.records.entries()) {
        if (!sample) continue;
        if (sample.cells) {
          if (echoes.at(-1)?.green !== sample.green) echoes.push({ ...sample, at: frames[begin + i].at });
          continue;
        }
        const id = (sample.word >> 3) & 1023;
        if (code(id) !== sample.word) {
          invalid++;
          continue;
        }
        if (!found.has(id)) {
          const { at, png, reference } = frames[begin + i];
          found.set(id, { at, hex: sample.hex, reference, bytes: Buffer.byteLength(png, "base64") });
        }
      }
    }
    assert(found.has(0), "Missing boot marker in " + frames.length + " captured frames");
    return { region, invalid, count: frames.length, found, echoes };
  };
}
