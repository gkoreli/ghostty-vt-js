type Statistic = "median" | "p95";
type Encoding = "raw" | "gzip" | "brotli";
type PackageTone = "vt" | "prior" | "xterm" | "coder";
type CanvasMeasure = "reply" | "pixel";
type PairedMeasure = CanvasMeasure | "draw" | "returned" | "submit";
export type WebglMeasure = CanvasMeasure | "submitted" | "returned" | "draw" | "gpuMs";
type Times = Record<Statistic, number>;
type TimedWorkload = { label: string; measurements: Times[] };
type WritePath = "default" | "queued";
const stageLabels = [
  ["returned", "Return to caller"],
  ["wait", "Queue wait"],
  ["firstNative", "First entry"],
  ["native", "Inside native writes"],
  ["outsideNative", "Outside native writes"],
] as const;
type Stage = (typeof stageLabels)[number][0];
type AssetTone = "js" | "wasm" | "css";

interface PackageLabel {
  label: string;
  tone: PackageTone;
}

export interface BenchmarkData {
  release: string;
  machine: string;
  writes: {
    packages: PackageLabel[];
    runtimes: {
      runtime: string;
      workloads: TimedWorkload[];
    }[];
  };
  webgl: {
    browser: string;
    packages: PackageLabel[];
    addon: string;
    runs: {
      metrics: Record<WebglMeasure, TimedWorkload[]>;
      quiet: Times[];
      busy: Times[];
      thread: number[];
    }[];
  };
  reads: {
    runtime: string;
    packages: PackageLabel[];
    panes: number;
    memory: { resident: number; external: number }[];
    direct: {
      runtime: string;
      costs: { label: string; unit: "µs" | "ns"; prior: number; current: number }[];
    }[];
    workloads: { label: string; description: string; measurements: number[] }[];
  };
  stages: { label: string; measurements: Record<Stage, number | null>[] }[];
  canvas: {
    version: string;
    browser: string;
    sameEngine: boolean;
    speedBuild: boolean;
    repeat: boolean;
    delivery: "default" | "callback" | "parsed";
    packages: PackageLabel[];
    workloads: { label: string; measurements: Record<CanvasMeasure, Record<Statistic, number>>[] }[];
  }[];
  paired: {
    browser: string;
    packages: PackageLabel[];
    cases: Record<WritePath, { label: string; measurements: Record<PairedMeasure, Record<Statistic, number>>[] }[]>;
  };
  downloads: {
    bun: string;
    builds: { label: string; assets: { label: string; tone: AssetTone; bytes: Record<Encoding, number> }[] }[];
  };
}

interface Bar {
  label: string;
  parts: { value: number; tone: PackageTone | AssetTone }[];
  detail?: string;
}

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const format = (value: number, unit: string) => `${number.format(value)} ${unit}`;

