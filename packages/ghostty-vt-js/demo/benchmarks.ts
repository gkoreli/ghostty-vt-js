type Values<T> = Record<string, T>;
type Stats = {
  median: number | null;
  p95: number | null;
  n: number;
  observed?: number;
  missedBlocks?: number;
  blocks?: number;
  half?: number | null;
  ninetyFive?: number | null;
  scheduledWithin?: number;
};
type Series = Values<Stats>;
type Contrast = {
  median: number | null;
  low: number | null;
  high: number | null;
  lower: number;
  blocks: number;
  kept: number;
};
type Metric = Values<Series>;
type BlockCounts = { lower: number; blocks: number };
type Ratios = BlockCounts & { minimum: number; median: number; maximum: number };
type RuntimeResults = {
  agent: Metric;
  memory: Series;
  short: { elapsedMs: Metric; throughputMiBs: Metric };
  long: { elapsedMs: Metric; throughputMiBs: Metric };
};
export interface BenchmarkData {
  date: string;
  cpu: string;
  versions: Values<string>;
  profiles: Values<{ name: string; version: string; backend: string }>;
  addon: string;
  grid: { cols: number; rows: number };
  downloads: Values<Values<{ js: number; css: number; wasm: number; total: number }>>;
  browser: Values<Metric>;
  pairs: Values<Values<Values<Contrast>>>;
  headless: Values<RuntimeResults>;
  repetitions: Values<{ long: Values<Ratios>; short: Values<Ratios>; agent: Values<Ratios>; memory: BlockCounts }>;
  reuse: Values<{ exact: number; n: number }>;
  hold: Values<Values<string>>;
}
const labels: Values<string> = {
  open: "Fresh page",
  echo: "One echoed space",
  quiet: "Quiet terminal",
  busy: "Output in the same terminal",
  neighbors: "Six streaming neighbors",
  plain: "Plain log",
  styled: "Styled log",
  unicode: "CJK text",
  redraw: "Synchronized updates",
  stream30: "30 updates/s",
  stream120: "120 updates/s",
  sparse: "One changed cell",
  dense: "Full redraw",
  colored: "Styled redraw",
  history: "Append and read history",
  tasks: "Main thread busy",
  gap: "Animation callback gap",
  heap: "JavaScript heap",
  backing: "V8 backing storage",
  node: "Node.js",
  bun: "Bun",
};
const tones: Values<string> = { canvas: "vt", addon: "xterm", wgpu: "wterm" };
const engines: Values<string> = { webgl2: "WebGL2", dom: "DOM", canvas: "Canvas 2D" };
const configurations: Values<string[]> = {
  default: ["vt", "xterm", "coder", "wterm"],
  webgl: ["vt", "addon", "wgpu"],
  canvas: ["canvas", "coder"],
};
const bursts = ["plain", "styled", "unicode", "redraw"];
const typing = ["quiet", "busy", "neighbors"];
const streams = ["stream30", "stream120"];
const scenarios: Values<string[]> = { typing, echo: ["echo"], bursts, open: ["open"], stream: streams };
const report = "https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/terminals.md";
const sources: Values<string> = {
  session: "browser-sessions",
  api: "browser-api",
  headless: "headless-writes",
  agents: "agent-reads",
  resources: "memory-and-cpu",
  downloads: "downloads",
};
const historical: Values<string[]> = {
  webgl: ["session", "bursts", "capture", "webgl"],
  "paired-canvas": ["session", "bursts", "capture", "canvas"],
  "cursor-replies": ["api", "chromium", "reply", "canvas"],
  "headless-costs": ["agents", "node"],
};

