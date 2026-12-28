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

On an Apple M5, Chrome 159 captured the answer from VT.js with
OffscreenCanvas in **18.41 ms** at the median, **45% sooner than xterm.js WebGL2**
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

We tested the code shipped in VT.js 1.19.0 against xterm.js 6.0.0 with
addon 0.19.0, wterm 0.6.2 and ghostty-web 0.4.0 on December 28, 2026.
The browser bundles match the published package. All used `write(bytes)`
without a completion callback.
Both VT.js columns use the same WebGL2 renderer. The second uses
`new Terminal({ offscreenCanvas: true })` on all seven panes.
For a shell and several logs, [try the option on the logs first](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.19.0/docs/getting-started.md#stream-several-visible-panes).
On all four large single-pane commands, the default surface reached 50%
capture coverage sooner. Chrome missed some final images.

[Compare the renderers](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#session/typing/capture/offscreen/median) · [Full results, CPU and downloads](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/1.19.0.md) · [Defaults and renderer options](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/1.19.0.md#when-did-a-browser-image-show-the-answer) · [Earlier three-browser study](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/)

### Writing and reading from an agent

These are medians across 24 fresh Node.js 24.22.2 processes per package.
We timed 7.80–7.92 MiB of writes through completion, then used a separate
test to time a change through reading the updated UTF-8 text. The xterm.js
times include its asynchronous completion. Every timed output was checked.

| Node.js task | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| Plain log | 8.95 ms | 58.00 ms | 92.41 ms | 28.01 ms |
| Styled log | 19.70 ms | 56.95 ms | 100.28 ms | 27.56 ms |
| CJK text | 24.39 ms | 69.22 ms | 97.74 ms | 40.12 ms |
| Full-screen redraws | 8.04 ms | 51.31 ms | 88.06 ms | 11.37 ms |
| One changed cell | 11.63 µs | 1185.00 µs | 34.16 µs | 58.89 µs |
| Full redraw | 11.36 µs | 1195.70 µs | 52.19 µs | 60.57 µs |
| Styled redraw | 13.52 µs | 1206.22 µs | 70.17 µs | 121.95 µs |
| Append and read history | 37.44 µs | 1272.45 µs | 580.67 µs | 777.35 µs |

Across Node.js and Bun, VT.js finished first in **191 of 192** sustained-write comparisons and **192 of 192** agent reads.
On Bun, xterm.js and ghostty-web used less memory per populated pane.
VT.js had the largest complete browser download.

[Explore agent reads](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#agents/node/median) · [Node.js and Bun results](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/1.19.0.md#headless-writes) · [Paired comparisons](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/1.19.0.md#consistency-across-processes) · [Memory and correctness](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/1.19.0.md#memory-and-output-checks) · [Reproduce](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/1.19.0.md#verify-the-results)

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