function element(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function legend(id: string, labels: readonly PackageLabel[]): void {
  const list = document.getElementById(id)!;
  list.replaceChildren(
    ...labels.map(({ label, tone }) => {
      const item = document.createElement("li");
      const swatch = element("i", "swatch");
      swatch.dataset.tone = tone;
      swatch.setAttribute("aria-hidden", "true");
      item.append(swatch, label);
      return item;
    }),
  );
}

function renderChart(
  chart: HTMLElement,
  groups: readonly { label?: string; bars: Bar[] }[],
  display: (value: number) => string,
): void {
  const total = (bar: Bar) => bar.parts.reduce((sum, part) => sum + part.value, 0);
  const maximum = Math.max(...groups.flatMap(({ bars }) => bars.map(total)));
  chart.replaceChildren(
    ...groups.map(({ label, bars }) => {
      const group = element("div", "group");
      if (label) group.append(element("h3", "", label));
      const list = element("ul", "results");
      for (const entry of bars) {
        const row = element("li", "result");
        const bar = element("span", "bar");
        bar.setAttribute("aria-hidden", "true");
        for (const { value, tone } of entry.parts) {
          const segment = document.createElement("span");
          segment.dataset.tone = tone;
          segment.style.width = `${(100 * value) / maximum}%`;
          bar.append(segment);
        }
        row.append(element("span", "name", entry.label), element("span", "value", display(total(entry))), bar);
        if (entry.detail) row.append(element("span", "detail", entry.detail));
        list.append(row);
      }
      group.append(list);
      return group;
    }),
  );
}

const select = (id: string) => document.querySelector<HTMLSelectElement>(`#${id}`)!;

function times(
  chart: HTMLElement,
  packages: PackageLabel[],
  workloads: TimedWorkload[],
  stat: Statistic,
  unit: "ms" | "µs" = "ms",
): void {
  renderChart(
    chart,
    workloads.map(({ label, measurements }) => ({
      label,
      bars: packages.map(({ label, tone }, i) => ({ label, parts: [{ value: measurements[i][stat], tone }] })),
    })),
    (value) => format(unit === "µs" ? 1000 * value : value, unit),
  );
}

function comparison(container: string, caption: string, columns: string[], rows: string[][]) {
  const table = document.createElement("table");
  table.className = "memory";
  table.createCaption().textContent = caption;
  const header = table.createTHead().insertRow();
  for (const title of columns) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = title;
    header.append(th);
  }
  const body = table.createTBody();
  for (const [title, ...values] of rows) {
    const row = body.insertRow();
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = title;
    row.append(th);
    for (const value of values) row.insertCell().textContent = value;
  }
  document.getElementById(container)!.append(table);
}