const get = (id: string) => document.getElementById(id)!;
const num = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const display = (v: number, unit: string) => num.format(v) + (unit === "%" ? "" : " ") + unit;
function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function legend(labels: string[][]) {
  get("legend").replaceChildren(
    ...labels.map(([name, tone]) => {
      const li = document.createElement("li");
      const key = el("span", "swatch");
      key.dataset.tone = tone;
      key.setAttribute("aria-hidden", "true");
      li.append(key, name);
      return li;
    }),
  );
}
type Bar = { label: string; value: number | null; segments: [string, number][]; detail?: string; missing?: string };
type Group = { title?: string; bars: Bar[] };
function bars(groups: Group[], unit: string, coverage = false, assets = false, missing = "No capture") {
  const chart = get("chart");
  chart.className = coverage ? "has-coverage" : assets ? "assets" : "";
  const maximum =
    unit === "%" ? 100 : Math.max(...groups.flatMap((g) => g.bars.map((b) => b.value ?? 0)), Number.EPSILON);
  chart.replaceChildren(
    ...groups.map((group) => {
      const block = el("section", "group");
      if (group.title) block.append(el("h3", "", group.title));
      const list = el("ul", "results");
      for (const item of group.bars) {
        const li = el("li", item.value === null ? "result missing" : "result");
        const bar = el("span", "bar");
        bar.setAttribute("aria-hidden", "true");
        for (const [tone, n] of item.segments) {
          const segment = el("i", "");
          segment.dataset.tone = tone;
          segment.style.width = (100 * n) / maximum + "%";
          bar.append(segment);
        }
        li.append(
          el("span", "name", item.label),
          el("span", "value", item.value === null ? (item.missing ?? missing) : display(item.value, unit)),
          bar,
        );
        if (item.detail) li.append(el("span", "detail", item.detail));
        list.append(li);
      }
      block.append(list);
      return block;
    }),
  );
}
function caption(title: string, description: string, direction: string, context: string, caveat: string) {
  get("chart-title").textContent = title;
  get("description").textContent = description;
  get("direction").textContent = direction;
  get("context").textContent = context;
  get("caveat").textContent = caveat;
}

