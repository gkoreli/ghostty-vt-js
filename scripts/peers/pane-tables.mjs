// A development study with one packed VT.js build. It cannot feed the published-package charts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../benchmark-canvas.mjs";
import { grid, seeds } from "./profiles.mjs";
import { plan } from "./pty.mjs";
import { browsers } from "./manifest.mjs";
import { verifyCoalescing } from "./pane-coalescing.mjs";
import { verifyCopies } from "./pane-copies.mjs";
import { verifyReplyPaths } from "./pane-replies.mjs";
import { checkDelivery, recordingRows, readStudy } from "./verify.mjs";
import {
  blockDifferences,
  collect,
  median,
  paired,
  pathLabels,
  distribution,
  downloadTables,
  captureTargets,
} from "./summarize.mjs";
import { presentations, peers, featured, setups as arms, names, hundredths as f } from "./pane-setups.mjs";
import { switches, paneArms as traced, verifyFrameTraces } from "./frame-trace.mjs";
import { ratePairs, surfaceModes, surfacePairs, verifyRates, verifySurfaces } from "./pane-surfaces.mjs";
import { cadences, streamRates, verifyStreams } from "./pane-streams.mjs";
import { drawModes, verifyDrawOrder } from "./draw-order.mjs";
import { panePlot } from "./pane-plot.mjs";
import { panePage } from "./pane-page.mjs";
import { verifyCpu } from "./stream-cpu.mjs";
import { sites, verifyHosts } from "./pane-host.mjs";
import { allGpuArms as gpuArms, verifyUploads } from "./pane-uploads.mjs";

export const paneArchive = "docs/benchmarks/webgl2-panes";
export const paneSuites = ["capture", "program", "program-firefox", "program-webkit"];
export const paneRecordings = [
  "frames",
  "streams",
  "surfaces",
  "rates",
  "coalescing",
  "draw",
  "cpu",
  "host",
  "uploads",
  ...browsers.map((engine) => "replies-" + engine),
  ...browsers.map((engine) => "copies-" + engine),
  ...paneSuites.flatMap((suite) => seeds.map((_, i) => suite + "-" + (i + 1))),
];

export function recordingHashes(dir) {
  const files = ["manifest.json", ...paneRecordings.map((name) => name + ".jsonl.gz")];
  return Object.fromEntries(files.map((file) => [file, hash(readFileSync(join(dir, file)))]));
}

const runs = [...arms, ...presentations.map((p) => p.repeat)];
const comparisons = (repeat) => [...peers, "canvas", "xterm", "wterm", repeat];
const time = (d) => f(d.median) + " / " + f(d.p95);
const imageTime = (d) => f(d.half) + " / " + f(d.ninetyFive);
const fraction = (d) => (d.observed ?? d.n) + "/" + d.n;
const table = (head, rows) =>
  [head, head.map((_, i) => (i ? "---:" : "---")), ...rows].map((cells) => "| " + cells.join(" | ") + " |").join("\n");
const line = (label, fn) => [label, ...arms.map(fn)];
const byEngine = ["Chrome", "Firefox", "WebKit"];

function neighborKeys(page, ask) {
  const group = plan(page.block, false, ask).find((g) => g.name === "neighbors");
  return group.entries.map(({ id }) => page.samples[id]);
}

// Both recorded clock endpoints have microsecond precision. Recover the
// integer difference before checking the threshold or displaying a maximum.
export function reportDelays(stages) {
  const micros = stages.map((s) => Math.round(s.report * 1000));
  return { long: micros.filter((t) => t >= 1000).length, max: Math.max(...micros) / 1000 };
}

export function replyOrder(stages) {
  const deltas = stages.map((s) => Math.round(s.fromReturn * 1000));
  const after = deltas.filter((t) => t > 0);
  return {
    call: distribution(stages.map((s) => s.call)),
    earlier: deltas.filter((t) => t < 0).length,
    tied: deltas.filter((t) => t === 0).length,
    later: after.length,
    gap: distribution(after.map((t) => t / 1000)),
  };
}

function summarizeReplies(pages, index) {
  const setups = Object.fromEntries(
    traced.map((id) => {
      const all = pages.filter((p) => p.arm === id);
      const valid = all.filter((p) => p.matched).length;
      const times = all.flatMap((p) => p.stages);
      // Withhold the entire group when the prescribed load missed even one block.
      const interval = (measure) => distribution(times.map((s) => (valid === all.length ? measure(s) : null)));
      return [
        id,
        {
          valid,
          blocks: all.length,
          input: interval((s) => s.input),
          trip: interval((s) => s.trip),
          before: interval((s) => s.input + s.trip),
          report: interval((s) => s.report),
          delays: valid === all.length ? reportDelays(times) : null,
          order: valid === all.length ? replyOrder(times) : null,
          total: interval((s) => s.total),
        },
      ];
    }),
  );
  return { name: byEngine[index], setups, overrun: Math.max(...pages.map((p) => p.overrun)) };
}

function browserReplies(groups) {
  const excess = groups.map(({ name, overrun }) => name + " " + overrun.toFixed(3) + " ms");
  const rows = groups.flatMap(({ name, setups }) =>
    traced.map((id) => {
      const d = setups[id];
      return [
        name + " · " + names[id],
        d.valid + "/" + d.blocks,
        time(d.input),
        time(d.trip),
        time(d.before),
        time(d.report),
        d.delays ? d.delays.long + "/" + d.report.n : "—",
        d.delays ? d.delays.max.toFixed(3) : "—",
        time(d.total),
      ];
    }),
  );
  const orderRows = groups.flatMap(({ name, setups }) =>
    traced.map((id) => {
      const { order } = setups[id];
      return [
        name + " · " + names[id],
        ...(order
          ? [time(order.call), order.earlier, order.tied, order.later, order.later ? time(order.gap) : "—"]
          : Array(5).fill("—")),
      ];
    }),
  );
  return [
    "### How much time remained after the output arrived?",
    "A separate short run follows the key and the program’s response on the browser’s own clock. We kept the same PTY and verified every reply. Key handling starts at trusted keydown and ends at the call to send the key. The trip includes the local program and the wait for the browser to deliver its output. Key to output spans those two intervals for each key. The report interval starts just before calling write and stops at the call to send the correct cursor report. Pairs give the median / 95th percentile. The count and maximum make occasional long waits visible even when they affect fewer than 5% of keys.",
    table(
      [
        "Setup",
        "Matched blocks",
        "Key handling, ms",
        "Trip, ms",
        "Key to output, ms",
        "Report, ms",
        "Report ≥ 1 ms",
        "Max report, ms",
        "Key to report, ms",
      ],
      rows,
    ),
    "Each setup scheduled 192 keys against six streams, across twelve blocks. A load mismatch withholds all timing columns for that setup. The last column covers the entire browser interval. The controller’s command, the return to the program and the final acknowledgement fall outside it. These results never enter the main comparison.",
    "### Did the reply leave before write returned?",
    "The host called write with the bytes alone, without a completion callback. We bracketed the foreground call in the socket handler and recorded when the host began sending the reply. Compare the send timestamp with the timestamp immediately after the call. An earlier timestamp can show synchronous handling. Equal clock readings leave the order unknown.",
    table(["Setup", "Call bracket, ms", "Earlier", "Equal", "Later", "After return, ms"], orderRows),
    "The time columns give the median / 95th percentile. The last column includes only positive delays after return. Queuing and parsing can both contribute. Neither bracket measures paint.",
    `Browser clock precision can hide short intervals. We checked each measured duration against the enclosing interval on the controller for the key, the reply and the whole round trip. Across all typed keys, the largest excess over the enclosing time was ${excess.join(", ")}. Zero means the browser interval always fit to the precision shown.`,
  ].join("\n\n");
}

const pairedTimeAndCount = (p) => (p.blocks ? f(p.median) + " (" + p.lower + "/" + p.blocks + ")" : "—");
const blockRange = (p) => (p.blocks ? f(p.low) + " to " + f(p.high) : "—");

const bridgeLabels = ["Key to bridge", "PTY output", "Return report", "Confirmation"];
const bridgeIntervals = [(s) => s.start, (s) => s.sent - s.start, (s) => s.reply - s.sent, (s) => s.ack - s.reply];

// Select by confirmed latency once. Ranking each stage separately would
// combine pieces of different commands into a synthetic response.
export function slowestReplies(samples) {
  assert(samples.length && samples.length % 20 === 0);
  const selected = samples.toSorted((a, b) => b.key.ack - a.key.ack).slice(0, samples.length / 20);
  const mean = (measure) => selected.reduce((n, s) => n + measure(s.key), 0) / selected.length;
  const intervals = bridgeIntervals.map(mean);
  const total = mean((s) => s.ack);
  assert(Math.abs(intervals.reduce((a, b) => a + b, 0) - total) < 0.001);
  return { blocks: new Set(selected.map((s) => s.block)).size, intervals, total };
}

