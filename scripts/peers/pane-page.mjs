// The same script-free document opens offline next to the raw results and on Pages.
// Use the evidence pipeline's validated numbers, with no terminal or chart library in the browser.
import { paired, captureTargets, distribution } from "./summarize.mjs";
import { cadences, streamRates } from "./pane-streams.mjs";
import { sites } from "./pane-host.mjs";
import { surfaceModes } from "./pane-surfaces.mjs";
import { featured as products, presentations, peers, hundredths } from "./pane-setups.mjs";
const names = {
  vt: "VT.js default",
  offscreen: "VT.js offscreen",
  addon: "xterm.js",
  coder: "ghostty-web",
  wgpu: "wterm",
  front: "VT.js · active only",
  sides: "VT.js · neighbors only",
};
const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const num = (v, unit) =>
  v === null
    ? "Unavailable"
    : unit === "ms"
      ? hundredths(v) + " ms"
      : fmt.format(v) + (unit === "%" ? "%" : unit ? " " + unit : "");
const text = (value) =>
  String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const sum = (values) => values.reduce((a, b) => a + b, 0);
const pct = (n, all) => (100 * n) / all;
const methods = "https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/webgl2-panes/";
const link = (anchor, label) => `<a href="${methods}results.md#${anchor}">${label} ↗</a>`;

function chart(title, description, values, unit, limit, more = false, ids = products) {
  const rows = ids.map((id) => [id, ...values(id)]);
  const max = limit ?? Math.max(1, ...rows.map(([, v]) => v ?? 0));
  const cells = rows.map(([id, v, detail]) => {
    const width = v === null ? 0 : Math.max(0, Math.min(100, (100 * v) / max));
    return `<li class="${id}" data-product="${id}">
          <span class="name">${names[id]}</span>
          <b>${v === null && unit === "B" ? "Canvas 2D" : num(v, unit)}</b>
          <span class="track" aria-hidden="true">${v === null ? "" : `<i style="width:${width.toFixed(4)}%"></i>`}</span>
          ${detail ? `<small>${detail}</small>` : ""}
        </li>`;
  });
  return `<article>
    <h3>${title}</h3><p>${description}</p>
    <ul>${cells.join("\n        ")}</ul>
    <small class="direction">${more ? "Higher means more captured" : "Lower is better"}</small>
  </article>`;
}

function compare(title, id, labels, render) {
  const choice = (i) =>
    `<input type="radio" id="${id}-${i}" name="${id}" ${i === 0 ? "checked" : ""}><label for="${id}-${i}">${labels[i]}</label>`;
  return `<fieldset><legend>${title}</legend>
    ${labels.map((_, i) => choice(i)).join("")}
    ${labels.map((label, i) => `<div class="duo" data-choice="${i}" data-title="${label}">${render(i)}</div>`).join("\n    ")}
  </fieldset>`;
}

function heading(number, id, title, subtitle) {
  return `<h2 id="${id}"><span>${number}</span>${title}</h2><p class="lede">${subtitle}</p>`;
}

function pairing(samples) {
  const rows = [...peers, null].map((id) => {
    const cells = presentations.map(({ id: base, repeat }) => {
      const result = paired(samples[base], samples[id ?? repeat]);
      const value = result.median;
      const gap = value === null ? "—" : (value >= 0.005 ? "+" : "") + num(value, "ms");
      return `<td>${gap}<small>${result.lower} / ${result.blocks} earlier</small></td>`;
    });
    return `<tr><th scope="row">${id ? names[id] : "Same setup"}</th>${cells.join("")}</tr>`;
  });
  const plots = presentations.map(
    ({ label, plot }) =>
      `<a href="${plot}"><img loading="lazy" src="${plot}" alt="${label} WebGL2 · open the chart of paired differences for all twenty blocks"></a>`,
  );
  return `<details>
    <summary>How often was the VT.js image earlier?</summary>
    <p>Compare matching keys within each block of fresh pages. Each column shows the median gap for a VT.js mode and the number of blocks it led. Negative numbers favor VT.js. The last row compares each mode with a second run of the same setup.</p>
    <table><thead><tr><th scope="col">Compared with</th><th scope="col">Default</th><th scope="col">Offscreen</th></tr></thead><tbody>${rows.join("")}</tbody></table>
    ${plots.join("\n    ")}
  </details>`;
}

