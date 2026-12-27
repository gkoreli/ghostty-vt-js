// Produce publication tables directly from the checked logs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  agentLabels,
  browserNames,
  defaults,
  distribution,
  nodeNames,
  paired,
  pathLabels,
  verifiedReport,
} from "./summarize.mjs";
import { profiles, visible, workloadNames } from "./profiles.mjs";
import { echoPlan, plan } from "./pty.mjs";
import { engineFor, programSuites } from "./manifest.mjs";
import { contextScenes, scenes } from "./panes.mjs";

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
const captureCases = ["echo", ...cases];
const coverage = [...captureCases, "stream30", "stream120"];
const loadLabels = { ...pathLabels, quiet: "Quiet status response", busy: "Same pane streaming" };
const writeLabels = { ...pathLabels, redraw: "Full-screen redraws" };
const publicTable = (name, rows) => table([name, ...titles(defaults)], rows);

// These intervals share a controller clock. Arithmetic means of the
// consecutive intervals can be added, unlike quantiles from different trials.
export function stageRows(records, keys, stop) {
  const rows = [];
  for (const key of keys)
    for (const id of defaults) {
      const samples = [];
      for (const run of records) {
        if (run.arm !== id) continue;
        const group = plan(run.block, false, stop === "ack").find((g) => g.name === key);
        for (const entry of group.entries) {
          const sample = run.samples[entry.id];
          if (sample[stop] !== null) samples.push(sample);
        }
      }
      const mean = (fn) => (samples.length ? samples.reduce((sum, s) => sum + fn(s), 0) / samples.length : null);
      rows.push([
        loadLabels[key] + " · " + profiles[id].name,
        String(samples.length),
        ...[
          mean((s) => s.start),
          mean((s) => s.sent - s.start),
          mean((s) => s[stop] - s.sent),
          mean((s) => s[stop]),
        ].map((n) => f(n)),
      ]);
    }
  return table(["Mean time, ms", "Results", "Input", "PTY through last send", "After last send", "Total"], rows);
}

// Key timings use actual launch as their origin. Keep scheduling delay
// visible and independently check the traffic arriving during those keys.
function delivery(records) {
  const rows = [];
  for (const suite of [...programSuites, "capture"]) {
    const label = suiteNames[engineFor(suite)] + (suite === "capture" ? " capture" : " reply");
    for (const id of defaults) {
      const pages = records[suite].filter((p) => p.arm === id);
      const late = pages.flatMap((p) =>
        plan(p.block, false, suite !== "capture")
          .filter((g) => cases.includes(g.name) && g.name !== "open")
          .flatMap((g) => g.entries.map((e) => p.samples[e.id].late)),
      );
      const hz = (name) => {
        const rates = pages.map((p) => {
          const list = p.transport.background.filter(([key]) => key === name);
          return (1000 * (list.length - 1)) / (list.at(-1)[4] - list[0][4]);
        });
        return f(Math.min(...rates), 1) + "–" + f(Math.max(...rates), 1);
      };
      rows.push([
        label + " · " + profiles[id].name,
        metric(distribution(late)),
        hz("busy"),
        hz("neighbors"),
        f(Math.max(...pages.map((p) => p.transport.peak)) / 1024, 1),
      ]);
    }
  }
  return table(["Run", "Launch delay, ms", "Same pane, Hz", "Neighbors, Hz", "Peak socket buffer, KiB"], rows);
}