function programLegs(records, tables, blocks) {
  const tails = [];
  const rows = paneSuites.slice(1).flatMap((suite, i) =>
    arms.map((arm) => {
      const label = byEngine[i] + " · " + names[arm];
      if (tables[suite].neighbors[arm].missedBlocks) {
        tails.push([label, ...Array(6).fill("—")]);
        return [label, ...Array(7).fill("—")];
      }
      const series = blocks[suite].neighbors;
      const samples = records[suite]
        .filter((row) => row.arm === arm)
        .flatMap((row) => neighborKeys(row, true).map((key) => ({ block: row.block, key })));
      assert.equal(samples.length, 320);
      const tail = slowestReplies(samples);
      tails.push([label, tail.blocks, ...tail.intervals.map(f), f(tail.total)]);
      const ms = (measure) => f(median(samples.map((s) => measure(s.key))));
      return [
        label,
        ...bridgeIntervals.map(ms),
        ms((s) => s.dispatch),
        ...presentations.map(({ id }) => (arm === id ? "—" : pairedTimeAndCount(paired(series[id], series[arm])))),
      ];
    }),
  );
  return [
    "### Where did the program wait?",
    "The first four columns split the round trip at the PTY bridge. They run from issuing a key to receiving it at the bridge, from there to sending the program’s output, from that send to receiving the terminal’s cursor report and finally to receiving the program’s confirmation. The third interval includes both directions of the WebSocket trip, browser scheduling and terminal work. No image is required.",
    table(["Setup", ...bridgeLabels, "Key handling", "Default minus setup", "Offscreen minus setup"], rows),
    "Times are medians in milliseconds. Each part has its own distribution, so the medians need not sum to the overall median. Key handling measures the browser interval from keydown to the terminal’s input event. It falls within the first interval. The final two columns compare the complete round trip at matching positions. Each shows the paired median and the count of blocks where the named VT.js WebGL2 mode was earlier.",
    "### Where did the slowest replies wait?",
    "For each setup and browser, take the 16 slowest of the 320 confirmed responses under load, breaking ties in recording order. The table shows the number of blocks represented and the **mean milliseconds** for those exact commands. The four stages sum to the mean total before rounding. Use the percentile table above to compare how often a delay occurred.",
    table(["Setup", "Blocks", ...bridgeLabels, "Total"], tails),
    "These groups contain different commands. A long return interval could include waiting for the browser to receive the message. The separate browser-clock experiment below times that boundary directly.",
  ].join("\n\n");
}

function copyTables(groups) {
  const rows = groups.flatMap((group, i) =>
    [false, true].map((measured) => {
      const pages = group.filter((p) => (p.durations !== undefined) === measured);
      const observed = pages.filter((p) => p.matched).length;
      const middle = (fn) => f(median(pages.map(fn)));
      const cells = [
        byEngine[i],
        measured ? "Timed" : "Ordinary",
        observed + "/" + pages.length,
        middle((p) => p.span),
        middle((p) => p.elapsed),
      ];
      if (!measured) return [...cells, "—", "—", "—"];
      const d = distribution(pages.flatMap((p) => p.durations));
      return [
        ...cells,
        middle((p) => (100 * p.inside) / p.elapsed),
        d.n,
        d.median.toFixed(3) + " / " + d.p95.toFixed(3),
      ];
    }),
  );
  const sizes = [...new Set(groups.flat().flatMap((p) => p.sizes ?? []))];
  return [
    "### How long did the shared WebGL2 copies take?",
    "This diagnostic uses wterm WebGL2 alone. We ran the short PTY test with and without timing its calls to drawImage. Each browser ran four pairs in alternating order. Both conditions record WebSocket events. The timed run forwards every call and measures elapsed time inside copies from the WebGL surface to each visible canvas.",
    table(
      [
        "Browser",
        "Copy calls",
        "Matched load",
        "Issue span, ms",
        "Window, ms",
        "In copies, %",
        "Calls",
        "Time per call, ms",
      ],
      rows,
    ),
    "Issue span covers the first through last command in the group of 16. The diagnostic window starts with the first load message delivered to the page. It ends at the last write of neighbor output or the outgoing final report, whichever came later. We count time inside the calls that overlaps that window. These three columns are page medians.",
    `We verified a single WebGL source per instrumented page, with recorded dimensions of ${sizes.join(", ")} pixels, and copies to all seven panes. The final two columns count whole calls in the window and give their median / 95th percentile. The browser clock can round short calls to zero. A synchronous call can include waits for work submitted earlier. This test cannot separate driver, graphics processor and browser costs, and it contributes no points to the latency comparison.`,
  ].join("\n\n");
}

function replyWorkloads(t) {
  const kinds = ["open", "quiet", "busy", "neighbors", "plain", "styled", "unicode", "redraw"];
  return [
    "### Program responses by workload",
    "These are the median / 95th percentile milliseconds to a confirmed cursor report. The opening banner starts at navigation. Other rows start with a key command. Each setup has 20 openings, 320 requests per interactive status row and 160 per large command. We withhold all timings for a row and setup if any block missed the required background load. Every reply still has to be correct.",
    ...paneSuites.slice(1).map((suite, i) =>
      [
        "<details>\n<summary>" + byEngine[i] + " · eight workloads</summary>",
        table(
          ["Workload", ...arms.map((id) => names[id])],
          kinds.map((k) => line(pathLabels[k], (id) => time(t[suite][k][id]))),
        ),
        "</details>",
      ].join("\n\n"),
    ),
  ].join("\n\n");
}

// Diagnose invalid timing groups without turning their residual, unloaded keys into a score.
function loadCoverage(records) {
  const rows = [];
  for (const [i, suite] of paneSuites.slice(1).entries()) {
    for (const arm of arms) {
      const pages = records[suite].filter((r) => r.arm === arm);
      const valid = pages.filter((p) => !p.unmatched?.includes("neighbors")).length;
      if (valid === pages.length) continue;
      const overAll = (measure) =>
        f(
          median(
            pages.map((page) => {
              const inputs = neighborKeys(page, true);
              const end = page.transport.background.filter((row) => row[0] === "neighbors").at(-1);
              return measure(inputs[0], inputs.at(-1), end);
            }),
          ),
        );
      rows.push([
        byEngine[i] + " · " + names[arm],
        valid + "/" + pages.length,
        overAll((first, last) => last.at - last.late - (first.at - first.late)),
        overAll((first, last) => last.at - first.at),
        overAll((_, last, end) => last.at - end[2]),
        overAll((_, last, end) => last.keyAt - end[4]),
      ]);
    }
  }
  if (!rows.length) return "Every six-neighbor program run had background messages spanning the keys.";
  return [
    "### Why was a result withheld?",
    "The controller requests 16 keys against a fixed schedule. A slow key dispatch can move later commands past the last load message. We require overlap both where the controller sends the messages and where the browser receives them. The table shows medians across every block of the affected setup. The last two columns measure the final key relative to the last load message on each clock. A positive gap means the key came later.",
    table(
      [
        "Setup",
        "Matched blocks",
        "Scheduled span, ms",
        "Issued span, ms",
        "After last send, ms",
        "After last receipt, ms",
      ],
      rows,
    ),
    "These gaps describe the run, including the automation and browser. They cannot isolate a parser or renderer cost. The recordings retain every request and reply.",
  ].join("\n\n");
}

const share = (cost, key) => (cost.counters[key] === null ? null : (100 * cost.counters[key]) / cost.elapsed);

function cycleTable(program, blocks) {
  const cpu = Object.fromEntries(
    runs.map((id) => [id, program.filter((p) => p.arm === id).map((row) => [share(row.cost, "thread")])]),
  );
  const series = [blocks.capture.neighbors, blocks.program.neighbors, cpu];
  return [
    "### Did both cycles agree?",
    "The cells show the paired medians for **cycle one / cycle two**, ten blocks each. Negative values favor the named VT.js mode. CPU is the renderer main thread’s share of one core. A cycle can have a different sign from the combined estimate.",
    ...presentations.flatMap(({ id: base, repeat }) => {
      const rows = comparisons(repeat).map((id) => [
        names[id],
        ...series.map((data) => paired(data[base], data[id]).halves.map(f).join(" / ")),
      ]);
      const absolute = series.map((data) => {
        const { perBlock } = blockDifferences(data[base], data[repeat]);
        const values = perBlock.filter((v) => v !== null).map(Math.abs);
        return f(distribution(values).median);
      });
      return [
        table([names[base] + " minus setup", "Image, ms", "Reply, ms", "Thread CPU, percentage points"], rows),
        `For **${names[base]}** the median absolute difference from its own repeat was **${absolute[0]} ms for the image**, **${absolute[1]} ms for the reply** and **${absolute[2]} percentage points of CPU**.`,
      ];
    }),
    "The repeat estimates use absolute differences between paired block results, before opposite signs can cancel. They describe repeatability on this machine.",
  ].join("\n\n");
}