export function panePage({ info, versions, t, b, resources, replies, streams, surfaces, rates, sitesData, deferral }) {
  const version = (id) => text(info.controls.packages[id].version);
  const images = t.capture.neighbors;
  const deadline = (id) => {
    const d = images[id];
    return pct(d.scheduledWithin, d.n);
  };
  const ms = (index) => (index ? "p95" : "median");
  const rank = (samples) => captureTargets(samples).half;
  const count = (values) => values.filter((v) => v !== null).length + " / " + values.length;
  // Keep each scale fixed across the two radio selections.
  const limit = (value) => Math.ceil(Math.max(1, ...products.flatMap((id) => [0, 1].map((i) => value(id, i) ?? 0))));
  const imageMax = limit((id, i) => images[id][ms(i)]);
  const replyMax = limit((id, i) => t.program.neighbors[id][ms(i)]);
  const latency = compare("Summary statistic", "stat", ["Median", "95th percentile"], (index) => {
    const end = ms(index);
    return (
      chart(
        "Key to captured image",
        "From issuing a key until the controller receives the first matching Chrome image.",
        (id) => {
          const d = images[id];
          return [d[end], (d.observed ?? d.n) + " / " + d.n + " captured"];
        },
        "ms",
        imageMax,
      ) +
      chart(
        "Key to confirmed reply",
        "From issuing a key until the program confirms the exact cursor report in a separate run.",
        (id) => {
          const d = t.program.neighbors[id];
          return [d[end], d.missedBlocks ? "Load missed" : d.n + " replies"];
        },
        "ms",
        replyMax,
      )
    );
  });
  const clockLimit = (key) =>
    Math.max(...replies.flatMap(({ setups }) => products.map((id) => setups[id][key].median ?? 0))) || 1;
  const observed = (id) => `<b>${deferral[id].held} of ${deferral[id].samples}</b>`;
  const policy = `<aside class="trace">
      <h3>Why did Chrome take longer to deliver some replies?</h3>
      <p>Chrome can postpone work after a key while the page has a frame pending. A separate trace saw that policy between keydown and output for ${observed("vt")} keys with default VT.js, ${observed("addon")} with xterm.js, ${observed("wgpu")} with wterm and ${observed("offscreen")} with VT.js offscreen.</p>
      <p>Disabling the policy in a diagnostic run narrowed the gap. The comparisons use normal settings. ${link("separate-chrome-traces", "Check the two runs")}</p>
    </aside>`;
  const path = compare(
    "Browser engine",
    "engine",
    replies.map((r) => r.name),
    (index) => {
      const { setups } = replies[index];
      const leg = (key, title, description) =>
        chart(
          title,
          description,
          (id) => {
            const result = setups[id],
              d = result[key];
            return [
              d.median,
              result.valid === result.blocks
                ? d.n + " keys"
                : "Load covered " + result.valid + " of " + result.blocks + " blocks",
            ];
          },
          "ms",
          clockLimit(key),
        );
      return (
        leg("before", "Keydown to output", "Key handling, the local program and browser delivery of its response.") +
        leg("report", "Output to outgoing reply", "Time to queue the bytes, parse them and send the cursor report.") +
        (index === 0 ? policy : "")
      );
    },
  );
  const gpu = chart(
    "Vertex data per update",
    "Mean bytes sent to WebGL2 array buffers across all six neighbors.",
    (id) => {
      const { bytes, updates } = resources[id];
      return updates ? [bytes, updates + " settled updates"] : [null, "No WebGL2 backend"];
    },
    "B",
  );
  const cpu = chart(
    "Renderer main-thread CPU",
    "Median share of one core during two seconds of streaming, with page layout counts.",
    (id) => {
      const { thread, layouts, windows } = resources[id];
      return [thread?.median ?? null, fmt.format(layouts) + " layouts · " + windows + " windows"];
    },
    "%",
  );
  const stream = (id, index) => streams.filter((p) => p.mode === cadences[index] && p.arm === id);
  const span = limit((id, i) => rank(stream(id, i).flatMap((p) => p.ages)));
  const progress = compare("Spacing between messages", "schedule", ["Six together", "Staggered"], (index) => {
    return (
      chart(
        "Age of the last image",
        "How old was each neighbor’s latest captured update when the next key went out?",
        (id) => {
          const values = stream(id, index).flatMap((p) => p.ages);
          return [rank(values), count(values) + " known"];
        },
        "ms",
        span,
      ) +
      chart(
        "Updates seen",
        "Share of distinct neighbor updates found in Chrome captures.",
        (id) => {
          const counts = stream(id, index).flatMap((p) => p.counts);
          const n = sum(counts.map((r) => r.seen)),
            all = sum(counts.map((r) => r.n));
          return [pct(n, all), fmt.format(n) + " / " + fmt.format(all) + " seen"];
        },
        "%",
        100,
        true,
      )
    );
  });
  const shown = ["vt", "offscreen", "front", "sides", ...peers];
  function presentationCharts(data, modes, ids, showCpu = false) {
    const samplesFor = (id, index, metric) => {
      const [arm, neighbor] = id === "front" ? ["offscreen", "vt"] : id === "sides" ? ["vt", "offscreen"] : [id, id];
      return data
        .filter((p) => p.arm === arm && p.neighbor === neighbor && p.mode === modes[index])
        .flatMap((p) => p[metric]);
    };
    return (index, key, caption, description) => {
      const value = (samples) => (key === "delivery" ? distribution(samples).median : rank(samples));
      const max = Math.ceil(
        Math.max(1, ...ids.flatMap((id) => modes.map((_, i) => value(samplesFor(id, i, key)) ?? 0))),
      );
      return chart(
        caption,
        description,
        (id) => {
          const samples = samplesFor(id, index, key);
          const detail =
            key === "delivery"
              ? samples.length + " keys"
              : count(samples) + (key === "visible" ? " captured" : " known");
          if (showCpu && key === "visible") {
            const cpu = distribution(samplesFor(id, index, "thread")).median;
            return [value(samples), detail + " · " + num(cpu, "ms") + " CPU/run"];
          }
          return [value(samples), detail];
        },
        "ms",
        max,
        false,
        ids,
      );
    };
  }
  const surfaceChart = presentationCharts(surfaces, surfaceModes, shown);
  const rateChart = presentationCharts(
    rates,
    streamRates,
    shown.filter((id) => id !== "front"),
    true,
  );
  const frequency = compare(
    "Updates per second per neighbor",
    "frequency",
    streamRates.map((rate) => rate + " per second"),
    (i) =>
      rateChart(
        i,
        "visible",
        "Key to captured image",
        "Time to capture half the answers. CPU/run is the median main-thread time for the whole trial, including settling.",
      ) +
      rateChart(
        i,
        "ages",
        "Neighbor freshness",
        "Age of the last captured neighbor update at each key command, using the 50% rank.",
      ),
  );
  const targets = compare(
    "Traffic and host animation",
    "loop",
    ["Broadcast", "Six staggered", "Six simultaneous", "Six plus animation"],
    (i) =>
      surfaceChart(i, "visible", "Key to captured image", "Time until half of all key commands had a matching image.") +
      surfaceChart(
        i,
        "delivery",
        "Time to receive output",
        "Median delay from keydown to receiving the foreground response in the browser.",
      ),
  );
  const side = (id, i) => sitesData.filter((p) => p.mode === sites[i] && p.arm === id);
  const latencyMax = limit((id, i) => rank(side(id, i).flatMap((p) => p.visible)));
  const ageMax = limit((id, i) => rank(side(id, i).flatMap((p) => p.ages)));
  const host = compare("Neighbor placement", "placement", ["Same process", "Separate process"], (i) => {
    const v = (id, key) => side(id, i).flatMap((p) => p[key]);
    return (
      chart(
        "Foreground response",
        "Time until half of all key commands had a matching Chrome image.",
        (id) => {
          const keys = v(id, "visible");
          return [rank(keys), count(keys) + " captured"];
        },
        "ms",
        latencyMax,
      ) +
      chart(
        "Neighbor freshness",
        "Age of the latest captured updates at the foreground key, using the 50% rank.",
        (id) => {
          const values = v(id, "ages");
          return [rank(values), count(values) + " known"];
        },
        "ms",
        ageMax,
      )
    );
  });
  const onTime = products
    .map((id) => `<span class="${id}">${names[id]} <b>${num(deadline(id), "%")}</b></span>`)
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Six streaming neighbors · Ghostty VT.js</title>
  <meta name="description" content="Compare terminal image latency, program replies, vertex uploads and output freshness in seven active browser terminals.">
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <header><a class="brand" href="https://gkoreli.github.io/ghostty-vt-js/">ghostty-vt-js</a>
    <nav aria-label="Benchmarks"><a href="https://gkoreli.github.io/ghostty-vt-js/benchmarks.html">Stable packages</a><a href="${methods}README.md">Methods &amp; data ↗</a></nav>
  </header>
  <main>
    <div class="intro">
      <p class="kicker">Development build · ${text(info.latest?.slice(0, 10) ?? "Pinned packages")} · ${text(info.environment.cpu)}</p>
      <h1>Six streaming neighbors</h1>
      <p>Type in one terminal while six others each get 60 updates per second. How soon does the answer appear, and do the other panes keep up?</p>
    </div>
    <div class="key" role="group" aria-label="Packages and renderers">
      <span class="vt">VT.js default · WebGL2</span><span class="offscreen">VT.js offscreen · WebGL2</span><span class="addon">xterm.js ${version("xterm")} · WebGL ${version("webgl")}</span>
      <span class="wgpu">wterm ${version("wterm")} · WebGL2</span><span class="coder">ghostty-web ${version("coder")} · Canvas</span>
    </div>
    <p class="modes">Both VT.js modes use the same unreleased build. <b>Default</b> draws directly to the page canvas. <b>Offscreen</b> sets <code>offscreenCanvas: true</code> on all seven terminals. Both run on the main thread. <a href="${methods}README.md#when-to-use-offscreencanvas">When to use it ↗</a></p>
    <section>
      ${heading("01", "typing", "Two ways to finish a keystroke", `In Chrome ${text(versions.chromium.split(".")[0])}, a trusted key travels over a local WebSocket to a program in a pseudoterminal. The program can continue while the browser prepares the image.`)}
      ${latency}
      <div class="deadline"><strong>Image by 33.33 ms</strong>${onTime}</div>
      <p class="note">Image times cover matched responses through PNG delivery. The deadline starts at the scheduled key time and counts every missed image as late. ${link("what-a-key-cost-with-six-neighbors", "See every setup")}</p>
      ${pairing(b.capture.neighbors)}
    </section>
    <section>
      ${heading("02", "reply", "How long did the terminal have the bytes?", "A separate run starts the clock at the browser’s keydown event. It measures the wait for the program’s output and the time the terminal takes to answer after that output arrives.")}
      ${path}
      <p class="note">Chrome ${text(versions.chromium.split(".")[0])}, Firefox ${text(versions.firefox)} and WebKit ${text(versions.webkit)}. The charts show medians on different scales. Values below the browser clock’s precision can round to zero. Times can come from different keys and need not add up. We withhold a result if the six streams did not overlap every key. ${link("how-much-time-remained-after-the-output-arrived", "Check each interval and the total")} · ${link("did-the-reply-leave-before-write-returned", "Reply order")} · ${link("where-did-the-slowest-replies-wait", "Slowest 5% of replies")} · ${link("how-long-did-the-shared-webgl2-copies-take", "Investigate wterm’s missed load in Firefox")}</p>
    </section>
    <section>
      ${heading("03", "work", "What the renderers asked the browser to do", "These Chrome tests isolate two costs. An image can still wait for a browser frame after the renderer finishes its work.")}
      <div class="duo">${gpu}${cpu}</div>
      <p class="note">Vertex data excludes texture transfers and tile copies. This run let every update settle at a pixel ratio of 1. The CPU test used continuous output and a fresh page per setup. Neither counter measures GPU time. ${link("how-much-data-reached-the-webgl2-api", "Check all three pixel ratios")} · ${link("cpu-on-the-same-renderer-thread", "Check CPU on one thread")}</p>
    </section>
    <section>
      ${heading("04", "neighbors", "What happened in the other six panes?", "We sent 360 separate messages per second. Each pane displayed a colored stripe identifying its newest update. The same captured images show the foreground answer and those stripes.")}
      ${progress}
      <p class="note">Age uses the 50% rank across all checks, including unknown ages. Coalesced updates and gaps in capture can both reduce the count. ${link("what-could-we-see-in-the-other-panes", "Check the tails")}</p>
    </section>
    <section>
      ${heading("05", "surfaces", "Which panes need OffscreenCanvas?", "Enable the option on all seven panes, just the active terminal or only the six neighbors. Send one shared message or six separate ones. The last two tests use identical timing. Only the last adds a continuous animation callback to the page.")}
      ${targets}
      <p class="note">The extra callback records the time and requests another frame without drawing. We verified that it ran throughout the test. The full results include the age of the other panes’ images. ${link("which-panes-need-the-option", "Check freshness")} · ${link("how-did-each-layout-compare-with-the-other-libraries", "Compare all four layouts in both cycles")}</p>
    </section>
    <section>
      ${heading("06", "rates", "How fast are the streams?", "We changed how often each pane received an update while keeping the same display settings. All six neighboring messages were due together. We captured the foreground response and the newest visible update on every pane.")}
      ${frequency}
      <p class="note">The page ran without the extra animation loop. A capture can show one update per pane. A faster stream can skip more intermediate images while still showing fresh output. ${link("how-does-the-update-rate-affect-the-result", "Check delivery, coverage and paired differences")} · ${link("how-much-main-thread-time-did-each-rate-use", "CPU by rate")} · ${link("what-did-the-second-submission-cost", "Cost of the second draw")}</p>
    </section>
    <section>
      ${heading("07", "placement", "What if the neighbors run in another process?", "Here the neighbors share an iframe and a second socket. Changing the site serving that frame changes where Chrome runs it. Trace marks verify the actual placement.")}
      ${host}
      <p class="note">These are separate host experiments. A second process can add memory and communication costs. The library leaves this decision to the application. ${link("does-placing-the-neighbors-in-another-renderer-process-help", "View the paired results")}</p>
    </section>
  </main>
  <footer><p>One unreleased build of VT.js · <a href="${methods}build.json">Verify package ${text(info.controls.candidate.javascript.sha256.slice(0, 10))}</a></p>
  <a href="${methods}results.md">Full results ↗</a></footer>
</body>
</html>
`;
}