function replyStages(stages: BenchmarkData["stages"]) {
  const ms = new Intl.NumberFormat("en", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  for (const { label, measurements } of stages) {
    comparison(
      "reply-tables",
      label,
      ["Median · ms", "VT.js", "ghostty-web"],
      stageLabels.map(([key, name]) => [
        name,
        ...measurements.map((entry) => (entry[key] === null ? "—" : ms.format(entry[key]))),
      ]),
    );
  }
}

function webglComparison(data: BenchmarkData["webgl"]): void {
  const run = select("webgl-run");
  const measure = select("webgl-measure");
  const statistic = select("webgl-statistic");
  const descriptions: Record<WebglMeasure, string> = {
    submitted:
      "From the first write to the render event covering the marker row after a valid cursor reply. The display can update later.",
    returned:
      "Until the last write returns. VT.js copies the byte arrays. xterm.js can retain them. Both still have parsing to do.",
    reply:
      "From the first write until the terminal answers the final cursor query. A reply can precede the next frame.",
    draw: "Main-thread time inside the renderer calls, summed per burst. The two libraries do different work in these methods.",
    gpuMs:
      "Elapsed GPU timer queries summed across renderer calls. This includes possible gaps between commands and can overlap CPU work.",
    pixel:
      "From the first write through a synchronous read of one marker pixel. This separate test can stall the graphics pipeline.",
  };
  legend("webgl-legend", data.packages);
  document.getElementById("webgl-context")!.textContent =
    "Chrome " + data.browser.split(".")[0] + " · 48 bursts per bar · lower is better";
  document.getElementById("webgl-addon")!.textContent = "@xterm/addon-webgl " + data.addon;
  function update() {
    const metric = measure.value as WebglMeasure;
    const sample = data.runs[Number(run.value)];
    const stat = statistic.value as Statistic;
    document.getElementById("webgl-description")!.textContent = descriptions[metric];
    const unit = metric === "draw" || metric === "gpuMs" || metric === "returned" ? "µs" : "ms";
    times(document.getElementById("webgl-chart")!, data.packages, sample.metrics[metric], stat, unit);
    const keys = (measurements: Times[]) => measurements.map((entry) => format(entry[stat], "ms"));
    document.getElementById("webgl-keys")!.replaceChildren();
    comparison(
      "webgl-keys",
      run.selectedOptions[0].text + " · " + statistic.selectedOptions[0].text,
      ["Key to render", data.packages[1].label, data.packages[0].label],
      [
        ["Quiet page", ...keys(sample.quiet)],
        ["Six other panes streaming", ...keys(sample.busy)],
      ],
    );
    document.getElementById("webgl-thread")!.textContent =
      "With six streaming panes alone, median main-thread use was " +
      sample.thread.map((share, i) => number.format(share) + "% for " + data.packages[1 - i].label).join(" and ") +
      ".";
  }
  for (const control of [run, measure, statistic]) control.addEventListener("change", update);
  update();
}

function show(data: BenchmarkData): void {
  const release = document.getElementById("release")!;
  release.textContent = `Ghostty VT.js ${data.release} · ${data.machine}`;
  release.hidden = false;
  webglComparison(data.webgl);

  const runtime = select("write-runtime");
  const statistic = select("write-statistic");
  const writeChart = document.getElementById("write-chart")!;
  const writeContext = document.getElementById("write-context")!;
  legend("write-legend", data.writes.packages);
  function updateWrites() {
    const run = data.writes.runtimes.find((run) => run.runtime.startsWith(`${runtime.value} `))!;
    const stat = statistic.value as Statistic;
    writeContext.textContent = `${run.runtime} · wall time in ms · lower is better`;
    times(writeChart, data.writes.packages, run.workloads, stat);
  }
  runtime.addEventListener("change", updateWrites);
  statistic.addEventListener("change", updateWrites);
  updateWrites();

  const workload = select("read-workload");
  const readChart = document.getElementById("read-chart")!;
  const readDescription = document.getElementById("read-description")!;
  document.getElementById("read-context")!.textContent =
    `${data.reads.runtime} · Median of round medians. Includes UTF-8 encoding. Writes are outside the timer.`;
  legend("read-legend", data.reads.packages);
  for (const { label } of data.reads.workloads) workload.add(new Option(label));
  function updateReads() {
    const { description, measurements } = data.reads.workloads[workload.selectedIndex];
    readDescription.textContent = description;
    const bars = data.reads.packages.map(({ label, tone }, i) => ({
      label,
      parts: [{ value: measurements[i], tone }],
    }));
    renderChart(readChart, [{ bars }], (value) => format(value, "µs"));
  }
  workload.addEventListener("change", updateReads);
  updateReads();
  for (const { runtime, costs } of data.reads.direct) {
    comparison(
      "headless-tables",
      runtime,
      ["Operation", "1.17.0", data.release],
      costs.map(({ label, unit, prior, current }) => [label, format(prior, unit), format(current, unit)]),
    );
  }
  document.getElementById("memory-title")!.textContent = `Memory with ${data.reads.panes} live terminals`;
  const body = document.getElementById("memory")!;
  for (const [i, { resident, external }] of data.reads.memory.entries()) {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = data.reads.packages[i].label;
    row.append(
      name,
      element("td", "", number.format(resident / 1e6)),
      element("td", "", number.format(external / 1e6)),
    );
    body.append(row);
  }

  const encoding = select("download-encoding");
  const downloadChart = document.getElementById("download-chart")!;
  document.getElementById("download-context")!.textContent =
    `Minified browser ESM built with Bun ${data.downloads.bun}. Includes each file needed by the measured terminal import.`;
  const kibibytes = (bytes: number) => format(bytes / 1024, "KiB");
  function updateDownloads() {
    const method = encoding.value as Encoding;
    const bars = data.downloads.builds.map(({ label, assets }) => ({
      label,
      parts: assets.map(({ tone, bytes }) => ({ tone, value: bytes[method] })),
      detail: assets.map(({ label, bytes }) => `${label} ${kibibytes(bytes[method])}`).join(" · "),
    }));
    renderChart(downloadChart, [{ bars }], kibibytes);
  }
  encoding.addEventListener("change", updateDownloads);
  updateDownloads();

  const path = select("paired-writes");
  const pairedMeasure = select("paired-measure");
  const pairedStat = select("paired-statistic");
  const descriptions: Record<PairedMeasure, string> = {
    draw: "Time spent drawing through the marker row. Waiting for a frame is excluded.",
    returned: "Time until all write calls return. A queued writer still has parsing to do.",
    reply: "Time from the first write until the terminal answers the final cursor query.",
    submit: "Time from the first write through the first repaint of the marker row after the reply.",
    pixel: "Time to read the changed pixel in a separate run. The monitor may show the frame later.",
  };
  legend("paired-legend", data.paired.packages);
  document.getElementById("paired-context")!.textContent =
    "Chrome " + data.paired.browser.split(".")[0] + " · 48 bursts per bar · lower is better";
  function updatePaired() {
    const kind = path.value as WritePath;
    const metric = pairedMeasure.value as PairedMeasure;
    document.getElementById("paired-description")!.textContent =
      descriptions[metric] +
      " " +
      (kind === "queued"
        ? "All three queue input and acknowledge each chunk."
        : "VT.js queues input. This ghostty-web build parses before returning.");
    const workloads = data.paired.cases[kind].map(({ label, measurements }) => ({
      label,
      measurements: measurements.map((m) => m[metric]),
    }));
    times(document.getElementById("paired-chart")!, data.paired.packages, workloads, pairedStat.value as Statistic);
  }
  for (const control of [path, pairedMeasure, pairedStat]) control.addEventListener("change", updatePaired);
  updatePaired();

  const build = select("canvas-build");
  const measure = select("canvas-measure");
  const canvasStat = select("canvas-statistic");
  replyStages(data.stages);
  for (const run of data.canvas) {
    const label =
      run.delivery === "callback"
        ? "Chunk callbacks"
        : run.delivery === "parsed"
          ? "Parsed listener"
          : run.speedBuild
            ? "Both · ReleaseFast"
            : run.sameEngine
              ? run.repeat
                ? "Default · repeat"
                : "Default · original"
              : "Stable 0.4.0";
    build.add(new Option(label));
  }
  function updateCanvas() {
    const run = data.canvas[build.selectedIndex];
    const metric = measure.value as CanvasMeasure;
    document.getElementById("reply-trace")!.hidden =
      !run.sameEngine || run.speedBuild || run.repeat || run.delivery !== "default";
    const profile = run.speedBuild
      ? "Both use the optional speed build. It is 399,949 bytes larger before compression."
      : run.sameEngine
        ? "Both use the same signed libghostty-vt 1.1.0 WebAssembly module."
        : "Stable ghostty-web ships a different, older engine.";
    const signal =
      run.delivery === "callback"
        ? "Both queue the burst and acknowledge each of 33 chunks."
        : run.delivery === "parsed"
          ? "Both queue the burst with an onWriteParsed listener. No per-chunk callbacks."
          : "No completion callbacks or parsed-output listeners." +
            (run.repeat ? " This repeat is the baseline for the callback and listener tests." : "");
    document.getElementById("canvas-profile")!.textContent =
      profile +
      " " +
      signal +
      " " +
      (metric === "reply"
        ? "The clock stops when the terminal answers the final cursor query."
        : "The clock stops when a task after animation callbacks reads the changed pixel. Display can happen later.");
    const workloads = run.workloads.map(({ label, measurements }) => ({
      label,
      measurements: measurements.map((m) => m[metric]),
    }));
    legend("canvas-legend", run.packages);
    document.getElementById("canvas-context")!.textContent =
      `Chrome ${run.browser.split(".")[0]} · 80×20 · ghostty-web ${run.version} · lower is better`;
    times(document.getElementById("canvas-chart")!, run.packages, workloads, canvasStat.value as Statistic);
  }
  for (const control of [build, measure, canvasStat]) control.addEventListener("change", updateCanvas);
  updateCanvas();

  document.getElementById("benchmark-panels")!.hidden = false;
}

const status = document.getElementById("benchmark-status")!;
status.textContent = "Loading recorded results…";
try {
  const response = await fetch(new URL("./benchmarks.json", import.meta.url));
  if (!response.ok) throw new Error("Benchmark data could not be loaded");
  show((await response.json()) as BenchmarkData);
  status.hidden = true;
  const section = window.location.hash.slice(1);
  if (section === "headless-costs") (document.getElementById(section) as HTMLDetailsElement).open = true;
  if (["webgl", "headless-costs", "paired-canvas", "cursor-replies"].includes(section))
    document.getElementById(section)!.scrollIntoView();
} catch {
  status.textContent = "The charts could not load. The methods and raw samples are linked above.";
}