function clockTables(program) {
  const windows = (id) => program.filter((row) => row.arm === id).map((row) => row.cost);
  const values = (id, key) =>
    windows(id).map((cost) => (key === "layouts" || key === "restyles" ? cost.counters[key] : share(cost, key)));
  const render = (id, key) => {
    const samples = values(id, key);
    return samples.includes(null) ? "—" : time(distribution(samples));
  };
  const wins = (base, id) => {
    const series = (name) => values(name, "thread").map((value) => [value]);
    const p = paired(series(base), series(id));
    return p.blocks ? p.lower + "/" + p.blocks : "—";
  };
  return [
    "## CPU and layout while the neighbors streamed",
    "In the same two-second windows, Chrome reported CPU time for the renderer main thread and the whole renderer process. Percentages use one core as 100%. The process includes other renderer threads. GPU and host costs are outside these numbers. A missing clock produces a dash. The last two columns count blocks where the named VT.js WebGL2 mode used less main-thread CPU time per second than the listed setup.",
    table(
      [
        "Setup",
        "Thread CPU, %",
        "Process CPU, %",
        "Script time, %",
        "Layouts",
        "Style recalculations",
        "Lower for default",
        "Lower for offscreen",
      ],
      runs.map((id) => [
        names[id],
        render(id, "thread"),
        render(id, "process"),
        render(id, "scripts"),
        render(id, "layouts"),
        render(id, "restyles"),
        ...presentations.map(({ id: base }) => (id === base ? "—" : wins(base, id))),
      ]),
    ),
    "The main-thread task fraction above measures elapsed time inside tasks. It includes periods when a task could not run on a CPU. Script time is the fraction of elapsed time inside scripts. Thread CPU measures time spent executing, including work outside those tasks.",
    "Both CPU experiments include a window animation callback that records intervals throughout the sample. The main latency measurements run without that monitor.",
    deliveryTable(runs, windows),
  ].join("\n\n");
}

function deliveryTable(ids, windows) {
  const rows = ids.map((id) => {
    const samples = windows(id).map(checkDelivery);
    return [
      names[id],
      samples.reduce((n, s) => n + s.delivered, 0) + "/" + samples.length * 120,
      samples.filter((s) => s.delivered === 120).length + "/" + samples.length,
      f(median(samples.map((s) => s.remaining))),
      f(Math.min(...samples.map((s) => s.remaining))),
    ];
  });
  return [
    "Each packet calls all six terminals. A packet counts here when the browser started and finished those calls inside the CPU sample. The last columns show how much time was left after the last call returned. Negative values mean it returned after sampling ended. A queued write can still be waiting for parsing or paint.",
    table(["Setup", "Packets in window", "All 120", "Median left, ms", "Least left, ms"], rows),
  ].join("\n\n");
}

function sharedThreadTables(all) {
  return [
    "## CPU on the same renderer thread",
    "In a separate control, four same-origin frames each show seven terminals. All stay visible. Only the six neighbors in one frame receive output at a time. Each browser visits the setups in balanced order and then in reverse. Every visit gets 36 warmups and 120 scheduled updates per pane over two seconds.",
    "Each VT.js WebGL2 mode runs in its own set of 16 browsers with the same three peers. The order of the two modes alternates between blocks. We average the CPU percentages of the two visits before comparing setups within each browser. Repeat gap is the absolute difference between the two thread CPU readings in percentage points. The final column gives the median paired difference in points and how many blocks favored the named VT.js mode.",
    ...presentations.map(({ id }) =>
      cpuComparison(
        all.filter((p) => p.windows.some((w) => w.arm === id)),
        id,
      ),
    ),
  ].join("\n\n");
}

function cpuComparison(pages, mode) {
  const ids = [mode, ...peers];
  const describe = (values) => (values.includes(null) ? "—" : time(distribution(values)));
  const clocks = (arm, key) =>
    pages.map((page) => page.windows.filter((w) => w.arm === arm).map((w) => share(w.cost, key)));
  const means = (pairs) => pairs.map((pair) => (pair.includes(null) ? null : (pair[0] + pair[1]) / 2));
  const base = means(clocks(mode, "thread"));
  const rows = ids.map((id) => {
    const pairs = clocks(id, "thread");
    const thread = means(pairs);
    const repeat = pairs.map(([a, b]) => (a === null || b === null ? null : Math.abs(a - b)));
    const matched = paired(
      base.map((v) => [v]),
      thread.map((v) => [v]),
    );
    return [
      names[id],
      describe(thread),
      describe(means(clocks(id, "process"))),
      describe(repeat),
      id === mode || !matched.blocks ? "—" : f(matched.median) + " (" + matched.lower + "/" + matched.blocks + ")",
    ];
  });
  const idle = pages.flatMap((p) => [p.before, p.after]).map((w) => share(w, "thread"));
  const windows = pages.flatMap((p) => p.windows);
  const spans = windows.map(({ receipts }) => receipts.at(-1)[1] - receipts[36][1]);
  return [
    "### " + names[mode] + " with three peers",
    table(["Setup", "Thread CPU, %", "Process CPU, %", "Repeat gap", "VT.js minus peer"], rows),
    `Across ${windows.length} visits, the measured packets took ${f(Math.min(...spans))}–${f(Math.max(...spans))} ms from first to last delivery. The target for 119 intervals was 1983.33 ms. With output stopped, thread CPU was ${describe(idle)}%. We include the cost of the other idle applications throughout.`,
    deliveryTable(ids, (id) => windows.filter((w) => w.arm === id).map((w) => w.cost)),
  ].join("\n\n");
}

function pairedTime(a, b) {
  const p = paired(a, b);
  const n = a.reduce((n, page) => n + page.length, 0);
  return f(p.median) + " (" + p.lower + "/" + p.blocks + " blocks, " + p.kept + "/" + n + " pairs)";
}

function schedulingTable(groups) {
  const interval = (z, key) => time(distribution(z.flatMap((p) => p[key])));
  return [
    "<details>\n<summary>Did the messages arrive at the requested spacing?</summary>",
    "These are the median / 95th percentile delays relative to the controller’s send deadlines and the gaps between adjacent messages as the browser received them. Negative delays mean the send started early. The simultaneous schedule puts six messages at one deadline. The staggered schedule sets deadlines 2.78 ms apart.",
    table(
      ["Setup", "Load", "Send delay, ms", "Receipt gap, ms"],
      groups.map(([name, load, z]) => [name, load, interval(z, "late"), interval(z, "spacing")]),
    ),
    "</details>",
  ].join("\n\n");
}

