// Produce publication tables directly from the checked logs.
import { agentLabels, browserNames, defaults, nodeNames, paired, pathLabels, verifiedReport } from "./summarize.mjs";
import { profiles, visible, workloadNames } from "./profiles.mjs";

const formats = [0, 1, 2, 3].map(
  (digits) => new Intl.NumberFormat("en", { minimumFractionDigits: digits, maximumFractionDigits: digits }),
);
const f = (v, n = 2) => (v === null ? "—" : formats[n].format(v));
const titles = (ids) => ids.map((id) => profiles[id].name);
const table = (headers, rows) => {
  const rules = headers.map((_, i) => (i === 0 ? "---" : "---:"));
  return [headers, rules, ...rows].map((row) => "| " + row.join(" | ") + " |").join("\n");
};
const metric = (s, n = 2) => f(s.median, n) + " / " + f(s.p95, n);
const rows = (keys, labels, values, ids = defaults, show = metric) =>
  keys.map((key) => [labels[key], ...ids.map((id) => show(values[key][id]))]);
const suiteNames = { chromium: "Chrome", firefox: "Firefox", webkit: "WebKit", alternate: "Chrome alternate" };
const cases = ["open", "quiet", "busy", "neighbors", ...workloadNames];
const coverage = [...cases, "stream30", "stream120"];
const loadLabels = { ...pathLabels, busy: "Same pane streaming" };
const publicTable = (name, rows) => table([name, ...titles(defaults)], rows);

export function tables({ publicData: d, byBlock }) {
  const b = d.browser;
  const out = {};
  const med = (s) => f(s.median);
  const pc = (part, n) => f((100 * part) / n, 1) + "%";
  out.overview = publicTable(
    "Key to captured output, ms",
    rows(["quiet", "busy", "neighbors", "plain", "styled", "unicode", "redraw"], loadLabels, b.capture, defaults, med),
  );
  out.host = publicTable("Node.js task", [
    ...rows(
      ["plain", "styled", "unicode", "redraw"],
      loadLabels,
      d.headless.node.long.elapsedMs,
      defaults,
      (s) => med(s) + " ms",
    ),
    ...rows(
      ["sparse", "dense", "colored", "history"],
      agentLabels,
      d.headless.node.agent,
      defaults,
      (s) => med(s) + " µs",
    ),
  ]);
  out.capture = publicTable("Captured output, ms", rows(cases, loadLabels, b.capture));
  out.program = publicTable("Program reply, ms", rows(cases, loadLabels, b.program));
  out.coverage = publicTable(
    "Markers received / offered",
    rows(coverage, loadLabels, b.capture, defaults, (s) => (s.observed ?? s.n) + "/" + s.n),
  );
  out.deadline = publicTable(
    "Within 33.33 ms of schedule",
    rows(coverage, loadLabels, b.capture, defaults, (s) => pc(s.scheduledWithin, s.n)),
  );
  out.sent = publicTable("Last output sent, ms", rows(cases, loadLabels, b.sent));
  out.afterSend = publicTable("Remaining time to ACK, ms", rows(cases, loadLabels, b.afterSend));
  const options = {
    webgl: ["vt", "addon", "wgpu"],
    canvas: ["canvas", "coder"],
  };
  for (const [view, ids] of Object.entries(options)) {
    for (const panel of ["capture", "program"]) {
      out[view + "-" + panel] = table(["Workload, ms", ...titles(ids)], rows(cases, loadLabels, b[panel], ids));
    }
  }
  for (const name of browserNames) {
    out[name] = publicTable(suiteNames[name] + ", ms", rows(workloadNames, pathLabels, b[name + "-reply"]));
    out[name + "-return"] = publicTable(
      suiteNames[name] + ", ms",
      rows(workloadNames, pathLabels, b[name + "-returned"], defaults, (s) => metric(s, 3)),
    );
  }
  for (const rt of nodeNames) {
    const h = d.headless[rt];
    for (const size of ["long", "short"]) {
      out[rt + "-" + size] = publicTable(
        "Wall time, ms",
        rows(workloadNames, pathLabels, h[size].elapsedMs, defaults, (s) => metric(s, 3)),
      );
      out[rt + "-" + size + "-rate"] = publicTable(
        "Throughput, MiB/s",
        rows(workloadNames, pathLabels, h[size].throughputMiBs, defaults, med),
      );
    }
    out[rt + "-agent"] = publicTable("Write through UTF-8, µs", rows(Object.keys(agentLabels), agentLabels, h.agent));
  }
  out.memory = publicTable(
    "RSS, MiB/pane",
    nodeNames.map((rt) => [
      rt === "node" ? "Node.js" : "Bun",
      ...defaults.map((id) => metric(d.headless[rt].memory[id])),
    ]),
  );
  out.resources = publicTable(
    "Browser, seven terminals",
    rows(
      ["tasks", "gap", "heap", "backing"],
      {
        tasks: "Main thread busy, %",
        gap: "Callback gap, ms",
        heap: "JS heap, MiB",
        backing: "V8 backing storage, MiB",
      },
      b.resources,
    ),
  );
  out.bytes = table(
    ["Browser entry", "Raw", "gzip", "Brotli"],
    visible
      .filter((id) => id !== "wgpu")
      .map((id) => [profiles[id].name, ...["raw", "gzip", "brotli"].map((k) => f(d.downloads[k][id].total, 0))]),
  );
  out.hold = publicTable(
    "Update probe",
    Object.entries(d.hold).map(([key, v]) => [suiteNames[key], ...defaults.map((id) => v[id])]),
  );
  out.reuse = publicTable("Reused factory", [
    ["Exact outputs", ...defaults.map((id) => d.reuse[id].exact + "/" + d.reuse[id].n)],
  ]);
  for (const panel of ["capture", "program", "chromium-reply", "firefox-reply", "webkit-reply", "alternate-reply"]) {
    const ids = ["xterm", "coder", "wterm", "duplicate"];
    const keys = panel.endsWith("reply") ? workloadNames : cases;
    out[panel + "-pairs"] = table(
      ["VT.js minus peer, ms", "xterm.js", "ghostty-web", "wterm", "Same build"],
      keys.map((key) => {
        const samples = byBlock[panel][key];
        return [
          loadLabels[key],
          ...ids.map((id) => {
            const cmp = paired(samples.vt, samples[id]);
            return f(cmp.median) + " (" + cmp.lower + "/" + cmp.blocks + ")";
          }),
        ];
      }),
    );
  }
  return out;
}

if (import.meta.main) {
  const source = verifiedReport(process.argv[2]);
  for (const [key, text] of Object.entries(tables(source))) console.log(key + "\n\n" + text + "\n");
}
