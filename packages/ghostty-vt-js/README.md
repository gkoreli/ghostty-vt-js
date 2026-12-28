<h1 align="center">
  <a href="https://gkoreli.github.io/ghostty-vt-js/"><img src="https://gkoreli.github.io/ghostty-vt-js/favicon.svg" width="80" height="80" alt="Ghostty VT.js demo"></a>
  <br>
  Ghostty VT.js
</h1>

<p align="center">Read a terminal from code, draw it in a browser, or share a running session.</p>

<p align="center">
  <a href="https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md"><strong>Get started</strong></a> ·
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
the PTY. [Wait for a command](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#wait-for-a-program) with OSC 133 shell
integration when exit status matters. Treat program reports as untrusted input.

## The numbers

### A shell beside six streaming terminals

In Chrome 159 on an Apple M5, **VT.js with OffscreenCanvas captured the
answer in 18.41 ms** at the median, **45% sooner than xterm.js WebGL2**
and **47% sooner than wterm WebGL2**. Default VT.js and xterm.js WebGL2
were too close to call. The option costs more CPU than the default.

| Six streaming neighbors | VT.js default | VT.js offscreen | xterm.js WebGL2 | wterm WebGL2 | ghostty-web |
| --- | ---: | ---: | ---: | ---: | ---: |
| Key to image, ms | 33.83 / 41.34 | 18.41 / 25.69 | 33.35 / 40.38 | 34.92 / 42.65 | 35.49 / 43.09 |
| Images captured | 320/320 | 320/320 | 320/320 | 320/320 | 320/320 |
| Images by 33.33 ms | 137/320 | 320/320 | 146/320 | 106/320 | 98/320 |
| Key to confirmed reply, ms | 10.03 / 16.49 | 1.57 / 3.13 | 9.52 / 16.75 | 10.40 / 17.80 | 13.16 / 17.28 |
| Main-thread CPU | 8.61% | 12.88% | 12.87% | 10.71% | 19.09% |

Times are **median / 95th percentile**. A key went through a WebSocket and
a real PTY. We measured the first matching Chrome image and, separately,
the program’s confirmation of a cursor reply. The deadline starts at the
scheduled key time. CPU is the median share of one core on the renderer
main thread. Each neighbor received 60 updates per second.

We tested the VT.js 1.19.0 release candidate, xterm.js 6.0.0 with addon
0.19.0, wterm 0.6.2 and ghostty-web 0.4.0 on December 28, 2026.
Both VT.js columns use the same WebGL2 renderer. The second uses
`new Terminal({ offscreenCanvas: true })` on all seven panes.
For a shell and several logs, [try the option on the logs first](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#stream-several-visible-panes).
The default surface reached half the answers sooner on every large
single-pane command. Some final images were missed.

[Full results, CPU and downloads](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/benchmarks/1.19.0.md) · [Defaults and renderer options](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/benchmarks/1.19.0.md#when-did-a-browser-image-show-the-answer) · [Earlier three-browser study](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/)

### Writing and reading from an agent

The [December 27 npm study](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/benchmarks/terminals.md) used VT.js 1.18.0, xterm.js 6.0.0,
ghostty-web 0.4.0 and wterm 0.6.1. These are the original headless results.
The first four rows measure writing 7.80–7.92 MiB through completion. The last
four measure a screen change through obtaining the updated UTF-8 text.
Each number is a median across 24 Node.js 24.22.2 processes. The xterm.js timer includes asynchronous
completion. We checked the output of every timed task.

| Node.js task | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 8.24 ms | 54.99 ms | 85.31 ms | 105.77 ms |
| Styled log | 18.04 ms | 51.91 ms | 90.80 ms | 85.23 ms |
| CJK text | 22.43 ms | 63.23 ms | 90.56 ms | 107.45 ms |
| Full-screen redraws | 7.39 ms | 47.77 ms | 80.79 ms | 94.42 ms |
| One changed cell | 9.03 µs | 1,333.00 µs | 33.33 µs | 59.94 µs |
| Full redraw | 10.89 µs | 1,345.57 µs | 51.44 µs | 80.43 µs |
| Styled redraw | 13.16 µs | 1,355.11 µs | 69.48 µs | 122.33 µs |
| Append and read history | 36.34 µs | 1,461.92 µs | 568.04 µs | 742.76 µs |

VT.js had the lowest time in [all 192 sustained-write comparisons and all 192 agent-read comparisons](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals/results.md#consistency-across-processes)
across Node.js and Bun. On Bun, xterm.js and ghostty-web used less additional
resident memory per populated pane. VT.js had the largest browser download.

[Compare Bun](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals/results.md#bun-150) · [Memory and CPU](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals.md#memory-and-cpu) · [Complete downloads](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals.md#downloads) · [Output checks](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals.md#output-checks)

## Choose an entry point

| Goal | Import | Start here |
|---|---|---|
| Drive a program from an agent or test | `/headless` | [Read cells, encode keys, search, replay and snapshot](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#headless-terminal) |
| Put a terminal on a page | Package root or `/canvas` | [WebGL2 with Canvas fallback](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#browser-quickstart) or [Canvas alone](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#omit-webgl-when-canvas-2d-is-the-only-backend) |
| Host a process while viewers come and go | `/server` | [Manage size, reconnects and read-only viewers](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#react-and-pty-sessions) |
| Join from a page | `/client` or `/react` | [Any framework](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#without-react) or [React 18+](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#react-and-pty-sessions) |
| Move a simple xterm.js embed | `/xterm` | [Supported calls and migration limits](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#supported-xtermjs-subset) |

A headless terminal and a session host share [`TerminalReader`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#read-an-existing-session).
Read a supervised session without opening a viewer. Use `screen()` for structure, `formatBytes()`
for UTF-8 and [`memoryUsage()`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#limit-scrollback-memory) for native pages
and images. Your application starts the process and controls access.

## How it compares

The browser supports keyboard and mouse protocols, selection, IME, ligatures, incremental
search and synchronized redraws. A host can answer the program while everyone is disconnected.
A matching engine can resume a [snapshot](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#show-it-somewhere-else)
mid-character. Use `replayBytes()` to send VT bytes to a different engine.

[Compare features and trade-offs](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/comparison.md) · [Try a session handoff](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [See how projects use it](https://gkoreli.com/ghostty-vt-js)

## Know the limits

- No screen-reader mode, inline images or clipboard reads. Touch gestures have only been checked in desktop Chromium.
- A slow viewer can skip output beyond the retained history. [Choose a delivery policy](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#viewers-that-are-too-slow) if every byte matters.
- [Search can miss text across storage pages](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/upstream/libghostty-vt-1.1.0/README.md#search).
- The optional xterm.js adapter covers common calls. It cannot run xterm.js addons.

[Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/architecture.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/development.md) · [Decisions](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/adr/README.md) · [Changelog](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/packages/ghostty-vt-js/CHANGELOG.md) · [Security](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/SECURITY.md)

[MIT license](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/LICENSE) · [Third-party notices](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/THIRD_PARTY_NOTICES.md). Parts of the browser code derive from [Coder's ghostty-web](https://github.com/coder/ghostty-web) and the write queue from xterm.js. This is an independent community project, unaffiliated with Ghostty.