function progressTables(data) {
  const render = (mode) => {
    const rows = traced.map((id) => {
      const pages = data.filter((p) => p.mode === mode && p.arm === id);
      const keys = pages.flatMap((p) => p.visible);
      const panes = pages.flatMap((p) => p.counts);
      const ages = pages.flatMap((p) => p.ages);
      const seen = pages.flatMap((p) => p.delays);
      return [
        names[id],
        time(distribution(pages.flatMap((p) => p.delivery))),
        imageTime(captureTargets(keys)) + " (" + fraction(distribution(keys)) + ")",
        seen.length + "/" + panes.reduce((n, p) => n + p.n, 0),
        time(distribution(seen)),
        imageTime(captureTargets(ages)) + " (" + fraction(distribution(ages)) + ")",
        panes.filter((p) => p.final).length + "/" + panes.length,
      ];
    });
    return table(
      [
        "Setup",
        "Delivery, ms",
        "Key to image, ms",
        "Updates seen",
        "Update to image, ms",
        "Age at key command, ms",
        "Finals seen",
      ],
      rows,
    );
  };
  const late = (mode) => time(distribution(data.filter((p) => p.mode === mode).flatMap((p) => p.late)));
  const spacing = (mode) => time(distribution(data.filter((p) => p.mode === mode).flatMap((p) => p.spacing)));
  const invalid = data.reduce((n, p) => n + p.invalid, 0);
  return [
    "## What could we see in the other panes?",
    "A separate Chrome run sent each neighbor its own message, 60 times a second. Every message changed nine text rows and a row of colored cells encoding the pane and update number. We decoded all seven panes from the same images after the screencast stopped. Delivery measures browser keydown to the start of the foreground answer's WebSocket handler.",
    "**Six messages due together each tick**",
    render(cadences[0]),
    "**Six messages evenly spaced within each tick**",
    render(cadences[1]),
    "<details>\n<summary>Paired differences for VT.js OffscreenCanvas</summary>",
    "Match the same key and pane in each block, then subtract the listed setup’s time from the OffscreenCanvas time. Negative values favor OffscreenCanvas. Parentheses count blocks with lower times and matching positions with observations on both pages. Age comparisons use only positions with a known age in both setups.",
    table(
      ["Offscreen minus setup", "Messages", "Foreground image, ms", "Neighbor age, ms"],
      cadences.flatMap((mode) => {
        const samples = (id, key) => data.filter((p) => p.arm === id && p.mode === mode).map((p) => p[key]);
        return traced
          .filter((id) => id !== "offscreen")
          .map((id) => [
            names[id],
            mode,
            ...["visible", "ages"].map((key) => pairedTime(samples("offscreen", key), samples(id, key))),
          ]);
      }),
    ),
    "</details>",
    schedulingTable(
      cadences.flatMap((mode) =>
        traced.map((id) => [names[id], mode, data.filter((p) => p.arm === id && p.mode === mode)]),
      ),
    ),
    "Update time runs from the send to the first capture of that state and includes only states we saw. The count includes the lead-in and the tail of each stream. Age asks how old the latest captured state of each neighbor was at every foreground key command, measured from that state’s send. The counts in parentheses show how many attempts had an image or a known age. Age and key times use the 50% / 95% ranks over all attempts, including misses. Finals count the panes whose last state appeared.",
    `The browser received adjacent messages ${spacing(cadences[0])} ms apart in the first condition and ${spacing(cadences[1])} ms apart in the second. The schedule specifies send deadlines. It cannot fix the arrival time of an individual message.`,
    `The controller sent the messages with a delay of ${late(cadences[0])} ms together and ${late(cadences[1])} ms staggered, relative to the intended schedule. We counted ${invalid} undecodable stripes after calibration. Missing intermediate states can reflect coalescing or capture gaps. These counts cannot tell us how many physical frames the display showed.`,
  ].join("\n\n");
}

const surfaceLabel = (front, side) =>
  front === side
    ? names[front]
    : front === "vt"
      ? "VT.js offscreen on six neighbors"
      : "VT.js offscreen on active pane";

const pagesFor = (data, mode, front, side) =>
  data.filter((p) => p.mode === mode && p.arm === front && p.neighbor === side);
const trafficTitles = {
  ...Object.fromEntries(streamRates.map((rate) => [rate, rate + " updates per second per pane"])),
  broadcast: "One message for all panes",
  staggered: "Six staggered messages",
  "on-demand": "Six messages together",
  continuous: "Six together with host animation",
};

// Estimate the remaining time after receipt without matching absolute clocks.
// The command-to-keydown delay could use any part of the trip to the bridge.
// Allow a further 0.2 ms per page interval for clock precision, as in the traces.
function afterDelivery(pages, latest) {
  return pages.map(({ visible, delivery, toBridge }) =>
    visible.map((image, i) => {
      if (image === null) return null;
      const rest = image - delivery[i];
      assert(rest >= -0.2 && toBridge[i] >= 0 && toBridge[i] <= image, "Inconsistent input and capture clocks");
      return latest ? rest + 0.2 : Math.max(0, rest - toBridge[i] - 0.2);
    }),
  );
}

// Check every layout in both balanced cycles. Picking a layout from its pooled
// median can hide a reversal in the matching positions of the second cycle.
export function pairSurfaceLayout(data, mode, front, side, peer) {
  const trial = pagesFor(data, mode, front, side);
  const reference = pagesFor(data, mode, peer, peer);
  assert(trial.length && trial.length % 2 === 0, "Both layout cycles are required");
  for (const group of [trial, reference]) {
    assert.deepEqual(
      group.map((p) => p.block),
      Array.from({ length: trial.length }, (_, i) => i),
      "Unmatched surface blocks",
    );
  }
  const gap = (key) =>
    paired(
      trial.map((p) => p[key]),
      reference.map((p) => p[key]),
    );
  return {
    delivery: gap("delivery"),
    image: gap("visible"),
    after: [false, true].map((high) => paired(afterDelivery(trial, high), afterDelivery(reference, !high)).median),
    ages: mode === "broadcast" ? null : gap("ages"),
  };
}

function layoutTables(data) {
  const choices = [
    ["None", "vt", "vt"],
    ["All seven", "offscreen", "offscreen"],
    ["Active only", "offscreen", "vt"],
    ["Neighbors only", "vt", "offscreen"],
  ];
  return [
    "### How did each layout compare with the other libraries?",
    "We looked at the first cycle to see whether the choice of panes mattered with a continuous animation loop. We then checked all four layouts against each library in both cycles. These are the same 512 visits as above.",
    "Subtract the peer’s time from the VT.js time at matching positions. Negative values favor VT.js. The first two time columns give the paired median and the number of blocks that favored VT.js. The next column gives the median image difference in the first and second cycles of eight blocks each. There are up to 256 image pairs and 1,536 age pairs per row. Age uses matching keys and panes. A broadcast carries no age marker.",
    "After delivery estimates the part of the image gap left after the WebSocket handler gets the bytes. We vary the unknown delay to keydown over its entire possible range and allow for clock precision. A range containing zero leaves the direction uncertain. The [timing assumptions](README.md#how-much-of-the-gap-remained-after-delivery) address alignment of the clocks. Sampling uncertainty is separate.",
    ...peers.flatMap((peer) => {
      const rows = surfaceModes.flatMap((mode) =>
        choices.map(([label, front, side]) => {
          const { delivery, image, ages, after } = pairSurfaceLayout(data, mode, front, side, peer);
          return [
            trafficTitles[mode],
            label,
            pairedTimeAndCount(delivery),
            pairedTimeAndCount(image),
            image.halves.map(f).join(" / "),
            image.kept,
            after[0] === null ? "—" : after.map(f).join(" to "),
            ages ? f(ages.median) + " (" + ages.kept + ")" : "—",
          ];
        }),
      );
      return [
        "<details>\n<summary>VT.js WebGL2 minus " + names[peer] + "</summary>",
        table(
          [
            "Traffic",
            "Offscreen panes",
            "Delivery, ms",
            "Image, ms",
            "Image by cycle, ms",
            "Image pairs",
            "After delivery, ms",
            "Age, ms (pairs)",
          ],
          rows,
        ),
        "</details>",
      ];
    }),
  ];
}

function presentationRows(data, modes, pairs) {
  const byTraffic = modes.flatMap((mode) => {
    const shared = mode === "broadcast";
    const heading = ["Setup", "Delivery, ms", "Key to image, ms"];
    if (!shared) heading.push("Age, ms", "Updates seen", "Finals seen");
    if (mode === "continuous") heading.push("Host callbacks");
    const rows = pairs.map(([front, side]) => {
      const z = pagesFor(data, mode, front, side);
      const keys = z.flatMap((p) => p.visible);
      const cells = [
        surfaceLabel(front, side),
        time(distribution(z.flatMap((p) => p.delivery))),
        imageTime(captureTargets(keys)) + " (" + fraction(distribution(keys)) + ")",
      ];
      if (!shared) {
        const counts = z.flatMap((p) => p.counts);
        const ages = z.flatMap((p) => p.ages);
        cells.push(
          imageTime(captureTargets(ages)) + " (" + fraction(distribution(ages)) + ")",
          counts.reduce((n, c) => n + c.seen, 0) + "/" + counts.reduce((n, c) => n + c.n, 0),
          counts.filter((c) => c.final).length + "/" + counts.length,
        );
      }
      if (mode === "continuous") cells.push(f(median(z.map((p) => p.ticks))));
      return cells;
    });
    return ["### " + trafficTitles[mode], table(heading, rows)];
  });
  const mixed = modes.flatMap((mode) => {
    const target = pagesFor(data, mode, "vt", "offscreen");
    return pairs
      .filter(([front, side]) => !(front === "vt" && side === "offscreen"))
      .map(([front, side]) => {
        const compared = pagesFor(data, mode, front, side);
        const diff = (key) =>
          pairedTime(
            target.map((p) => p[key]),
            compared.map((p) => p[key]),
          );
        return [
          trafficTitles[mode],
          surfaceLabel(front, side),
          diff("visible"),
          mode === "broadcast" ? "—" : diff("ages"),
        ];
      });
  });
  return [
    ...byTraffic,
    "<details>\n<summary>What if only the neighbors use OffscreenCanvas?</summary>",
    "The active terminal keeps default WebGL2. The six neighbors use OffscreenCanvas. Negative differences mean this arrangement had lower times than the listed setup. Parentheses count blocks with lower times, then positions observed in both setups out of all scheduled pairs.",
    table(["Traffic", "Compared with", "Image, ms", "Age, ms"], mixed),
    "</details>",
    schedulingTable(
      modes
        .filter((mode) => mode !== "broadcast")
        .flatMap((mode) =>
          pairs.map(([front, side]) => [
            surfaceLabel(front, side),
            trafficTitles[mode],
            pagesFor(data, mode, front, side),
          ]),
        ),
    ),
    `We counted ${data.reduce((n, p) => n + (p.invalid ?? 0), 0)} undecodable stripes after calibration.`,
  ].join("\n\n");
}

