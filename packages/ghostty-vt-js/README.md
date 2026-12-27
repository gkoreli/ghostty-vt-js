<h1 align="center">
  <a href="https://gkoreli.github.io/ghostty-vt-js/"><img src="https://gkoreli.github.io/ghostty-vt-js/favicon.svg" width="80" height="80" alt="Ghostty VT.js demo"></a>
  <br>
  Ghostty VT.js
</h1>

<p align="center">Read a terminal from code, draw it in a browser, or share a running session.</p>

<p align="center">
  <a href="https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md"><strong>Get started</strong></a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/">Live demo</a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/playground.html">Playground</a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/benchmarks.html">Benchmarks</a> ·
  <a href="#know-the-limits">Limitations</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@gkoreli/ghostty-vt-js"><img src="https://img.shields.io/npm/v/@gkoreli/ghostty-vt-js?label=npm&amp;color=503ee4" alt="Latest version on npm"></a>
</p>

When a program rewrites a progress bar, an agent needs the line that remains. Ghostty VT.js
runs Ghostty's [signed libghostty-vt 1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0)
and gives you the resulting screen, cursor, styles, events and replies. The npm package
includes WebAssembly and TypeScript declarations. No Zig or desktop app required.

```sh
bun add @gkoreli/ghostty-vt-js
```

## Read a screen from code

Run this in Node.js 22+ or Bun 1.4.2+. The program erases the progress line before printing its result.

```js
import { createHeadlessTerminal, text, textOf, until } from "@gkoreli/ghostty-vt-js/headless";

const terminal = await createHeadlessTerminal({ columns: 24, rows: 2 });
try {
  const done = until(terminal, text("Tests passed"), { timeout: 1000 });
  terminal.write("Building 20%\r\x1b[2KBuilt\r\nTests passed");
  const { screen } = await done;
  console.log(textOf(screen)); // "Built\nTests passed"
} finally {
  terminal.dispose();
}
```