function show(data: BenchmarkData) {
  const controls = get("controls");
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("#experiments a"));
  const on = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
    new Date(data.date),
  );
  get("platform").textContent = "Measured " + on + " · " + data.cpu;
  get("platform").hidden = false;
  const chrome = "Chrome " + data.versions.chromium.split(".")[0];
  const grid = data.grid.cols + "×" + data.grid.rows;
  const versions: Values<string> = {
    chromium: chrome,
    firefox: "Firefox " + data.versions.firefox,
    webkit: "WebKit " + data.versions.webkit,
    alternate: chrome + " · alternate screen",
  };
  const runtimeOptions: Values<string> = { node: "Node.js " + data.versions.node, bun: "Bun " + data.versions.bun };
  function pairing(panel: string, keys: string[], which: string) {
    const menu = get("against") as HTMLSelectElement;
    const previous = menu.value;
    const peers = configurations[which].slice(1);
    if (which !== "canvas") peers.push("duplicate");
    menu.replaceChildren(
      ...peers.map((id) => new Option(id === "duplicate" ? "Same build (repeat)" : data.profiles[id].name, id)),
    );
    if (peers.includes(previous)) menu.value = previous;
    function render() {
      const id = which === "canvas" ? "canvas" : menu.value;
      const ms = (n: number | null) => (n === null ? "—" : display(n, "ms"));
      get("repeat-note").hidden = id !== "duplicate";
      get("pairs").replaceChildren(
        ...keys.map((key) => {
          const p = data.pairs[panel][key][id];
          const row = el("div", "pair");
          row.append(
            el("strong", "", labels[key]),
            el("span", "delta", ms(p.median)),
            el("span", "spread", ms(p.low) + " to " + ms(p.high)),
            el(
              "span",
              "freq",
              p.blocks ? p.lower + "/" + p.blocks + " blocks lower · " + p.kept + " pairs" : "No matched comparison",
            ),
          );
          return row;
        }),
      );
    }
    get("pairing").hidden = false;
    menu.onchange = render;
    render();
  }
  function repetitions(rt?: string, group?: "long" | "short" | "agent") {
    const times = rt && group ? data.repetitions[rt][group] : null;
    get("process-blocks").hidden = false;
    get("block-note").textContent = times
      ? "Each block ran all four packages in fresh processes. We count blocks where VT.js took less time than all three peers. Divide the fastest other time by the VT.js time in each block. A ratio above 1 favors VT.js."
      : "Each block measured all four packages in fresh processes. We count blocks where VT.js had a smaller RSS increase than every other package.";
    const ratio = (n: number) => num.format(n) + "×";
    const rows = times ? Object.keys(times) : Object.keys(runtimeOptions);
    get("repeats").replaceChildren(
      ...rows.map((key) => {
        const row = el("div", "pair");
        const result = times ? times[key] : data.repetitions[key].memory;
        row.append(
          el("strong", "", key === "redraw" ? "Full-screen redraws" : labels[key]),
          el("span", "delta", result.lower + "/" + result.blocks + " lower"),
        );
        if (times) {
          const timing = times[key];
          row.append(
            el("span", "spread", "Median " + ratio(timing.median)),
            el("span", "freq", ratio(timing.minimum) + " to " + ratio(timing.maximum)),
          );
        }
        return row;
      }),
    );
  }
  // Browsers rate-limit the History API. Render every selection immediately,
  // but let a burst of changes share a URL update. Never rewrite a new link.
  let pending: number | undefined;
  let lastSave = -Infinity;
  function share(route: string) {
    window.clearTimeout(pending);
    const source = location.hash;
    if (route === source) return;
    const save = () => {
      if (source !== location.hash) return;
      history.replaceState(null, "", route);
      lastSave = performance.now();
    };
    const remaining = lastSave + 200 - performance.now();
    if (remaining > 0) pending = window.setTimeout(save, Math.ceil(remaining));
    else save();
  }
  function update(next?: { panel: string; fields: Map<string, string> }) {
    get("pairing").hidden = true;
    get("process-blocks").hidden = true;
    const [entry, ...rest] = next ? [next.panel] : location.hash.slice(1).split("/");
    const [preset, ...state] = Object.hasOwn(historical, entry) ? historical[entry] : [entry, ...rest];
    const oldSections: Values<string> = {
      webgl: "webgl2",
      "paired-canvas": "canvas",
      "cursor-replies": "cursor-replies",
      "headless-costs": "structured-screens",
    };
    get("historical").hidden = !Object.hasOwn(oldSections, entry);
    if (!get("historical").hidden)
      (get("previous") as HTMLAnchorElement).href =
        report.replace("terminals.md", "1.18.0.md") + "#" + oldSections[entry];
    const panel = Object.hasOwn(sources, preset) ? preset : "session";
    for (const link of links) {
      if (link.hash === "#" + panel) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    (get("source") as HTMLAnchorElement).href = report + "#" + sources[panel];
    const previous = document.activeElement;
    const children: HTMLLabelElement[] = [];
    function select(id: string, name: string, options: Values<string>): string {
      const label = document.createElement("label");
      const box = document.createElement("select");
      box.id = id;
      // The program path adds a browser selector and percentages remove
      // the percentile selector. Keep a chosen renderer in either case.
      const key = next?.fields.get(id) ?? state[children.length];
      for (const [value, title] of Object.entries(options)) box.add(new Option(title, value));
      box.value = Object.hasOwn(options, key) ? key : Object.keys(options)[0];
      label.append(el("span", "", name), box);
      children.push(label);
      return box.value;
    }
    const compare = () =>
      select("renderers", "Compare", { default: "Package defaults", webgl: "WebGL2", canvas: "Canvas 2D" });
    const statistic = () =>
      select("stat", "Statistic", { median: "Median", p95: "95th percentile" }) as "median" | "p95";
    const runtime = () => select("runtime", "Runtime", runtimeOptions);
    const higher = "Higher is better",
      lower = "Lower is better";

    function plot(
      rows: Metric,
      keys: string[],
      which: string,
      metric: "median" | "p95" | "coverage" | "deadline" | "half" | "ninetyFive",
      unit: string,
      scale = 1,
      showCoverage = false,
      host = false,
    ) {
      const ids = configurations[which];
      legend(
        ids.map((id) => {
          const p = data.profiles[id];
          const title =
            p.name +
            " " +
            p.version +
            (host ? "" : " · " + engines[p.backend]) +
            (id === "addon" ? " (addon " + data.addon + ")" : "");
          return [title, tones[id] ?? id];
        }),
      );
      bars(
        keys.map((k) => ({
          title: panel === "headless" && k === "redraw" ? "Full-screen redraws" : labels[k],
          bars: ids.map((id) => {
            const p = data.profiles[id];
            const entry = rows[k][id];
            const n = entry.n;
            const observed = entry.observed ?? n;
            const raw =
              metric === "coverage"
                ? (100 * observed) / n
                : metric === "deadline"
                  ? (100 * entry.scheduledWithin!) / n
                  : (entry[metric] ?? null);
            const value = raw === null ? null : raw * scale;
            const detail = showCoverage
              ? (metric === "deadline" ? entry.scheduledWithin : observed) +
                " / " +
                n +
                (metric === "deadline" ? " in time" : " captured")
              : undefined;
            return {
              label: p.name,
              value,
              detail,
              missing: entry.missedBlocks ? "Load missed" : undefined,
              segments: [[tones[id] ?? id, value ?? 0] as [string, number]],
            };
          }),
        })),
        unit,
        showCoverage,
        false,
        metric === "half" || metric === "ninetyFive" ? "Unreached" : "No capture",
      );
    }
    if (panel === "session") {
      const scenario = select("scenario", "Workload", {
        typing: "Typing under load",
        echo: "One-byte echo",
        bursts: "Command output",
        open: "Fresh open",
        stream: "Updating status",
      });
      const entryPoints = {
        capture: "Captured output",
        program: "Program reply",
        scheduled: "Scheduled reply",
        sent: "Last output sent",
        afterSend: "After last send",
        deadline: "By 33.33 ms",
        coverage: "Capture coverage",
        targets: "Time to coverage",
      };
      const signal = select(
        "endpoint",
        "Measure",
        scenario === "stream"
          ? {
              coverage: "Capture coverage",
              deadline: "By 33.33 ms",
              capture: "Captured output",
              targets: "Time to coverage",
            }
          : scenario === "echo"
            ? {
                capture: "Captured output",
                deadline: "By 33.33 ms",
                coverage: "Capture coverage",
                targets: "Time to coverage",
              }
            : entryPoints,
      );
      const share = signal === "deadline" || signal === "coverage";
      const targets = signal === "targets";
      const isCapture = share || signal === "capture" || targets;
      const platform = isCapture
        ? "chromium"
        : select("session-browser", "Browser", {
            chromium: versions.chromium,
            firefox: versions.firefox,
            webkit: versions.webkit,
          });
      const which = compare();
      const stat =
        signal === "deadline" || signal === "coverage"
          ? signal
          : targets
            ? (select("stat", "Target", { half: "50% of inputs", ninetyFive: "95% of inputs" }) as
                "half" | "ninetyFive")
            : statistic();
      const key = isCapture ? "capture" : signal + (platform === "chromium" ? "" : "-" + platform);
      const rows = data.browser[key],
        keys = scenarios[scenario];
      const begin =
        scenario === "open"
          ? "navigation to a fresh page"
          : scenario === "stream"
            ? "the request for a new status"
            : "the browser key command";
      const echo = scenario === "echo";
      const context =
        scenario === "open"
          ? "Includes a local uncached load, initialization, a WebSocket connection and the first terminal output."
          : scenario === "stream"
            ? "A PTY program rewrites 17 rows on a fixed schedule. The browser can combine intermediate updates."
            : scenario === "bursts"
              ? "A trusted key asks the PTY program for 16,384 lines or 512 synchronized updates."
              : echo
                ? "A program in a pseudoterminal (PTY) echoes one space byte over a local WebSocket. A background color set before timing makes each new cell visible."
                : "Each trusted key travels over a local WebSocket to a program in a pseudoterminal (PTY). It writes a prompt and a status line.";
      const clock = "The timer starts with " + begin + " and stops when ";
      const explanations: Values<[string, string]> = {
        scheduled: [
          "Time from schedule to verified reply",
          "This includes any delay launching the key as well as the program's confirmation. Navigation starts immediately in the open test.",
        ],
        targets: [
          "Time to capture " + (stat === "half" ? "50%" : "95%") + " of all responses",
          "We time every response from its own launch. A target is unreached when too few responses appeared in the capture.",
        ],
        capture: [
          "Time to captured output",
          clock +
            "the controller receives a Chrome frame containing " +
            (echo ? "the new cell." : "the matching terminal marker."),
        ],
        program: [
          "Time to a verified reply",
          clock + "the controller receives confirmation of the correct cursor report from the program.",
        ],
        sent: ["Time to the last send", clock + "the WebSocket bridge queues the final output packet for the browser."],
        afterSend: [
          "Time after the last send",
          "The timer runs from the last output send until the program confirms the cursor report. Parsing can begin before that send.",
        ],
        coverage: [
          "Which updates reached the capture?",
          echo
            ? "Each echoed cell counts once, including cells that first appear together in one image."
            : "This counts distinct markers as a share of scheduled updates. Coalesced or uncaptured markers stay in the denominator.",
        ],
        deadline: [
          "Captured within 33.33 ms",
          "Each scheduled update gets two 60 Hz frame intervals to reach capture. The budget includes launch delays.",
        ],
      };
      const [title, subtitle] = explanations[signal];
      const exclusions = keys.flatMap((k) =>
        configurations[which].flatMap((id) => {
          const d = rows[k][id];
          return d.missedBlocks
            ? [
                data.profiles[id].name +
                  " missed the full load for " +
                  labels[k].toLowerCase() +
                  " in " +
                  d.missedBlocks +
                  "/" +
                  d.blocks +
                  " blocks.",
              ]
            : [];
        }),
      );
      const counts = keys.map((k) => rows[k].vt.n);
      const n = counts.every((count) => count === counts[0]) ? counts[0] + " per bar" : "Issued counts shown per bar";
      const note = targets
        ? "Each response is timed from its own launch through receipt of the matching image. We use the first latency that covers the selected share. Missing images stay in the denominator. Capture includes image encoding and transport."
        : isCapture
          ? "Capture includes image encoding and transport. " +
            (echo ? "One image can show multiple cells. " : "") +
            "Latency covers observed output only. A missed capture does not tell us whether a person saw the image."
          : "Program replies use a separate pass with capture disabled. A program can receive its reply before a frame is drawn. Stage medians need not add up.";
      caption(
        title,
        context + " " + subtitle,
        share ? higher : lower,
        versions[platform] + " · " + grid + " · 16 pages per setup · " + n,
        note +
          (exclusions.length
            ? " " + exclusions.join(" ") + " The chart withholds the whole affected measurement."
            : "") +
          (scenario === "open" ? " Opening uses local, uncompressed files. With 16 pages p95 is the maximum." : ""),
      );
      plot(rows, keys, which, stat, share ? "%" : "ms", 1, isCapture);
      if (!share && !targets && data.pairs[key]) pairing(key, keys, which);
    } else if (panel === "api") {
      const platform = select("browser", "Browser", versions);
      const metric = select("measure", "Measure", { reply: "Cursor reply", returned: "Write return" });
      const which = compare();
      const stat = statistic();
      const returned = metric === "returned";
      caption(
        returned ? "When do the writes return?" : "When does the terminal answer?",
        "The first write starts the clock. " +
          (returned
            ? "It stops when all 33 calls have returned. A queued terminal can still have parsing to do."
            : "It stops at the correct cursor response after the full burst. This test has no WebSocket, PTY or screen capture."),
        lower,
        versions[platform] + " · " + grid + " · 128 bursts per bar · 8 target frame phases",
        (platform === "alternate"
          ? "This control runs in the alternate screen and checks zero retained history. "
          : "Each library received a 1,000-row scrollback request. Actual depth varied. ") +
          "All use write(chunk) without completion callbacks. Renderer choice can affect scheduling even though the timer stops at the API.",
      );
      plot(data.browser[platform + "-" + metric], bursts, which, stat, returned ? "µs" : "ms", returned ? 1000 : 1);
      if (!returned) pairing(platform + "-reply", bursts, which);
    } else if (panel === "headless") {
      const rt = runtime();
      const size = select("volume", "Input", { long: "128 messages", short: "One message" });
      const m = select("measure", "Measure", { throughputMiBs: "Throughput", elapsedMs: "Wall time" });
      const stat = statistic();
      const rate = m === "throughputMiBs";
      caption(
        rate
          ? size === "long"
            ? "Sustained write throughput"
            : "Single-message throughput"
          : "Time to finish writing",
        (size === "long"
          ? "The terminal receives 7.80–7.92 MiB through 128 public writes."
          : "The terminal receives the first 62–64 KiB message of each larger workload.") +
          " Timing ends when the last message is parsed. Screen and cursor checks follow.",
        rate ? higher : lower,
        runtimeOptions[rt] + " · 100×24 · alternate screen · 24 fresh processes per bar",
        "xterm.js completes writes asynchronously. Short messages include that scheduling delay. Other engines return after parsing. " +
          (rate
            ? "The 95th percentile of throughput is a high rate. Use wall time for slow runs."
            : "Opening the terminal and preparing data happen outside this timer."),
      );
      plot(
        data.headless[rt][size as "long" | "short"][m as "throughputMiBs" | "elapsedMs"],
        bursts,
        "default",
        stat,
        rate ? "MiB/s" : "ms",
        1,
        false,
        true,
      );
      repetitions(rt, size as "long" | "short");
    } else if (panel === "agents") {
      const rt = runtime();
      const stat = statistic();
      caption(
        "Time to a usable UTF-8 answer",
        "The clock starts at the write and stops when the agent has its own copy of the UTF-8 text. The first three tasks return the visible screen. The fourth includes retained history.",
        lower,
        runtimeOptions[rt] + " · 100×24 · 24 process medians per bar · 32 reads per process",
        "The xterm.js times include asynchronous write completion. The other three use synchronous headless writes. The benchmark checks the exact output, cursor and applicable style after timing. Clean terminals are timed separately from the reuse check.",
      );
      plot(data.headless[rt].agent, ["sparse", "dense", "colored", "history"], "default", stat, "µs", 1, false, true);
      repetitions(rt, "agent");
    } else if (panel === "resources") {
      const k = select("resource", "Resource", {
        memory: "Headless memory",
        tasks: "Browser main thread",
        gap: "Animation callbacks",
        heap: "JS heap",
        backing: "V8 backing storage",
      });
      if (k === "memory") {
        const stat = statistic();
        caption(
          "Memory per populated terminal",
          "Each worker opens twelve terminals and feeds each a distinct 384-line transcript. It measures the change in resident set size (RSS) with garbage collection before and after.",
          lower,
          "24 fresh processes per bar · 12 panes per process",
          "The change includes runtime, allocator and engine effects. It can depend on already-resident pages. This is the per-pane share of a process-level change.",
        );
        plot(
          { node: data.headless.node.memory, bun: data.headless.bun.memory },
          ["node", "bun"],
          "default",
          stat,
          "MiB",
          1,
          false,
          true,
        );
        repetitions();
      } else {
        const which = compare(),
          stat = statistic();
        const cpu = k === "tasks" || k === "gap";
        const text: Values<string> = {
          tasks: "Chrome main-thread task duration as a share of elapsed time.",
          gap: "Median gap between successive animation callbacks in each window. Callback counts cannot establish how many images appeared.",
          heap: "JavaScript heap used by the Chrome isolate after forced garbage collection.",
          backing: "V8 backing storage for array buffers and external strings after forced garbage collection.",
        };
        caption(
          "Six streaming panes and a foreground terminal",
          text[k] + " Each neighbor receives 60 scheduled updates per second after the latency tests.",
          k === "gap" ? "Compare with the frame interval" : lower,
          chrome + " · 16 pages per setup · 2 seconds per window",
          cpu
            ? "The 36 warmup updates precede 120 measured updates. Each pane must reach the last status. This separate window has no frame capture."
            : "These isolate counters exclude some browser and GPU costs. Keep them separate from process RSS and from each other.",
        );
        plot(data.browser.resources, [k], which, stat, k === "tasks" ? "%" : k === "gap" ? "ms" : "MiB");
      }
    } else {
      const coding = select("encoding", "Encoding", { brotli: "Brotli 11", gzip: "gzip 9", raw: "Uncompressed" });
      const which = compare();
      caption(
        "Complete browser downloads",
        "The measured terminal imports, minified with Bun " +
          data.versions.bun +
          ". Each total counts the engine and required stylesheet once.",
        lower,
        "Sizes in KiB · 1 KiB = 1,024 bytes · excludes HTTP headers",
        "VT.js serves a separate cacheable WebAssembly file. ghostty-web and wterm embed their engines in JavaScript. Both xterm.js configurations include CSS. The WebGL2 configuration includes the addon.",
      );
      legend([
        ["JavaScript", "js"],
        ["Separate Wasm", "wasm"],
        ["Stylesheet", "css"],
      ]);
      bars(
        [
          {
            bars: configurations[which].map((id) => {
              const row = data.downloads[coding][id];
              const segments = (["js", "wasm", "css"] as const)
                .filter((k) => row[k])
                .map((k) => [k, row[k] / 1024] as [string, number]);
              return {
                label: data.profiles[id].name,
                value: row.total / 1024,
                segments,
                detail:
                  data.profiles[id].version +
                  " · " +
                  segments.map(([k, v]) => k.toUpperCase() + " " + display(v, "KiB")).join(" · "),
              };
            }),
          },
        ],
        "KiB",
        false,
        true,
      );
    }
    controls.replaceChildren(...children);
    const selected = Array.from(controls.querySelectorAll("select"), (field) => field.value);
    const route = "#" + [panel, ...selected].join("/");
    if (next) share(route);
    if (previous instanceof HTMLSelectElement) document.getElementById(previous.id)?.focus({ preventScroll: true });
  }

  controls.addEventListener("change", () => {
    const panel = links.find((link) => link.hasAttribute("aria-current"))!.hash.slice(1);
    update({ panel, fields: new Map(Array.from(controls.querySelectorAll("select"), (s) => [s.id, s.value])) });
  });
  window.addEventListener("hashchange", () => {
    window.clearTimeout(pending);
    update();
  });
  update();
  get("benchmark-panels").hidden = false;
}

const status = get("benchmark-status");
status.textContent = "Loading the recorded results…";
try {
  const response = await fetch(new URL("./benchmarks.json", import.meta.url));
  if (!response.ok) throw Error("No benchmark data");
  show((await response.json()) as BenchmarkData);
  status.hidden = true;
} catch {
  status.textContent = "The charts could not load. The full report and raw samples are linked above.";
}