function surfaceTables(data) {
  const differences = surfacePairs.map(([front, side]) => {
    const vector = (mode, key) => pagesFor(data, mode, front, side).map((p) => p[key]);
    const diff = (key) => {
      return pairedTime(vector("continuous", key), vector("on-demand", key));
    };
    return [surfaceLabel(front, side), diff("delivery"), diff("visible"), diff("ages")];
  });

  return [
    "## Which panes need the option?",
    "These short Chrome runs test all four ways to assign OffscreenCanvas to the active pane and its six neighbors. We keep the eight setups together in each block. First we test the same ten-row broadcast as the main comparison. That message has no per-pane marker. The other tests use individual messages and measure each neighbor’s progress.",
    "Delivery runs from keydown to foreground output in the browser. Image and age use the same 50% / 95% ranks over all requests as the separate streams experiment. Host callbacks gives the median count of extra animation callbacks between the first and last keydown.",
    presentationRows(data, surfaceModes, surfacePairs),
    ...layoutTables(data),
    "### Effect of the extra host callback",
    "The two tests with six simultaneous messages use the same schedule. Only the last adds a continuous animation loop to the host. It records its time and requests another callback without drawing. We verified that its callbacks spanned the key sequence.",
    "Each cell below gives the median paired change when the host adds the animation loop. Positive differences mean added delay. Parentheses show blocks with lower times under animation, then positions with data on both pages out of all scheduled pairs. Missing images or ages cannot enter a difference.",
    table(["Loop minus on demand", "Delivery, ms", "Image, ms", "Age, ms"], differences),
    "These runs test a page that keeps a callback pending. Additional animation work in an application can have its own cost.",
  ].join("\n\n");
}

function rateTables(data) {
  const intervals = streamRates.map((rate) => {
    const pages = data.filter((p) => p.mode === rate);
    const gaps = pages.flatMap(({ spacing }) => {
      // Six adjacent receipt gaps span the first message of one tick
      // through the first message of the next, in the same pane.
      const group = [];
      for (let i = 0; i + 6 <= spacing.length; i += 6) group.push(spacing.slice(i, i + 6).reduce((a, b) => a + b, 0));
      assert.equal(group.length, (rate * 14) / 10 - 1);
      return group;
    });
    return [rate, pages.length, pages.reduce((n, p) => n + p.late.length, 0), f(1000 / rate), time(distribution(gaps))];
  });
  return [
    "## How does the update rate affect the result?",
    "Each Chrome page received six distinct messages together every tick. We varied how often the terminal applications sent output. The display settings stayed the same. The active terminal used the same 16 commands in each run. The host requested no extra frames. All six assignments ran at all three rates in each of twelve blocks, with the order of rates and setups balanced.",
    "The last two columns compare the scheduled period with the median / 95th percentile gap between the first messages of consecutive ticks at the browser, in milliseconds. One tick gives each pane one update. We verified all scheduled messages and the final text in each pane.",
    table(["Updates/s per pane", "Pages", "Load messages", "Period, ms", "Receipt gap, ms"], intervals),
    "Delivery measures keydown to receipt of the program’s output. Image and age use the 50% and 95% ranks across all scheduled keys and panes, including missed captures. A capture can contain only one update per pane. At high rates, compare the age of its last update as well as how many distinct updates we saw.",
    presentationRows(data, streamRates, ratePairs),
    rateCosts(data),
  ].join("\n\n");
}

function rateHighlights(data) {
  const rows = streamRates.map((hz) => {
    const half = (arm, neighbor = arm) =>
      f(
        captureTargets(
          data.filter((p) => p.mode === hz && p.arm === arm && p.neighbor === neighbor).flatMap((p) => p.visible),
        ).half,
      );
    return [hz, half("vt"), half("vt", "offscreen"), ...peers.map((id) => half(id))];
  });
  return table(
    ["Updates/s per log", "VT.js default", "VT.js offscreen on logs", "xterm.js WebGL2", "wterm WebGL2", "ghostty-web"],
    rows,
  );
}

function rateCosts(data) {
  const rows = ratePairs.map(([arm, neighbor]) => {
    const pages = data.filter((p) => p.arm === arm && p.neighbor === neighbor);
    const metric = (key, hz) => time(distribution(pages.filter((p) => p.mode === hz).map((p) => p[key])));
    return [
      surfaceLabel(arm, neighbor),
      ...streamRates.map((hz) => metric("thread", hz)),
      ...streamRates.map((hz) => metric("elapsed", hz)),
    ];
  });
  return [
    "### How much main-thread time did each rate use?",
    `Each pair is the median / 95th percentile over 12 pages, in milliseconds. Chrome counted renderer main-thread CPU from just before starting the streams until the page settled. The last columns give the elapsed time for those samples. All ${data.reduce((n, p) => n + p.late.length, 0).toLocaleString("en-US")} load messages reached their write calls within the measured windows.`,
    table(
      [
        "Setup",
        ...streamRates.map((hz) => "CPU at " + hz + "/s"),
        ...streamRates.map((hz) => "Elapsed at " + hz + "/s"),
      ],
      rows,
    ),
    "These samples include key processing, the screencast and settling. They exclude opening the panes and decoding the recorded images. The separate two-second CPU test has no screencast and no keyboard input.",
  ].join("\n\n");
}

function coalescingTables(data) {
  const setups = [60, 120].flatMap((hz) =>
    [false, true].map((once) => ({
      hz,
      label: once ? "Suppress revision" : "Normal",
      pages: data.filter((p) => p.hz === hz && p.once === once),
    })),
  );
  const latency = setups.map(({ hz, label, pages }) => {
    const columns = ["visible", "ages"].map((key) => {
      const v = pages.flatMap((p) => p[key]);
      return imageTime(captureTargets(v)) + " (" + fraction(distribution(v)) + ")";
    });
    const panes = pages.flatMap((p) => p.counts);
    const total = (key) => panes.reduce((n, p) => n + p[key], 0);
    return [
      hz,
      label,
      ...columns,
      total("seen") + "/" + total("n"),
      panes.filter((p) => p.final).length + "/" + panes.length,
    ];
  });
  const work = setups.map(({ hz, label, pages }) => {
    const middle = (key, scale = 1) => f(median(pages.map((p) => p[key] / scale)));
    return [
      hz,
      label,
      middle("accepted"),
      middle("suppressed"),
      middle("windows"),
      middle("frames"),
      middle("bytes", 2 ** 20),
      middle("thread"),
      middle("elapsed"),
    ];
  });
  const gaps = [60, 120].map((hz) => {
    const [ordinary, limited] = setups.filter((s) => s.hz === hz);
    const compare = (key) => pairedTime(...[ordinary, limited].map(({ pages }) => pages.map((p) => [p[key]].flat())));
    return [hz, compare("visible"), compare("ages"), compare("thread")];
  });
  return [
    "## What did the second submission cost?",
    "The active pane uses direct WebGL2 and the six neighbors use OffscreenCanvas. A second batch of output can arrive before the document clock advances. The normal policy lets that batch revise the image once. In a separate control we suppressed that opportunity. Both conditions use the same JavaScript and WebAssembly and record identical kinds of events.",
    "These are Chrome captures from 16 blocks. The columns show time to reach 50% / 95% of all keys or pane observations, including misses. Counts in parentheses give coverage. We check all six panes and each matching answer independently of the draw log.",
    table(["Updates/s per pane", "Policy", "Key to image, ms", "Age, ms", "Updates seen", "Finals seen"], latency),
    [60, 120]
      .map((hz) => {
        const pages = data.filter((p) => p.hz === hz);
        const hit = pages.filter((p) => p.accepted + p.suppressed > 0).length;
        return `At ${hz} updates per second, ${hit} of ${pages.length} pages reached a decision where the extra submission was possible.`;
      })
      .join(" "),
    "The next table gives page medians across the six log terminals together. For each repeat at the same document time we recorded whether the clock allowed a revision and whether the test suppressed it. We counted actual WebGL submissions, the subset made in window callbacks, and the vertex-buffer bytes passed to WebGL. One submission can have multiple draws. Several submissions can precede a single capture.",
    table(
      [
        "Updates/s",
        "Policy",
        "Allowed",
        "Suppressed",
        "In window callbacks",
        "Submissions",
        "Vertex MiB",
        "CPU, ms",
        "Elapsed, ms",
      ],
      work,
    ),
    "The CPU sample includes the observation code and the same settling period as the rate test. This control measures the cost of the two policies in the instrumented application. It contributes no samples to the main comparison.",
    "Paired differences subtract the suppressed condition from the normal policy. Negative times favor the normal policy. Parentheses give blocks with lower times, followed by observations paired on both pages.",
    table(["Updates/s per pane", "Image, ms", "Age, ms", "CPU, ms"], gaps),
    `The recorder found ${data.reduce((n, p) => n + p.invalid, 0)} undecodable stripes after calibration.`,
  ].join("\n\n");
}

