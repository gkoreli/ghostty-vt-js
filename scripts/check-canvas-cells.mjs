// bun scripts/check-canvas-cells.mjs <unpacked candidate>
// An untimed check of every visible cell against the four workloads' intended
// output. Use one explicit palette so terminal-specific defaults do not matter.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { artifact, canvasPage, hash } from "./benchmark-canvas.mjs";
import { published } from "./benchmark-packages.mjs";

const fg = 0xe0d0c0;
const bg = 0x102030;
const palette = (n) => 0x212c30 + (n % 8) * 0x101010;

// Construct the last 20 rows without parsing the input escape sequences.
// Each non-ASCII character in this particular fixture occupies two columns.
function expectedScreens(changing = false) {
  function run(text, color = fg, background = bg, bold = 0) {
    const cells = [];
    for (const ch of text) {
      const wide = ch.codePointAt(0) > 127;
      const styles = [color, background, bold, 0, 0, 0, 0, 0, 0, 0];
      cells.push([ch, wide ? 2 : 1, ...styles]);
      if (wide) cells.push([null, 0, ...styles]);
    }
    return cells;
  }
  const line = (...parts) => {
    const cells = parts.flat();
    return cells.concat(run(" ".repeat(80 - cells.length)));
  };
  const marker = (label, red) => run(label.padEnd(80), fg, (red << 16) | 0x2030);
  const screens = { plain: [], styled: [], unicode: [], redraw: [] };
  // The final marker scrolls one row. Nineteen of the 32 × 512 numbered
  // lines remain. Plain logs have a second marker at the end of block 32.
  for (let y = 0; y < 19; y++) {
    const i = 32 * 512 - 19 + y;
    screens.plain.push(
      y === 18
        ? marker(changing ? "batch_32" : "BATCH_32", 32)
        : line(
            run(
              (changing
                ? "STATUS TRANSFER COMPLETE FOR QUEUED TERMINAL OUTPUT"
                : "status transfer complete for queued terminal output") +
                " #32:" +
                (512 - 18 + y),
            ),
          ),
    );
    screens.styled.push(
      line(
        run(changing ? "warn" : "WARN", palette(i), bg, 1),
        run(" " + i + " "),
        ...Array.from({ length: 5 }, () => [...run(changing ? "PASS" : "pass", palette(2)), ...run(" ")]),
      ),
    );
    screens.unicode.push(
      line(run(i + (changing ? " 字漢ストテキ 世界你好 語日本の末端" : " 漢字テキスト 你好世界 日本語の端末"))),
    );
    screens.redraw.push(line(run((changing ? "FRAME 511 ROW " : "frame 511 row ") + (y + 1), palette(y + 1))));
  }
  for (const [i, rows] of Object.values(screens).entries()) rows.push(marker("BURST_" + i, i % 2 ? 32 : 96));
  return screens;
}

const screenHashes = (screens) =>
  Object.fromEntries(Object.entries(screens).map(([key, rows]) => [key, hash(JSON.stringify(rows))]));
export const expectedCellHashes = () => screenHashes(expectedScreens());

// The WebGL2 passes compare text and wide spacers in the top 19 rows.
// The final marker has a different label on every iteration and is checked live.
export function expectedVisibleHashes(changing) {
  const result = {};
  for (const altered of changing ? [false, true] : [false]) {
    for (const [key, rows] of Object.entries(expectedScreens(altered))) {
      const text = rows.slice(0, -1).map((line) => line.map(([ch]) => ch));
      result[key + (altered ? "-changed" : "")] = hash(JSON.stringify(text));
    }
  }
  return result;
}

async function readScreens({ sets, theme, fg, bg }) {
  const { openCanvas, logBatch, burstCases, burstTail } = await import("./fixtures.js");
  const cases = burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
  const results = {};
  const defaultColor = (value, fallback) => (value === -1 ? fallback : value);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  for (const set of sets) {
    const { term } = await openCanvas({ ...set, theme });
    try {
      const screens = (results[set.id] = {});
      for (const [i, [key, chunks]] of Object.entries(cases).entries()) {
        for (const chunk of chunks) term.write(chunk);
        await new Promise((done) => term.write(burstTail(i).tail, done));
        await frame();
        await frame();
        const { active } = term.buffer;
        screens[key] = Array.from({ length: 20 }, (_, y) => {
          const line = active.getLine(active.length - 20 + y);
          return Array.from({ length: 80 }, (_, x) => {
            const c = line.getCell(x);
            const width = c.getWidth();
            // Treat a trailing empty cell as a space. Keep wide spacers separate.
            return [
              width === 0 ? null : c.getChars() || " ",
              width,
              defaultColor(c.getFgColor(), fg),
              defaultColor(c.getBgColor(), bg),
              +!!c.isBold(),
              +!!c.isItalic(),
              +!!c.isUnderline(),
              +!!c.isStrikethrough(),
              +!!c.isBlink(),
              +!!c.isInverse(),
              +!!c.isInvisible(),
              +!!c.isDim(),
            ];
          });
        });
      }
    } finally {
      term.dispose();
    }
  }
  return results;
}

async function checkCells(pkg, scratch) {
  const { chromium } = await import("playwright");
  const name = "@gkoreli/ghostty-vt-js";
  const sets = [
    await artifact("coder", await published(scratch, "next"), "ghostty-web", "0.4.0-next.66.gf027daf"),
    await artifact("release", await published(scratch, "vt117"), name, "1.17.0"),
    await artifact("candidate", pkg, name),
  ];
  const artifacts = sets.map((x) => x.metadata);
  assert(artifacts.every((a) => a.wasm === artifacts[0].wasm));
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
  const hex = (n) => "#" + n.toString(16);
  const theme = { foreground: hex(fg), background: hex(bg) };
  names.forEach((key, i) => (theme[key] = hex(palette(i))));
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const { page, errors } = await canvasPage(browser, sets);
    const actual = await page.evaluate(readScreens, {
      sets: sets.map(({ id, coder }) => ({ id, coder })),
      theme,
      fg,
      bg,
    });
    assert.deepEqual(errors, []);
    const expected = expectedScreens();
    const hashes = {};
    const expectedHashes = screenHashes(expected);
    for (const { id } of sets) {
      for (const [key, rows] of Object.entries(expected)) {
        for (const [y, row] of rows.entries()) {
          for (const [x, cell] of row.entries()) {
            assert.deepEqual(actual[id][key][y][x], cell, id + " " + key + " at column " + x + ", row " + y);
          }
        }
      }
      hashes[id] = screenHashes(actual[id]);
      assert.deepEqual(hashes[id], expectedHashes);
    }
    console.log(JSON.stringify({ chromium: browser.version(), artifacts, hashes }, null, 2));
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 3, "Provide an unpacked VT package");
  const scratch = mkdtempSync(join(tmpdir(), "vt-cells-"));
  try {
    await checkCells(resolve(process.argv[2]), scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
