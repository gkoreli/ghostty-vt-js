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

On December 27, 2026, we tested the latest stable npm packages on an Apple M5.
Ghostty VT.js 1.18.0 used its default `auto` renderer, which selected WebGL2.
xterm.js 6.0.0 and wterm 0.6.1 used DOM. ghostty-web 0.4.0 used Canvas 2D.

[Interactive charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html) · [Results and trade-offs](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals.md) · [Methods and raw samples](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals/README.md)

### From a key to a browser image

A browser key went to a program over a local WebSocket and a real PTY. We
measured until a Chrome 159 capture showed the response. Times are **medians
in milliseconds** for captured responses. Parentheses show **captured / issued**.
Each large command printed 16,384 lines or sent 512 synchronized updates.
[Coverage and 95th percentiles](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals.md#browser-sessions)

| Key to captured output, ms | VT.js | xterm.js | ghostty-web | wterm |
| --- | ---: | ---: | ---: | ---: |
| One-byte echo | 9.25 (256/256) | 20.52 (256/256) | 33.98 (256/256) | 8.85 (256/256) |
| Quiet status response | 9.18 (256/256) | 9.81 (256/256) | 34.27 (256/256) | 10.08 (256/256) |
| Same pane streaming | 30.95 (256/256) | 33.08 (248/256) | 34.76 (256/256) | 32.39 (256/256) |
| Six streaming neighbors | 42.47 (256/256) | 33.72 (256/256) | 35.28 (256/256) | 33.80 (256/256) |
| Plain log | 32.17 (102/128) | 43.60 (128/128) | 49.79 (128/128) | 55.45 (128/128) |
| Styled log | 45.39 (125/128) | 56.46 (128/128) | 62.76 (115/128) | 62.70 (128/128) |
| CJK text | 33.12 (126/128) | 43.62 (128/128) | 48.12 (120/128) | 62.76 (128/128) |
| Synchronized updates | 25.73 (110/128) | 30.84 (128/128) | 34.96 (128/128) | 29.78 (128/128) |

VT.js took the least time to capture half the responses for each large
command. Chrome captured only 102 of 128 final VT.js markers for plain logs
and 110 of 128 for synchronized updates. With six other panes streaming,
VT.js took 42.47 ms versus 33.72 ms for xterm.js.

**The program can continue before an image arrives.** VT.js had the lowest
median time to a confirmed cursor reply in all **12 large-command cases**
across Chrome, Firefox and WebKit. In Chrome, that took 17.54 ms after a
plain log, versus 29.43 ms for xterm.js, 36.72 ms for ghostty-web and
47.31 ms for wterm.

[Program replies by browser](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#session/bursts/program) · [WebGL2 and Canvas 2D](https://github.com/gkoreli/ghostty-vt-js/blob/2f6a5f8fbce398a00201593af44489ce8282a0e4/docs/benchmarks/terminals/results.md#renderer-options)

### Writing and reading from an agent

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
