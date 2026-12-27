// bun scripts/webgl-tables.mjs
// Print the Markdown tables used by the 1.18.0 report and the READMEs.
import { verifyWebglArchive } from "./check-webgl.mjs";

const names = { plain: "Plain log", styled: "Styled log", unicode: "CJK text", redraw: "Synchronized redraws" };
const run = ["First", "Repeat"];
const columns = ["VT.js 1.17.0", "VT.js 1.18.0", "xterm.js 6.0.0"];
const format = (digits) =>
  new Intl.NumberFormat("en", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const ms = format(2);
const decimal = format(1);
const show = ({ median, p95 }, micros) => {
  const display = (value) => (micros ? decimal.format(value * 1000) : ms.format(value));
  return display(median) + " / " + display(p95);
};

function table(header, rows, labels = 1) {
  const align = header.map((_, i) => (i < labels ? "---" : "---:"));
  return [header, align, ...rows].map((cells) => "| " + cells.join(" | ") + " |").join("\n");
}

export function webglTables(runs = verifyWebglArchive()) {
  const perRun = (rows) => runs.flatMap((result, i) => rows(result).map((row) => [run[i], ...row]));
  const timings = (metric, variant = "original") => {
    const micros = ["gpuMs", "draw", "returned"].includes(metric);
    return table(
      ["Run", micros ? "Burst, µs" : "Burst, ms", ...columns],
      perRun(({ cases }) =>
        cases[variant][metric].map(({ workload, measurements }) => [
          names[workload],
          ...measurements.map((m) => show(m, micros)),
        ]),
      ),
      2,
    );
  };
  const medians = (r) =>
    r.cases.original.submitted.map(({ workload, measurements }) => [
      names[workload],
      ...measurements.map((m) => ms.format(m.median)),
    ]);
  const rows = ["Burst", ...columns];
  const totals = (metric, field) =>
    runs.map(({ cases }) => cases.original[metric].reduce((sum, row) => sum + row.lower[field], 0)).join(" → ");
  const counts = (label, metric) => [
    label,
    totals(metric, "previousVsXterm"),
    totals(metric, "currentVsXterm"),
    totals(metric, "currentVsPrevious"),
  ];
  return {
    readme: table(rows, medians(runs[1])),
    report: table(["Run", ...rows], perRun(medians), 2),
    submitted: timings("submitted"),
    reply: timings("reply"),
    returned: timings("returned"),
    draw: timings("draw"),
    gpu: timings("gpuMs"),
    pixel: timings("pixel"),
    changing: timings("submitted", "changing"),
    nohistory: timings("submitted", "nohistory"),
    equal: timings("gpuMs", "equal"),
    counts: table(
      ["Out of 192", "1.17 vs xterm.js", "1.18 vs xterm.js", "1.18 vs 1.17"],
      [
        counts("Render event", "submitted"),
        counts("Cursor reply", "reply"),
        counts("Write return", "returned"),
        counts("Renderer calls", "draw"),
        counts("GPU timer", "gpuMs"),
        counts("Readback", "pixel"),
      ],
    ),
    keys: table(
      ["Run", "Key to render, ms", ...columns.slice(0, 2)],
      perRun(({ sessions }) => [
        ["Quiet page", ...sessions.quiet.map((row) => show(row, false))],
        ["Six streaming neighbors", ...sessions.busy.map((row) => show(row, false))],
      ]),
      2,
    ),
    panes: table(
      ["Run", "Six streaming panes", ...columns.slice(0, 2)],
      perRun(({ sessions }) => [
        ["Main thread busy", ...sessions.thread.map((n) => decimal.format(n) + "%")],
        ["Animation callbacks/s", ...sessions.fps.map((n) => decimal.format(n))],
      ]),
      2,
    ),
  };
}

if (import.meta.main) {
  for (const [key, value] of Object.entries(webglTables())) console.log(key + "\n\n" + value + "\n");
}