export function tables({ publicData: d, byBlock, study, dispatch, rendering, surface, panes, contexts }) {
  const b = d.browser;
  const out = {};
  const med = (s) => f(s.median);
  const pc = (part, n) => f((100 * part) / n, 1) + "%";
  out["program-stages"] = stageRows(study.records.program, cases.slice(1), "ack");
  out["capture-stages"] = stageRows(study.records.capture, cases.slice(1), "captured");
  out.delivery = delivery(study.records);
  const echoTimings = (id, suite) => {
    const samples = study.records[suite]
      .filter((r) => r.arm === id)
      .flatMap((row) => {
        if (suite === "echo") return row.samples.slice(echoPlan(row.block)[0].entries.length);
        return plan(row.block)
          .find((g) => g.name === "quiet")
          .entries.map((entry) => row.samples[entry.id]);
      })
      .filter((s) => s.captured !== null);
    return [
      profiles[id].name + " · " + (suite === "echo" ? "one byte" : "status"),
      String(samples.length),
      ...[(s) => s.start, (s) => s.sent, (s) => s.captured - s.sent, (s) => s.captured].map((t) =>
        med(distribution(samples.map(t))),
      ),
    ];
  };
  out.typing = table(
    ["Quiet key, ms", "Seen", "Input received", "Response sent", "After send", "Total"],
    defaults.flatMap((id) => [echoTimings(id, "echo"), echoTimings(id, "capture")]),
  );
  out.overlap = table(
    ["Terminal", "Chrome", "Firefox", "WebKit"],
    visible.map((id) => [
      profiles[id].name,
      ...programSuites.map((suite) =>
        ["busy", "neighbors"]
          .map((k) => {
            const rows = study.records[suite].filter((r) => r.arm === id);
            return rows.filter((r) => !r.unmatched?.includes(k)).length + "/" + rows.length;
          })
          .join(" · "),
      ),
    ]),
  );
  const observed = (values) => {
    const s = distribution(values);
    return f(s.median) + " (" + (s.observed ?? s.n) + "/" + s.n + ")";
  };
  out.panes = table(
    [
      "Foreground + neighbors",
      "Screencast",
      "Key to arrival",
      "Arrival to render event",
      "Key to render event",
      "Key command to image",
    ],
    scenes.flatMap((scene) =>
      ["event", "capture"].map((endpoint) => {
        const measured = panes[scene + "/" + endpoint].neighbors;
        return [
          scene
            .split("/")
            .map((s) => (s === "auto" ? "WebGL2" : "Canvas"))
            .join(" + "),
          endpoint === "event" ? "Off" : "On",
          med(distribution(measured.keys)),
          observed(measured.after),
          observed(measured.render),
          endpoint === "event" ? "—" : observed(measured.captured),
        ];
      }),
    ),
  );
  out.contexts = table(
    ["WebGL2 neighbors", "Foreground alpha", "Neighbor alpha", "Key to render event, ms", "Key command to image, ms"],
    contextScenes.map((scene) => {
      const [front, others] = scene.split("/");
      const observations = contexts.modes[scene + "/capture"].neighbors;
      return [
        (others === "rgba" ? "6" : others) + "/6",
        front === "rgba" ? "Yes" : "No",
        others === "0" ? "—" : others === "rgba" ? "Yes" : "No",
        observed(observations.render),
        observed(observations.captured),
      ];
    }),
  );
  out.surface = table(
    ["Setup", "Screencast before request", "Correct in screenshot", "Missing earlier, correct later"],
    visible.flatMap((id) =>
      ["fixed", "moving"].map((mode) => {
        const m = surface[mode][id];
        return [
          profiles[id].name + " · " + mode,
          m.early + "/" + m.n,
          m.exact + "/" + m.n,
          m.n === m.early ? "—" : m.later + "/" + (m.n - m.early),
        ];
      }),
    ),
  );
  out.overview = publicTable(
    "Key to captured output, ms",
    rows(
      ["echo", "quiet", "busy", "neighbors", "plain", "styled", "unicode", "redraw"],
      loadLabels,
      b.capture,
      defaults,
      (s) => med(s) + " (" + (s.observed ?? s.n) + "/" + s.n + ")",
    ),
  );
  out.host = publicTable("Node.js task", [
    ...rows(
      ["plain", "styled", "unicode", "redraw"],
      writeLabels,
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
  out.capture = publicTable("Captured output, ms", rows(captureCases, loadLabels, b.capture));
  out.targets = publicTable(
    "Time to cover 50% / 95%, ms",
    rows(coverage, loadLabels, b.capture, defaults, (s) => f(s.half) + " / " + f(s.ninetyFive)),
  );
  for (const endpoint of programSuites) {
    const title = suiteNames[engineFor(endpoint)] + " program reply, ms";
    out[endpoint] = publicTable(title, rows(cases, loadLabels, b[endpoint]));
  }
  out["command-pairs"] = table(
    ["Compared with", "Chrome", "Firefox", "WebKit", "All workload and block pairs"],
    ["xterm", "coder", "wterm", "addon", "wgpu"].map((id) => {
      const counts = programSuites.map((suite) => workloadNames.map((key) => d.pairs[suite][key][id]));
      const total = (group) => group.reduce((n, r) => n + r.lower, 0) + "/" + group.reduce((n, r) => n + r.blocks, 0);
      return [profiles[id].name, ...counts.map(total), total(counts.flat())];
    }),
  );
  out.coverage = publicTable(
    "Captured / offered",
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
    out[view + "-coverage"] = table(
      ["Captured / offered", ...titles(ids)],
      rows(coverage, loadLabels, b.capture, ids, (s) => (s.observed ?? s.n) + "/" + s.n),
    );
    for (const panel of ["capture", "program"]) {
      out[view + "-" + panel] = table(
        ["Workload, ms", ...titles(ids)],
        rows(panel === "capture" ? captureCases : cases, loadLabels, b[panel], ids),
      );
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
        rows(workloadNames, writeLabels, h[size].elapsedMs, defaults, (s) => metric(s, 3)),
      );
      out[rt + "-" + size + "-rate"] = publicTable(
        "Throughput, MiB/s",
        rows(workloadNames, writeLabels, h[size].throughputMiBs, defaults, med),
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
  out.repetitions = table(
    ["Task", "Node.js lower", "Node.js minimum / median", "Bun lower", "Bun minimum / median"],
    [
      ...workloadNames.map((key) => ["long", key, writeLabels[key]]),
      ...Object.entries(agentLabels).map(([key, label]) => ["agent", key, label]),
      ["memory", null, "RSS increase"],
    ].map(([category, key, label]) => [
      label,
      ...nodeNames.flatMap((rt) => {
        const group = d.repetitions[rt][category];
        const result = key === null ? group : group[key];
        return [
          result.lower + "/" + result.blocks,
          key === null ? "—" : f(result.minimum) + "× / " + f(result.median) + "×",
        ];
      }),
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
  const optionsOnly = visible.filter((id) => profiles[id].option);
  out["hold-options"] = table(
    ["Update probe", ...titles(optionsOnly)],
    Object.entries(d.hold).map(([key, v]) => [suiteNames[key], ...optionsOnly.map((id) => v[id])]),
  );
  out.snapshot = table(
    ["Current at parse completion", ...Object.keys(rendering.browsers).map((name) => suiteNames[name])],
    visible.map((id) => [
      profiles[id].name,
      ...Object.values(rendering.browsers).map(({ results }) => {
        const checks = Object.values(results.find((r) => r.id === id).checks);
        const sum = (key) => checks.reduce((total, check) => total + check[key], 0);
        return sum("currentAtCompletion") + "/" + sum("count");
      }),
    ]),
  );
  out.dispatch = table(
    ["Browser and terminal", "Idle", "After key", "Idle, split", "After key, split"],
    Object.entries(dispatch).flatMap(([browser, observations]) =>
      visible.map((id) => [
        suiteNames[browser] + " · " + profiles[id].name,
        ...Object.values(observations[id]).map(({ inline, n }) => inline + "/" + n),
      ]),
    ),
  );
  out.reuse = publicTable("Reused factory", [
    ["Exact outputs", ...defaults.map((id) => d.reuse[id].exact + "/" + d.reuse[id].n)],
  ]);
  for (const panel of ["capture", ...programSuites, ...browserNames.map((name) => name + "-reply")]) {
    const ids = ["xterm", "coder", "wterm", "duplicate"];
    const keys = panel.endsWith("reply") ? workloadNames : panel === "capture" ? captureCases : cases;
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

export function verifyPublication() {
  const report = verifiedReport();
  assert.deepEqual(
    JSON.parse(readFileSync("docs/benchmarks/terminals/charts.json", "utf8")),
    report.publicData,
    "Stale chart data. Rebuild with bun scripts/check-peers.mjs --json > docs/benchmarks/terminals/charts.json",
  );
  const documents = ["docs/benchmarks/terminals.md", "docs/benchmarks/terminals/results.md"].map((file) =>
    readFileSync(file, "utf8"),
  );
  const readmes = ["README.md", "packages/ghostty-vt-js/README.md"].map((file) => readFileSync(file, "utf8"));
  const pkg = JSON.parse(readFileSync("packages/ghostty-vt-js/package.json", "utf8"));
  for (const [name, expected] of Object.entries(tables(report))) {
    const message = "Stale comparison table " + name + ". Run bun scripts/peers/tables.mjs";
    if (name === "overview" || name === "host") {
      if (pkg.version === report.publicData.profiles.vt.version)
        for (const readme of readmes) assert(readme.includes(expected), message);
    } else
      assert(
        documents.some((doc) => doc.includes(expected)),
        message,
      );
  }
  return report.publicData;
}

if (import.meta.main) {
  const source = verifiedReport(process.argv[2]);
  for (const [key, text] of Object.entries(tables(source))) console.log(key + "\n\n" + text + "\n");
}
