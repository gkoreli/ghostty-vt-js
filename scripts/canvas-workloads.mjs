// Browser fixtures shared by the release cadence test and the paired comparison.
const encoder = new TextEncoder();

export async function openCanvas({ id, coder, scrollback = 100, theme }) {
  const { Terminal, Ghostty, init, setGhosttyWasmUrl } = await import(`./${id}/term.js`);
  const wasmUrl = new URL(`./${id}/term.wasm`, location.href).href;
  let ghostty;
  if (coder) ghostty = await Ghostty.load(wasmUrl);
  else {
    setGhosttyWasmUrl(wasmUrl);
    await init();
  }
  const term = new Terminal({
    ghostty,
    cols: 80,
    rows: 20,
    cursorBlink: false,
    scrollback,
    ...(theme ? { theme } : {}),
    fontFamily: "monospace",
    fontSize: 14,
  });
  const host = document.getElementById(id);
  term.open(host);
  const canvas = host.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const box = term.geometryAuthority?.canvasBox();
  const x = Math.floor(box ? box.gridOriginX + box.gridCssWidth * 0.8 : canvas.width * 0.8);
  const y = Math.floor(box ? box.gridOriginY + box.gridCssHeight * 0.975 : canvas.height * 0.975);

  function seen(red) {
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    return pixel[0] === red && pixel[1] === 32 && pixel[2] === 48;
  }
  return { term, seen };
}

export const marker = (red, label) => `\x1b[48;2;${red};32;48m${label}\x1b[K\x1b[0m`;

export function logBatch(batch) {
  const rows = "status transfer complete for queued terminal output";
  const red = batch % 2 ? 96 : 32;
  const label = "BATCH_" + batch;
  const lines = Array.from({ length: 512 }, (_, line) => `${rows} #${batch}:${line}`);

  return { lines, red, label, chunk: encoder.encode("\r\n" + lines.join("\r\n") + "\r\n" + marker(red, label)) };
}

export function burstCases(blocks, all = true) {
  const cases = { plain: blocks };
  if (all) {
    const chunked = (line) =>
      Array.from({ length: 32 }, (_, block) =>
        encoder.encode(Array.from({ length: 512 }, (_, i) => "\r\n" + line(block * 512 + i)).join("")),
      );
    cases.styled = chunked((i) => `\x1b[1;3${i % 8}mWARN\x1b[0m ${i} ` + "\x1b[32mpass\x1b[0m ".repeat(5));
    cases.unicode = chunked((i) => `${i} 漢字テキスト 你好世界 日本語の端末`);
    cases.redraw = Array.from({ length: 32 }, (_, block) =>
      encoder.encode(
        Array.from(
          { length: 16 },
          (_, frame) =>
            "\x1b[?2026h" +
            Array.from(
              { length: 20 },
              (_, y) => `\x1b[${y + 1};1H\x1b[3${y % 8}mframe ${16 * block + frame} row ${y}\x1b[0m\x1b[K`,
            ).join("") +
            "\x1b[?2026l",
        ).join(""),
      ),
    );
  }

  return cases;
}

export function burstTail(batch) {
  const red = batch % 2 ? 32 : 96;
  const label = "BURST_" + batch;
  const tail = encoder.encode("\r\n" + marker(red, label) + "\x1b[6n");

  return { red, label, tail };
}

export function visibleCells(term, label) {
  const { active } = term.buffer;
  // A missing cell, a blank and a wide spacer must stay distinguishable.
  // Convenience string readers disagree on null cells and explicit trailing spaces.
  const current = Array.from({ length: 20 }, (_, i) => {
    const line = active.getLine(active.length - 20 + i);
    return Array.from({ length: 80 }, (_, x) => {
      const cell = line?.getCell(x);
      if (!cell) throw Error("Missing column " + x + " in row " + i);
      return cell.getWidth() === 0 ? null : cell.getChars() || " ";
    });
  });
  if (current[19].join("") !== label.padEnd(80)) throw Error("Burst marker missing");
  current.pop();

  return current;
}