function uploadTables(data) {
  const stride = data.find((p) => p.arm === "vt").glyphStride;
  const rows = [1, 1.5, 2].flatMap((scale) =>
    gpuArms.map((arm) => {
      const rounds = data.filter((p) => p.scale === scale && p.arm === arm).map((p) => p.sizes);
      const samples = rounds.flat();
      const per = (key) => f(samples.reduce((n, s) => n + s[key], 0) / samples.length);
      const total = (round) => round.reduce((n, s) => n + s.bytes, 0);
      const storage = samples.map((s) => s.storage / 2 ** 20);
      return [
        names[arm],
        scale,
        ...rounds.map(total),
        per("bytes"),
        per("instances"),
        per("draws") + " / " + per("empty"),
        per("copies"),
        f(median(storage)),
      ];
    }),
  );
  return [
    "## How much data reached the WebGL2 API?",
    "We wrote the same ten-row update to all six neighbors and waited for each update to settle. The foreground stayed idle. Each pass covered 24 updates, one for each bar length. The second pass reversed both the setup order and the device pixel ratios. We checked every row after every update.",
    `Dividing the actual VT.js glyph uploads by the instance counts gives **${stride} bytes per glyph** on every draw in this test.`,
    table(
      [
        "Setup",
        "Pixel ratio",
        "Pass 1, bytes",
        "Pass 2, bytes",
        "Bytes/update",
        "Instances/update",
        "Active / empty draws",
        "Tile copies",
        "Textures, MiB",
      ],
      rows,
    ),
    "Bytes are the typed data passed to WebGL2 array buffers across all six panes. The per-update columns are arithmetic means over both passes. Cell grouping and the work per instance differ. The texture column gives the median level-zero RGBA8 capacity requested by the entire page, including the idle foreground. It excludes mipmaps, CPU canvases, drawing buffers, driver overhead and graphics memory outside these textures.",
    "A draw requesting zero instances counts as empty. The preceding buffer upload still counts as data. The recorder also counts copies from a shared WebGL surface to each visible canvas. The byte totals exclude texture transfers and copying tiles. They cannot measure GPU execution time. Only WebGL2 configurations participate in this test.",
  ].join("\n\n");
}

/** One calculation for both READMEs and the interactive comparison. */
export function paneResources(program, uploads) {
  return Object.fromEntries(
    arms.map((id) => {
      const windows = program.filter((r) => r.arm === id).map((r) => r.cost);
      const samples = uploads.filter((r) => r.arm === id && r.scale === 1).flatMap((r) => r.sizes);
      const usage = windows.map((c) => share(c, "thread"));
      return [
        id,
        {
          thread: usage.includes(null) ? null : distribution(usage),
          layouts: median(windows.map((c) => c.counters.layouts)),
          windows: windows.length,
          bytes: samples.length ? samples.reduce((n, s) => n + s.bytes, 0) / samples.length : null,
          updates: samples.length,
        },
      ];
    }),
  );
}

export function paneHighlights(t, resources) {
  const row = (label, value) => [label, ...featured.map(value)];
  return table(
    ["Six streaming neighbors", "VT.js default", "VT.js offscreen", "xterm.js WebGL2", "wterm WebGL2", "ghostty-web"],
    [
      row("Key to image, ms", (id) => {
        const d = t.capture.neighbors[id];
        return f(d.median) + " (" + fraction(d) + ")";
      }),
      row("Images by 33.33 ms", (id) => {
        const d = t.capture.neighbors[id];
        return d.scheduledWithin + "/" + d.n;
      }),
      row("Key to confirmed reply, ms", (id) => f(t.program.neighbors[id].median)),
      row("Renderer main-thread CPU", (id) =>
        resources[id].thread === null ? "—" : f(resources[id].thread.median) + "%",
      ),
      row("Layouts in two seconds", (id) => resources[id].layouts),
      row(
        "Vertex bytes per update",
        (id) => resources[id].bytes?.toLocaleString("en-US", { maximumFractionDigits: 2 }) ?? "—",
      ),
    ],
  );
}

function hostTables(data) {
  const rows = traced.flatMap((arm) =>
    sites.map((mode) => {
      const pages = data.filter((p) => p.arm === arm && p.mode === mode);
      const keys = pages.flatMap((p) => p.visible);
      const updates = pages.flatMap((p) => p.counts);
      return [
        names[arm],
        mode === sites[0] ? "Shared" : "Separate",
        time(distribution(pages.flatMap((p) => p.delivery))),
        imageTime(captureTargets(keys)) + " (" + fraction(distribution(keys)) + ")",
        updates.reduce((n, p) => n + p.seen, 0) + "/" + updates.reduce((n, p) => n + p.n, 0),
        imageTime(captureTargets(pages.flatMap((p) => p.ages))) +
          " (" +
          fraction(distribution(pages.flatMap((p) => p.ages))) +
          ")",
        updates.filter((p) => p.final).length + "/" + updates.length,
      ];
    }),
  );
  const pairs = traced.map((arm) => {
    const panels = sites.map((mode) => data.filter((p) => p.arm === arm && p.mode === mode));
    const diff = (key) => {
      const [shared, separate] = panels.map((pages) => pages.map((p) => p[key]));
      return pairedTime(separate, shared);
    };
    return [names[arm], diff("delivery"), diff("visible"), diff("ages")];
  });
  return [
    "## Does placing the neighbors in another renderer process help?",
    "Each page has a foreground document and an iframe for the six neighbors. Each document has its own WebSocket. Chrome trace marks verify whether both documents ran on the same thread or in separate renderer processes. We change the site serving the neighbor document and keep the same six messages per tick. These results describe the host layout. The main comparison uses one document and one socket.",
    "Delivery starts at browser keydown and ends when the foreground WebSocket handler starts. The image and age columns use the controller clock and the same all-request ranks as the two stream tests.",
    table(["Setup", "Process", "Delivery, ms", "Key to image, ms", "Updates seen", "Age, ms", "Finals seen"], rows),
    schedulingTable(
      sites.flatMap((mode) =>
        traced.map((id) => [names[id], mode, data.filter((p) => p.arm === id && p.mode === mode)]),
      ),
    ),
    "Each value below subtracts the shared-process time from the separate-process time for matched positions. Parentheses count blocks in which a separate process took less time, then positions with data in both conditions out of all scheduled pairs.",
    table(["Setup", "Delivery, ms", "Image, ms", "Age, ms"], pairs),
  ].join("\n\n");
}

function drawTables(data) {
  const [scheduled, early] = drawModes.map((mode) => data.filter((p) => p.mode === mode));
  const difference = (key) => {
    const p = paired(
      early.map((p) => p[key]),
      scheduled.map((p) => p[key]),
    );
    return f(p.median) + " ms (" + p.lower + "/" + p.blocks + ")";
  };
  return [
    "## Does submitting a draw earlier bring the image forward?",
    "This scheduling experiment uses the same VT.js file on both pages. Both add a completion callback. One page keeps the normal animation callback. The other drives the foreground renderer in a microtask just after parsing. The recorder requires a real WebGL draw inside every early call. These results stay separate from the library comparison. Key to image uses the time to reach 50% / 95% of all requests.",
    table(
      [
        "Test page",
        "Arrival to draw, ms",
        "Matched draws",
        "Key to reference, ms",
        "Key to image, ms",
        "Images seen",
        "Neighbor ticks",
      ],
      [scheduled, early].map((pages, i) => {
        const draws = distribution(pages.flatMap((p) => p.draws));
        const visible = pages.flatMap((p) => p.visible);
        const refs = distribution(pages.flatMap((p) => p.references));
        const ticks = pages.flatMap((p) => p.neighbors);
        return [
          i ? "Draw after parsing" : "Animation frame",
          time(draws),
          fraction(draws),
          time(refs) + " (" + fraction(refs) + ")",
          imageTime(captureTargets(visible)),
          fraction(distribution(visible)),
          Math.min(...ticks) + "–" + Math.max(...ticks),
        ];
      }),
    ),
    "Neighbor ticks give the range of distinct animation ticks with a draw per neighbor, from the first load message until the last one. The separate stream tests above verify captured progress.",
    `The paired differences for the early draw were **${difference("draws")}** from message arrival to submission and **${difference("visible")}** from key command to matching capture. Parentheses count blocks with lower times for the early draw.`,
  ].join("\n\n");
}

