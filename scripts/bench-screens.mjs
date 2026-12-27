// node scripts/bench-screens.mjs <unpacked candidate>
// Measure structured reads after every row changes. Keep formatting, parsing,
// verification and the following cursor report outside the timer.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { identity } from "./benchmark-packages.mjs";
import { runPairs, verifyPairs } from "./benchmark-pairs.mjs";

const method = {
  grid: [240, 64],
  warmups: 4,
  trials: 9,
  reads: 8,
  pairs: 6,
  cases: [
    { name: "sparse", groups: 1, styled: false },
    { name: "dense", groups: 29, styled: false },
    { name: "color", groups: 29, styled: true },
  ],
};

// The expected rows come from the fixture, independently of the parser. Dense
// and color have identical text. Only the style changes every eight columns.
function fixture({ groups, styled }) {
  const [, rows] = method.grid;
  const frames = ["A", "B"].map((prefix) => {
    let input = "";
    const lines = Array.from({ length: rows }, (_, y) => {
      input += `\x1b[${y + 1};1H`;
      const segments = Array.from({ length: groups }, (_, i) => {
        const text = prefix + String(y * groups + i).padStart(7, "0");
        const foreground = i % 8;
        input += styled ? `\x1b[1;3${foreground}m${text}\x1b[0m` : text;
        return { x: 8 * i, width: 8, cellWidth: 1, text, style: { bold: true, foreground } };
      });
      const text = segments.map((s) => s.text).join("");
      const spans = styled ? segments : [{ x: 0, width: text.length, cellWidth: 1, text, style: {} }];
      return { text, spans, wraps: false };
    });
    return { input: new TextEncoder().encode(input), lines };
  });
  const hash = createHash("sha256");
  for (const frame of frames) hash.update(frame.input);
  return { frames, inputSha256: hash.digest("hex"), reply: `\x1b[${rows};${groups * 8 + 1}R` };
}

async function sample(dir) {
  const { loadEngine } = await import(pathToFileURL(join(dir, "dist/headless/index.js")));
  const engine = await loadEngine();
  const [columns, rows] = method.grid;
  const cases = [];
  for (const setting of method.cases) {
    const { frames, inputSha256, reply } = fixture(setting);
    const t = engine.createTerminal({ columns, rows, scrollback: 0 });
    try {
      const samples = [];
      const replies = [];
      t.onReply((bytes) => replies.push(new globalThis.TextDecoder().decode(bytes)));
      let checked = 0;
      for (let trial = -method.warmups; trial < method.trials; trial++) {
        let elapsed = 0;
        for (let n = 0; n < method.reads; n++) {
          const frame = frames[checked % frames.length];
          t.write(frame.input);
          const start = performance.now();
          const screen = t.screen();
          elapsed += performance.now() - start;
          assert.deepEqual(screen.lines, frame.lines);
          assert.equal(screen.history, 0);
          checked++;
        }
        if (trial >= 0) samples.push((elapsed * 1e6) / method.reads);
      }
      t.write("\x1b[6n");
      assert.deepEqual(replies, [reply]);
      cases.push({ samples, checked, inputSha256, reply: replies[0] });
    } finally {
      t.dispose();
    }
  }
  return { version: identity(dir).version, cases };
}

export function verifyScreens(data, candidate, prior) {
  const expected = new Map(method.cases.map((spec) => [spec.name, fixture(spec)]));
  return verifyPairs(data, candidate, prior, method, (row, { name }) => {
    const { reply, inputSha256 } = expected.get(name);
    assert.equal(row.inputSha256, inputSha256);
    assert.equal(row.checked, (method.warmups + method.trials) * method.reads);
    assert.equal(row.reply, reply);
  });
}

if (import.meta.main) await runPairs(import.meta.filename, method, sample, verifyScreens);