For a live process, feed pseudoterminal (PTY) output to `write` and send `onReply` bytes back to
the PTY. [Wait for a command](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#wait-for-a-program) with OSC 133 shell
integration when exit status matters. Treat program reports as untrusted input.

## The numbers

Ghostty VT.js 1.18.0 on an Apple M5 with Chrome 159, Node 24.22.2 and Bun 1.5.0.
[Explore the charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html) or
[check the samples and methods](https://github.com/gkoreli/ghostty-vt-js/blob/d18d628c2115695513c03353681936148237ae3c/docs/benchmarks/1.18.0.md).

### WebGL2 in the browser

The default `renderer: "auto"` selected WebGL2. It falls back to Canvas 2D when
WebGL2 is unavailable. xterm.js used `@xterm/addon-webgl` 0.19.0.
The table shows **median milliseconds from the first write to the render event**
in the latest run. All three received 48 bursts per workload using `write(chunk)`
without completion callbacks. The timer stops at the first `onRender` covering
the final marker after a correct cursor reply. The display can update later.

| Burst | VT.js 1.17.0 | VT.js 1.18.0 | xterm.js 6.0.0 |
| --- | ---: | ---: | ---: |
| Plain log | 10.26 | 10.17 | 19.91 |
| Styled log | 11.69 | 11.76 | 19.74 |
| CJK text | 10.11 | 10.51 | 17.11 |
| Synchronized redraws | 10.16 | 9.56 | 11.80 |

VT.js 1.18.0 took **19–49% less time than xterm.js** on this measure in the
repeat and 11–33% less in the [first run](https://github.com/gkoreli/ghostty-vt-js/blob/d18d628c2115695513c03353681936148237ae3c/docs/benchmarks/1.18.0.md#webgl2).
VT.js 1.17.0 already led on all four medians. xterm.js spent less time inside
renderer calls, and the largest change in median GPU time between VT.js
versions was about 1.2%. [Compare the separate timings and p95s](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#webgl).

### Headless writes

Each public API processed about 8 MiB and reproduced the expected text and spacer
columns on a 200×50 screen. Ratios divide the median time for `@xterm/headless`
6.0.0 by the VT.js 1.18.0 median.

| Output | VT.js on Node | xterm on Node | Node ratio | Bun ratio |
| --- | ---: | ---: | ---: | ---: |
| Build log | 9.34 ms | 58.14 ms | 6.22× | 4.52× |
| Color per word | 45.08 ms | 74.29 ms | 1.65× | 1.51× |
| CJK and combining marks | 27.95 ms | 52.96 ms | 1.89× | 1.56× |
| Full-screen redraws | 29.33 ms | 54.35 ms | 1.85× | 1.41× |

### Reads, Canvas, memory and downloads

- **Agent reads.** On Node, reading an unchanged 120×32 screen as UTF-8 took **3.96 µs**
  vs 18.74 µs for xterm. Reading 2,000 lines took **536 µs** vs 1,432 µs for xterm.
  That history read took 4.3% longer than in VT.js 1.17.0. A [sparse screen with cell positions](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#headless-costs)
  took 51–69% less time than 1.17.0 across Node and Bun.
- **Canvas 2D.** With the same Ghostty engine and default writes, VT.js spent **48–65% less
  time drawing** than `ghostty-web@0.4.0-next.66.gf027daf` and 18–23% less than
  [VT.js 1.17.0](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#paired-canvas).
  On the [original schedule](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#cursor-replies),
  ghostty-web answered the three text bursts 0.20–0.50 ms sooner. After 512 synchronized
  redraws VT.js answered in **2.60 ms** vs 19.50 ms. With [optional per-chunk callbacks](https://github.com/gkoreli/ghostty-vt-js/blob/d18d628c2115695513c03353681936148237ae3c/docs/benchmarks/1.18.0.md#change-only-the-completion-signal),
  both writers queued input and VT.js had the earlier median reply on all four.
- **Memory.** Reuse cut cumulative new buffer capacity **66.7%** over 6,144 large
  chunks in the [queue test](https://github.com/gkoreli/ghostty-vt-js/blob/d18d628c2115695513c03353681936148237ae3c/docs/benchmarks/1.18.0.md#browser-queue-storage).
  VT.js still copies input bytes before returning.
- **Downloads.** With Brotli the root entry totals **312 kB** and `/canvas` totals
  **302 kB**, including the engine. xterm.js with CSS totals 91 kB with the WebGL addon
  and 75 kB with the DOM renderer. The same-engine ghostty-web totals 392 kB and
  stable 0.4.0 totals 149 kB. [Download breakdown](https://github.com/gkoreli/ghostty-vt-js/blob/d18d628c2115695513c03353681936148237ae3c/docs/benchmarks/1.18.0.md#complete-downloads)
  · [Tree shaking](https://github.com/gkoreli/ghostty-vt-js/blob/d18d628c2115695513c03353681936148237ae3c/docs/benchmarks/1.18.0.md#tree-shaking)

## Choose an entry point

| Goal | Import | Start here |
|---|---|---|
| Drive a program from an agent or test | `/headless` | [Read cells, encode keys, search, replay and snapshot](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#headless-terminal) |
| Put a terminal on a page | Package root or `/canvas` | [WebGL2 with Canvas fallback](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#browser-quickstart) or [Canvas alone](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#omit-webgl-when-canvas-2d-is-the-only-backend) |
| Host a process while viewers come and go | `/server` | [Manage size, reconnects and read-only viewers](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#react-and-pty-sessions) |
| Join from a page | `/client` or `/react` | [Any framework](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#without-react) or [React 18+](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#react-and-pty-sessions) |
| Move a simple xterm.js embed | `/xterm` | [Supported calls and migration limits](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#supported-xtermjs-subset) |

A headless terminal and a session host share [`TerminalReader`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#read-an-existing-session).
Read a supervised session without opening a viewer. Use `screen()` for structure, `formatBytes()`
for UTF-8 and [`memoryUsage()`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#limit-scrollback-memory) for native pages
and images. Your application starts the process and controls access.

## How it compares

The browser supports keyboard and mouse protocols, selection, IME, ligatures, incremental
search and synchronized redraws. A host can answer the program while everyone is disconnected.
A matching engine can resume a [snapshot](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#show-it-somewhere-else)
mid-character. Use `replayBytes()` to send VT bytes to a different engine.

[Compare features and trade-offs](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/comparison.md) · [Try a session handoff](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [See how projects use it](https://gkoreli.com/ghostty-vt-js)

## Know the limits

- No screen-reader mode, inline images or clipboard reads. Touch gestures have only been checked in desktop Chromium.
- A slow viewer can skip output beyond the retained history. [Choose a delivery policy](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/getting-started.md#viewers-that-are-too-slow) if every byte matters.
- [Search can miss text across storage pages](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/upstream/libghostty-vt-1.1.0/README.md#search).
- The optional xterm.js adapter covers common calls. It cannot run xterm.js addons.

[Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/architecture.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/development.md) · [Decisions](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/docs/adr/README.md) · [Changelog](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/packages/ghostty-vt-js/CHANGELOG.md) · [Security](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/SECURITY.md)

[MIT license](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/LICENSE) · [Third-party notices](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.18.0/THIRD_PARTY_NOTICES.md). Parts of the browser code derive from [Coder's ghostty-web](https://github.com/coder/ghostty-web) and the write queue from xterm.js. This is an independent community project, unaffiliated with Ghostty.