function inputDeferral(data) {
  return Object.fromEntries(
    traced.map((arm) => {
      const [normal, diagnostic] = switches.map((mode) => data.filter((p) => p.mode === mode && p.arm === arm));
      const diff = (key) =>
        pairedTime(
          diagnostic.map((p) => p[key]),
          normal.map((p) => p[key]),
        );
      return [
        arm,
        {
          samples: normal.reduce((n, p) => n + p.receives.length, 0),
          held: normal.reduce((n, p) => n + p.held, 0),
          receive: diff("receives"),
          image: diff("captured"),
        },
      ];
    }),
  );
}

function frameTables(data, deferral) {
  const render = (mode) => {
    const rows = traced.map((arm) => {
      const pages = data.filter((row) => row.arm === arm && row.mode === mode);
      const receives = distribution(pages.flatMap((p) => p.receives));
      const total = (k) => pages.reduce((n, p) => n + p[k], 0) + "/" + receives.n;
      const waits = pages.map((p) => p.drawWait);
      return [names[arm], total("held"), total("afterMain"), time(receives), f(median(waits)), f(Math.max(...waits))];
    });
    return table(
      ["Trace", "Policy observed", "After main frame", "Receive, ms", "Draw wait, ms", "Worst page, ms"],
      rows,
    );
  };
  const gaps = data.flatMap((p) => p.deliveryGaps);
  const referenceRows = switches.flatMap((mode) =>
    traced.map((arm) => {
      const pages = data.filter((p) => p.arm === arm && p.mode === mode);
      const refs = distribution(pages.flatMap((p) => p.references));
      const waits = pages.flatMap((p) => p.references.map((t, i) => (t === null ? null : t - p.receives[i])));
      const stale = pages.reduce((n, p) => n + p.stale, 0);
      const captured = distribution(pages.flatMap((p) => p.captured));
      return [
        names[arm] + (mode === "default" ? "" : " (diagnostic)"),
        fraction(refs),
        stale,
        time(refs),
        time(distribution(waits)),
        time(captured) + " (" + fraction(captured) + ")",
        f(distribution(pages.flatMap((p) => p.png)).median),
      ];
    }),
  );
  const submissions = presentations.flatMap(({ id }) =>
    switches.map((mode) => {
      const samples = data.filter((p) => p.mode === mode && p.arm === id).flatMap((p) => p.submissions);
      const from = (key) => distribution(samples.map((s) => s?.[key] ?? null));
      return [
        names[id],
        mode === "default" ? "Normal" : "Deferral disabled",
        fraction(from("fromKey")),
        time(from("fromKey")),
        time(from("fromArrival")),
      ];
    }),
  );
  return [
    "## Separate Chrome traces",
    "Each key went through the same PTY. The first count records a discrete input response policy snapshot between keydown and receipt. The second counts answers received within 300 microseconds of a main frame finishing after keydown. Receive measures keydown to completion of the WebSocket message in Chrome’s renderer. It includes the local trip through the PTY.",
    "Draw wait runs from compositor tree activation to the next compositor draw. We show the median and maximum of the page medians, using only activations between the first and last measured keys. These are scheduling observations across the page. They do not identify the pixels in a draw.",
    "**Normal browser settings**",
    render(switches[0]),
    "**Diagnostic run with Chrome’s input deferral disabled for every library**",
    render(switches[1]),
    "Both runs record traces. Only the diagnostic changes the input deferral policy. Negative differences below favor the diagnostic. Parentheses count blocks with lower times, then matched positions out of all scheduled pairs. The session tables above use Chrome’s normal settings throughout.",
    table(
      ["Disabled minus normal", "Receive, ms", "Key to matching PNG, ms"],
      traced.map((id) => [names[id], deferral[id].receive, deferral[id].image]),
    ),
    `We aligned page times and trace times using the same named key marks. The difference between trace receipt and entry to the WebSocket handler was ${time(distribution(gaps))} ms across all ${gaps.length} messages. Page clocks can be rounded.`,
    "### Which image matched the key?",
    "Chrome attaches a monotonic reference time to a captured frame before encoding the PNG. The first two time columns end at this reference, starting at keydown and at WebSocket receipt respectively. A reference earlier than receipt is counted as stale and excluded. The estimate cannot tell us when a physical display showed the image.",
    table(
      [
        "Traced page",
        "Usable times",
        "Stale",
        "Key to reference, ms",
        "Receive to reference, ms",
        "Command to PNG, ms",
        "Median PNG, KiB",
      ],
      referenceRows,
    ),
    "Command to PNG uses the controller clock from the key command to receiving the image. The clocks start at different events, so subtracting the columns would not give an encoding time. Only the diagnostic rows disable input deferral.",
    "### When did VT.js issue a WebGL draw?",
    "The page records a foreground draw call whenever the document timeline changes. We use intervals with exactly one such observation between successive foreground responses. Arrival starts at the WebSocket message handler. Both intervals end at a draw call, before composition or capture.",
    table(["Setup", "Chrome setting", "Matched keys", "Keydown to draw, ms", "Arrival to draw, ms"], submissions),
    ...presentations.map(({ id }) => {
      const vt = data.filter((row) => row.mode === "default" && row.arm === id);
      const bytes = vt.map((p) => p.bytes);
      const draws = vt.flatMap((p) => p.draws);
      return `Across ${vt.length} normal **${names[id]}** trace pages the seven glyph texture arrays together requested a median of **${f(median(bytes) / 2 ** 20)} MiB** at the end of the run. The six neighbors each issued WebGL draws at ${Math.min(...draws)}–${Math.max(...draws)} distinct document times between the first and last load messages.`;
    }),
    "Texture counts include RGBA8 texels in live allocations. They exclude drawing buffers, other resources and driver overhead. Document time can advance between animation callbacks. Draws can share a frame or miss a capture.",
  ].join("\n\n");
}

function pairTables(b) {
  return presentations.flatMap(({ id: base, repeat, plot }) => {
    const repeated = distribution(b.capture.neighbors[repeat].flat());
    return [
      "### " + names[base],
      "![Block differences for " + names[base] + ". The table gives medians and counts.](" + plot + ")",
      `Repeating this setup in each block gave ${time(repeated)} ms to the captured image (${fraction(repeated)} seen).`,
      table(
        [
          "VT.js minus setup",
          "Image pairs",
          "Image, ms",
          "Image range, ms",
          "Reply, ms",
          "Reply range, ms",
          "Task time, percentage points",
        ],
        comparisons(repeat).map((id) => {
          const gap = (series) => paired(series[base], series[id]);
          const image = gap(b.capture.neighbors);
          const reply = gap(b.program.neighbors);
          return [
            names[id],
            image.kept,
            pairedTimeAndCount(image),
            blockRange(image),
            pairedTimeAndCount(reply),
            blockRange(reply),
            pairedTimeAndCount(gap(b.resources.tasks)),
          ];
        }),
      ),
    ];
  });
}

