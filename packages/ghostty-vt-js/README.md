<h1 align="center">
  <a href="https://gkoreli.github.io/ghostty-vt-js/"><img src="https://gkoreli.github.io/ghostty-vt-js/favicon.svg" width="80" height="80" alt="Ghostty VT.js demo"></a>
  <br>
  Ghostty VT.js
</h1>

<p align="center">Read a terminal from code, draw it in a browser, or share a running session.</p>

<p align="center">
  <a href="https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md"><strong>Get started</strong></a> ·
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
the PTY. [Wait for a command](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#wait-for-a-program) with OSC 133 shell
integration when exit status matters. Treat program reports as untrusted input.

## The numbers

**1.17.0 completed all four headless write workloads faster than `@xterm/headless` 6.0.0.**
Each run fed about 8 MiB through the public API, including scheduling, on an Apple M5.
These are median times to finish parsing. Each run checked all 10,000 visible columns.

| Output | VT.js on Node | xterm on Node | Node speedup | Bun speedup |
|---|---:|---:|---:|---:|
| Build log | 9.51 ms | 57.68 ms | **6.07×** | **4.48×** |
| Color per word | 45.30 ms | 73.67 ms | 1.63× | 1.51× |
| CJK and combining marks | 28.06 ms | 52.06 ms | 1.86× | 1.55× |
| Full-screen redraws | 29.93 ms | 55.36 ms | 1.85× | 1.37× |

- **Agent reads.** Producing the same UTF-8 bytes from an unchanged 120×32 screen took
  **4.01 µs** versus 18.77 µs for xterm. Reading 2,000 lines took **513 µs** versus 1,444 µs.
- **Command output.** Capturing the last 4,096 UTF-16 units of a 10,000-line, 512-column log
  took **0.049 ms** versus 4.39 ms in 1.16.0 with OSC 133 C/D alone. With full prompt marks,
  Ghostty also checks the command extent and capture took **26.09 ms** versus 30.15 ms.
  [What the timer includes](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/benchmarks/1.17.0.md#command-output)
- **Memory.** Compared with 1.16.0, one 8 MiB string write grew WebAssembly capacity by
  **128 KiB** instead of 16 MiB. Inspecting 2,000 history rows left **16,000** decoded cells
  cached, down from 400,000. Both versions retained the same 2,161 history rows.
- **Downloads.** The headless JavaScript bundle shrank **26%** to 108,278 bytes. With the engine
  included, the Canvas browser build transfers **301 kB** with Brotli, compared with **392 kB**
  for the same-engine ghostty-web prerelease, **149 kB** for ghostty-web 0.4.0 and **75 kB**
  for xterm.js with CSS.

Browser results vary by workload. A faster reply can still land in the same animation frame.
[Explore the charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html) or
[check the browser timings, p95, raw samples and reproduction steps](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/benchmarks/1.17.0.md).
The runs used Node 24.22.2, Bun 1.5.0 and Chrome 159 on macOS.

## Choose an entry point

| Goal | Import | Start here |
|---|---|---|
| Drive a program from an agent or test | `/headless` | [Read cells, encode keys, search, replay and snapshot](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#headless-terminal) |
| Put a terminal on a page | Package root or `/canvas` | [WebGL2 with Canvas fallback](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#browser-quickstart) or [Canvas alone](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#omit-webgl-when-canvas-2d-is-the-only-backend) |
| Host a process while viewers come and go | `/server` | [Manage size, reconnects and read-only viewers](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#react-and-pty-sessions) |
| Join from a page | `/client` or `/react` | [Any framework](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#without-react) or [React 18+](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#react-and-pty-sessions) |
| Move a simple xterm.js embed | `/xterm` | [Supported calls and migration limits](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#supported-xtermjs-subset) |

A headless terminal and a session host share [`TerminalReader`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#read-an-existing-session).
Read a supervised session without opening a viewer. Use `screen()` for structure, `formatBytes()`
for UTF-8 and [`memoryUsage()`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#limit-scrollback-memory) for native pages
and images. Your application starts the process and controls access.

## How it compares

The browser supports keyboard and mouse protocols, selection, IME, ligatures, incremental
search and synchronized redraws. A host can answer the program while everyone is disconnected.
A matching engine can resume a [snapshot](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#show-it-somewhere-else)
mid-character. Use `replayBytes()` to send VT bytes to a different engine.

[Compare features and trade-offs](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/comparison.md) · [Try a session handoff](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [See how projects use it](https://gkoreli.com/ghostty-vt-js)

## Know the limits

- No screen-reader mode, inline images or clipboard reads. Touch gestures have only been checked in desktop Chromium.
- A slow viewer can skip output beyond the retained history. [Choose a delivery policy](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/getting-started.md#viewers-that-are-too-slow) if every byte matters.
- [Search can miss text across storage pages](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/upstream/libghostty-vt-1.1.0/README.md#search).
- The optional xterm.js adapter covers common calls. It cannot run xterm.js addons.

[Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/architecture.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/development.md) · [Decisions](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/docs/adr/README.md) · [Changelog](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/packages/ghostty-vt-js/CHANGELOG.md) · [Security](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/SECURITY.md)

[MIT license](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/LICENSE) · [Third-party notices](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.17.0/THIRD_PARTY_NOTICES.md). Parts of the browser code derive from [Coder's ghostty-web](https://github.com/coder/ghostty-web) and the write queue from xterm.js. This is an independent community project, unaffiliated with Ghostty.
