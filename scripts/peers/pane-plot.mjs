// One point per block keeps a small time difference in the context of its variation.
import { presentations, peers, hundredths } from "./pane-setups.mjs";
import { blockDifferences, paired } from "./summarize.mjs";

const signed = (v) => (v <= -0.005 ? "−" : v >= 0.005 ? "+" : "") + hundredths(Math.abs(v));
const xOf = (value, limit) => Math.round((527 + (value / limit) * 288) * 10) / 10;
const ink = "#131622",
  muted = "#505969",
  accent = "#503ee4";
const text = (x, y, value, anchor = "start", size = 17, fill = ink, weight = 500) =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" fill="${fill}">${value}</text>`;
const dot = (x, y, first, description) =>
  `<circle cx="${x}" cy="${y}" r="4.4" fill="${first ? accent : "#fff"}" stroke="${accent}" stroke-width="1.8"><title>${description}</title></circle>`;
const diamond = (x, y) =>
  `<path transform="translate(${x},${y})" d="M-8 0 0-8 8 0 0 8Z" fill="${ink}" stroke="#fff" stroke-width="1.5"/>`;

// Stack coincident points vertically. A horizontal offset would change the number.
function points(deltas, center, limit) {
  const positions = [{ x: center, y: 0, r: 9 }];
  return deltas
    .map((value, index) => {
      if (value === null) return null;
      const x = xOf(value, limit);
      for (let i = 0; ; i++) {
        const y = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 12;
        if (positions.some((p) => Math.hypot(x - p.x, y - p.y) < 6 + p.r)) continue;
        positions.push({ x, y, r: 6 });
        return { x, y, value, index };
      }
    })
    .filter(Boolean);
}

export function panePlot(samples, names, base = "vt") {
  const compared = ({ id, repeat }) =>
    [...peers, "xterm", "wterm", repeat].map((other) => {
      const { perBlock } = blockDifferences(samples[id], samples[other]);
      return {
        label: other === repeat ? "Same setup again" : names[other],
        perBlock,
        ...paired(samples[id], samples[other]),
      };
    });
  const charts = presentations.filter((p) => samples[p.id]).map((p) => ({ ...p, rows: compared(p) }));
  const { label, rows } = charts.find((chart) => chart.id === base);
  // Keep the same axis across the two plots, including the repeats.
  const largest = Math.max(
    ...charts.flatMap((c) => c.rows.flatMap((row) => row.perBlock.map((v) => Math.abs(v ?? 0)))),
  );
  const step = Math.max(1, Math.ceil(largest / 4)),
    limit = 4 * step;
  const body = [];
  let top = 146;
  for (const row of rows) {
    const m = xOf(row.median, limit);
    const dots = points(row.perBlock, m, limit);
    const y = top + Math.max(32, ...dots.map((d) => 16 - d.y));
    body.push(`<line x1="24" x2="1048" y1="${top}" y2="${top}" stroke="#d9dce1"/>`);
    body.push(text(24, y + 6, row.label, "start", 18, ink, 600));
    body.push(text(914, y + 6, row.blocks ? signed(row.median) : "—", "end", 18, ink, 700));
    body.push(text(1046, y + 6, `${row.lower} / ${row.blocks}`, "end", 18));
    for (const { x, y: dy, value, index } of dots) {
      body.push(dot(x, y + dy, index < row.perBlock.length / 2, `Block ${index + 1} · ${signed(value)} ms`));
    }
    if (row.blocks) body.push(diamond(m, y));
    top = y + Math.max(32, ...dots.map((d) => d.y + 16));
  }
  const height = top + 77;
  const head = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1072" height="${height}" viewBox="0 0 1072 ${height}" role="img" aria-labelledby="heading desc">`,
    '<title id="heading">Key to captured image with six streaming neighbors</title>',
    `<desc id="desc">VT.js WebGL2 (${label.toLowerCase()}) minus each comparison in milliseconds. A point left of zero favors VT.js. Each row gives the median and the number of blocks that favored VT.js.</desc>`,
    `<rect width="1072" height="${height}" rx="12" fill="#f8f9f6"/>`,
    '<g font-family="Arial, sans-serif" style="font-variant-numeric: tabular-nums">',
    text(24, 39, `${label} WebGL2 · key to image with six streaming neighbors`, "start", 27, ink, 700),
    text(
      24,
      69,
      "VT.js minus each comparison in milliseconds. Each point represents one block of matching keys.",
      "start",
      18,
      muted,
    ),
    text(24, 130, "Comparison", "start", 16, muted, 600),
    text(239, 105, "← VT.js earlier", "start", 16, accent, 600),
    text(815, 105, "VT.js later →", "end", 16, accent, 600),
    text(914, 130, "Median", "end", 16, muted, 600),
    text(1046, 130, "VT.js earlier", "end", 16, muted, 600),
  ];
  for (let i = -4; i <= 4; i++) {
    const x = xOf(i * step, limit);
    head.push(
      text(x, 132, i < 0 ? "−" + -i * step : i > 0 ? "+" + i * step : "0", "middle", 16, i === 0 ? ink : muted),
    );
    head.push(
      `<line x1="${x}" x2="${x}" y1="146" y2="${top}" stroke="${i === 0 ? "#8a93a0" : "#e0e2e8"}" stroke-width="${i === 0 ? 1.8 : 1}"/>`,
    );
  }
  const legend = top + 40;
  return [
    ...head,
    ...body,
    `<line x1="24" x2="1048" y1="${top}" y2="${top}" stroke="#d9dce1"/>`,
    dot(31, legend, true, "First cycle"),
    text(47, legend + 6, "First cycle"),
    dot(162, legend, false, "Second cycle"),
    text(178, legend + 6, "Second cycle"),
    diamond(320, legend),
    text(338, legend + 6, "Median"),
    text(1046, legend + 6, "The final row measures repeat variation.", "end", 17, muted),
    "</g>",
    "</svg>",
    "",
  ].join("\n");
}