export function reportPanes(study, dir) {
  const read = (name) => recordingRows(join(dir, name + ".jsonl"));
  const { info, versions } = study;
  const { environment: host, controls } = info;
  assert(
    !info.smoke && controls.candidate && controls.includeOffscreen,
    "A full local package study with both WebGL2 modes is required",
  );
  const { tables: t, byBlock: b } = collect(study);
  const captured = t.capture.neighbors;
  const requestTimes = (arm) =>
    study.records.capture.filter((r) => r.arm === arm).flatMap((r) => neighborKeys(r, false));
  const ack = t.program.neighbors;
  const cost = t.resources;
  const sizes = downloadTables(info.assets).brotli;
  const stats = verifyFrameTraces(read("frames"), study);
  const copies = browsers.map((engine) => verifyCopies(read("copies-" + engine), study, engine));
  const deferral = inputDeferral(stats);
  const replies = browsers.map((engine, i) =>
    summarizeReplies(verifyReplyPaths(read("replies-" + engine), study, engine), i),
  );
  const uploads = verifyUploads(read("uploads"), study);
  const resources = paneResources(study.records.program, uploads);
  const streams = verifyStreams(read("streams"), study);
  const surfaces = verifySurfaces(read("surfaces"), study);
  const rates = verifyRates(read("rates"), study);
  const sitesData = verifyHosts(read("host"), study);
  const version = (id) => controls.packages[id].version;
  const visible = arms.map((id) => {
    const c = captured[id];
    const thread = resources[id].thread;
    return [
      names[id],
      time(c),
      fraction(c),
      c.scheduledWithin + "/" + c.n,
      time(ack[id]),
      thread ? time(thread) : "—",
      time(cost.tasks[id]),
    ];
  });
  const foreground = ["quiet", "busy", "neighbors", "plain", "styled", "unicode", "redraw", "stream30", "stream120"];
  const markdown =
    [
      "# Six terminals streaming beside the active terminal",
      "[Study design and reproduction](README.md) · [VT.js package identity](build.json) · [Recording manifest](data/manifest.json)",
      `We tested **one pre-release VT.js build** against xterm.js ${version("xterm")} with the ${version("webgl")} WebGL addon, wterm ${version("wterm")} and ghostty-web ${version("coder")}. VT.js uses WebGL2 by default here. Its OffscreenCanvas row uses the same WebGL2 renderer and JavaScript with the offscreenCanvas option enabled on all seven panes. xterm.js and wterm use WebGL2 with their GPU options and DOM by default. ghostty-web uses Canvas. We also tested VT.js Canvas.`,
      `${info.latest ? "We checked npm’s latest tags and archive integrity on " + info.latest.slice(0, 10) + ". " : ""}The recording used ${host.cpu} on ${host.os} ${host.release} ${host.arch}, Bun ${host.bun} and Playwright ${host.playwright}. We ran Chrome ${versions.chromium}, Firefox ${versions.firefox} and WebKit ${versions.webkit} separately. The terminal grid was ${grid.cols} × ${grid.rows}.`,
      "## What a key cost with six neighbors",
      "A program in a real local pseudoterminal (PTY) prints a status after each key. The bridge schedules 60 updates per second for each of six other visible 50 × 10 grids. Pairs give the **median / 95th percentile**. Both clocks start when the controller issues the key. Image ends when the controller receives the first Chrome capture with the matching pixels. It includes capture and transport overhead. Reply ends when the program confirms the exact cursor response in a separate run without capture.",
      table(["Setup", "Image, ms", "Seen", "By 33.33 ms", "Reply, ms", "Thread CPU, %", "Task time, %"], visible),
      "Seen counts matching images over all issued requests. Image times here cover the matching captures. The 33.33 ms deadline starts at the scheduled key time and includes any launch delay. Unseen images miss the deadline. The last two columns use a separate two-second streaming window. Thread CPU gives the Chrome renderer main thread’s share of one core. Task time gives the share of elapsed time inside its tasks, including waits.",
      "## Did the difference repeat?",
      "Negative differences favor VT.js. We take the median difference between matching keys within each block, then the median across blocks. Parentheses count blocks favoring the named VT.js mode. The ranges show the smallest and largest block differences observed on this machine. Both graphs use the same scale and end with a repeat of the identical setup.",
      ...pairTables(b),
      cycleTable(study.records.program, b),
      "## Did the first response take longer?",
      "Chrome image times in milliseconds from issuing the first key under load and from issuing subsequent keys. The first key was due about 200 ms after the start of the stream. There were 20 first keys and 300 later keys per setup. The last two columns measure the two parts of the separate PTY round trip across all keys. Medians of the parts need not add up to the median of the total.",
      table(
        ["Setup", "First key", "Later keys", "Issue to send", "Send to confirmed reply"],
        arms.map((id) => {
          const pages = b.capture.neighbors[id];
          const part = (fn) => time(distribution(pages.flatMap(fn)));
          return [
            names[id],
            part((values) => values.slice(0, 1)),
            part((values) => values.slice(1)),
            time(t.sent.neighbors[id]),
            time(t.afterSend.neighbors[id]),
          ];
        }),
      ),
      "Key deadlines stay fixed. The controller waits for the preceding browser command to return before issuing another, even though it never waits for a matching image. Launch delay measures how late a key command started. PTY start measures the time from issue to the bridge receiving the key. All times are milliseconds.",
      table(
        ["Setup", "Launch p95", "Max launch delay", "PTY start p95", "Max PTY start"],
        runs.map((id) => {
          const samples = requestTimes(id);
          assert.equal(samples.length, 320);
          const extremes = (key) => {
            const values = samples.map((s) => s[key]);
            return [f(distribution(values).p95), f(Math.max(...values))];
          };
          return [names[id], ...extremes("late"), ...extremes("start")];
        }),
      ),
      "## Replies across browsers",
      "Milliseconds until the program confirmed the answer with six neighbors. A dash means the scheduled load failed to span all measured keys in at least one block. The entire affected group is withheld.",
      table(
        ["Setup", ...byEngine],
        arms.map((id) => [names[id], ...paneSuites.slice(1).map((panel) => time(t[panel].neighbors[id]))]),
      ),
      loadCoverage(study.records),
      copyTables(copies),
      programLegs(study.records, t, b),
      browserReplies(replies),
      replyWorkloads(t),
      "## Foreground work in Chrome",
      "Milliseconds to capture **50% / 95% of all requests**, with coverage in parentheses. A dash means too few images arrived to reach that fraction. Only the six-neighbor row has other active panes. The large commands include 16,384-line logs and 512 synchronized updates. The last two rows schedule output at the indicated rate without a keyboard event.",
      table(
        ["Workload", ...arms.map((id) => names[id])],
        ["open", ...foreground].map((key) =>
          line(pathLabels[key], (id) => {
            const d = t.capture[key][id];
            return imageTime(d) + " (" + fraction(d) + ")";
          }),
        ),
      ),
      clockTables(study.records.program),
      sharedThreadTables(verifyCpu(read("cpu"), study)),
      "## Memory, animation callbacks and downloads",
      "The first two columns give MiB after collection in Chrome’s JavaScript isolate, excluding GPU storage and some native allocations. Callback gap summarizes the median interval between consecutive animation callbacks on each page. There are 20 resource samples per setup, so the nearest-rank 95th percentile is the second largest. Download totals include all required JavaScript, CSS, WebAssembly and renderer addons in the timed build, compressed with Brotli.",
      table(
        ["Setup", "JS heap", "Backing storage", "Callback gap, ms", "Download, KiB"],
        arms.map((id) => [
          names[id],
          time(cost.heap[id]),
          time(cost.backing[id]),
          time(cost.gap[id]),
          f(sizes[id === "offscreen" ? "vt" : id].total / 1024),
        ]),
      ),
      progressTables(streams),
      surfaceTables(surfaces),
      rateTables(rates),
      coalescingTables(verifyCoalescing(read("coalescing"), study)),
      uploadTables(uploads),
      hostTables(sitesData),
      frameTables(stats, deferral),
      drawTables(verifyDrawOrder(read("draw"), study)),
    ].join("\n\n") + "\n";
  return {
    markdown,
    html: panePage({ info, versions, t, b, resources, replies, streams, surfaces, rates, sitesData, deferral }),
    plot: panePlot(b.capture.neighbors, names),
    offscreen: panePlot(b.capture.neighbors, names, "offscreen"),
    highlights: paneHighlights(t, resources),
    rates: rateHighlights(rates),
  };
}

export function paneReport(dir = paneArchive) {
  const data = join(dir, "data");
  const artifact = JSON.parse(readFileSync(join(dir, "build.json"), "utf8"));
  assert.deepEqual(artifact.recordings, recordingHashes(data), "Pane recording checksums differ");
  const study = readStudy(data, { only: paneSuites, candidate: artifact.package, includeOffscreen: true });
  assert.match(artifact.commit, /^[a-f0-9]{40}$/);
  assert.deepEqual(study.versions, artifact.browsers);
  assert(study.info.latest);
  for (const id of ["vt", "canvas"]) assert.deepEqual(study.info.assets[id], artifact.assets[id]);
  return reportPanes(study, data);
}

export function verifyPanePublication(dir = paneArchive) {
  const { markdown, plot, offscreen, html, highlights, rates } = paneReport(dir);
  if (dir === paneArchive)
    assert(
      readFileSync(join(dir, "README.md"), "utf8").includes(rates),
      "Regenerate the rate summary with bun scripts/report-panes.mjs --rates",
    );
  assert.equal(readFileSync(join(dir, "index.html"), "utf8"), html, "Regenerate the page from the recordings");
  assert.equal(
    readFileSync(join(dir, "results.md"), "utf8"),
    markdown,
    "Regenerate the pane results from the recordings",
  );
  assert.equal(readFileSync(join(dir, "paired.svg"), "utf8"), plot, "Regenerate the pane plot from the recordings");
  assert.equal(
    readFileSync(join(dir, "offscreen.svg"), "utf8"),
    offscreen,
    "Regenerate the OffscreenCanvas plot from the recordings",
  );
  return highlights;
}
