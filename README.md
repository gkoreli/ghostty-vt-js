# ghostty-vt-js

[![npm](https://img.shields.io/npm/v/@gkoreli/ghostty-vt-js?label=npm&color=cb3837)](https://www.npmjs.com/package/@gkoreli/ghostty-vt-js)

**A programmable terminal runtime for humans and agents, powered by Ghostty.**

Embed a fast, fluid web terminal with **WebGL2 rendering, pixel-precise scrolling, 24-bit color and Unicode**. Ghostty handles parsing, character widths and input through its signed [libghostty-vt WebAssembly module](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0). The renderer falls back to Canvas 2D when needed.

[Run it on your display](https://gkoreli.github.io/ghostty-vt-js/) · [Try the playground](https://gkoreli.github.io/ghostty-vt-js/playground.html) · [Browser quickstart](docs/getting-started.md#browser-quickstart) · [Benchmarks](docs/performance.md#the-numbers) · [Reconnect a session](https://gkoreli.github.io/ghostty-vt-js/#sessions)

[![10,000 styled lines, smooth bidirectional scrolling, animated true color, Unicode and synchronized redraws with measured browser FPS and render CPU p95](docs/media/renderer-demo.gif)](https://gkoreli.github.io/ghostty-vt-js/showcase.html)

**10,000 lines → smooth scrolling → color and Unicode → live redraws.** In this [September 2026 WebGL2 recording](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/renderer-demo.mp4), browser frame cadence averaged 113, 82, 118 and 120 fps across the four scenes. These rates count browser callbacks on the original Mac. The GIF plays at 20 fps. [See capture details](docs/media/README.md) or [measure the current build](https://gkoreli.github.io/ghostty-vt-js/). After playback, click the terminal and type `help` to try the built-in commands.

```sh
bun add @gkoreli/ghostty-vt-js
```

## The numbers

On four matched 8 MiB workloads, ghostty-vt-js delivered **2.0–6.9× the parser throughput of `@xterm/headless` 6.0.0 on Node** and **1.6–5.4× on Bun**. These measurements stop at parse completion and exclude browser rendering.

| Node 24.24.0, median parse time | ghostty-vt-js | `@xterm/headless` 6.0.0 |
|---|---:|---:|
| Plain build log | 25.1 ms | 174.4 ms |
| A color per word | 87.4 ms | 177.2 ms |
| CJK and combining marks | 66.8 ms | 174.8 ms |
| Full-screen redraws | 61.7 ms | 130.7 ms |

**How fast can a new client join?** Reconstructing a 200×50 terminal from a snapshot took **0.60 ms median** in Bun, including host serialization and in-memory JSON transfer. We used a loaded engine with no scrollback and excluded network and drawing. Replay took 0.40 ms, but only the snapshot correctly finished a cursor move split across attachment.

Measured on Linux x64, AMD EPYC 9V74. The parser comparison checks visible text and wide-cell positions. It measures the write APIs through parse completion. [Method, p95, raw data and reproduction commands](docs/performance.md#the-numbers)

**Compared with 1.8.1**, parser performance was mixed. Across [six paired runs per runtime](docs/benchmarks/compare-181.md), median time changes ranged from 3.4% faster to 3.0% slower. Every workload varied in both directions.

![Why it stays responsive: time-sliced input, Ghostty WASM, cached GPU glyphs, continuous scrolling, and synchronized redraws](docs/media/rendering-pipeline.svg)

## Why it's different

For a command like `bun test`, an agent can usually read the exit code and output directly. A debugger, editor or interactive CLI can redraw the same rows, switch screens and wait for a terminal reply. Ghostty keeps track of what is visible and where the next write will land.

| Build | Start with | What you get |
|---|---|---|
| A terminal in an IDE | [`/browser-terminal`](docs/getting-started.md#browser-quickstart) | WebGL2 with Canvas fallback, Ghostty key encoding, search, selection and shell events |
| An agent that reads an interactive CLI | [`/headless`](docs/getting-started.md#headless-terminal) | Feed output into a headless terminal. Read the screen as data, text or HTML, hear when commands end, and send keys by name |
| A live session people can join | [`/server` and `/react`](docs/getting-started.md#react-and-pty-sessions) | One process, multiple interactive clients and read-only watchers, with a shared grid and reconnect support |

**What survives a reconnect?** With matching engine versions, a Ghostty snapshot lets the client pick up in the middle of an escape sequence. When a snapshot is unavailable, the host sends a VT replay of the screen and its history. Your app owns the pseudoterminal (PTY), the process, access control and session lifetime.

[See the session protocol](packages/ghostty-vt-js/src/protocol/index.ts) · [Read the host implementation](packages/ghostty-vt-js/src/server/index.ts) · [Run the reconnect experiment](docs/performance.md#session-ingest-and-reattach)

## When every viewer disconnects

An agent starts a debugger. You open it in a browser, inspect the stack, hit **continue** and close the tab. When the next breakpoint hits, a new terminal can join the same process. Your app keeps the PTY and process alive. Ghostty maintains the screen and answers the program even with zero viewers.

[Try the handoff](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [Watch the session recording](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/terminal-demo.mp4) · [Run with a real PTY](docs/getting-started.md#run-a-terminal-without-a-browser)

The [demo reporter](scripts/capture-handoff.ts) runs real Bun tests and asks for the cursor position between test files. The browser replays the PTY output, computes the answer live and restores the final screen into a new viewer.

## Read a screen from code

Try this in Bun or Node.js. The program saves its cursor on the first line, prints a second line, then jumps back to finish the first.

```js
import { createHeadlessTerminal } from "@gkoreli/ghostty-vt-js/headless";

const terminal = await createHeadlessTerminal({ columns: 24, rows: 2 });
const text = () => terminal.screen().lines.map((line) => line.text);

terminal.write("Build: \x1b7--\r\nTests: OK");
console.log(text()); // [ "Build: --", "Tests: OK" ]

terminal.write("\x1b8\x1b[32mOK");
console.log(text()); // [ "Build: OK", "Tests: OK" ]
console.log(terminal.screen().lines[0].spans[1]); // { x: 7, width: 2, cellWidth: 1, text: "OK", style: { foreground: 2 } }

terminal.dispose();
```

The first printout hides one important detail. `\x1b7` saved the cursor just before `--`. When `\x1b8` restores that position, `OK` replaces those two characters. A Ghostty snapshot taken between the writes preserves the saved cursor too.

**Try it with a real process.** [Run the no-browser example](docs/getting-started.md#run-a-terminal-without-a-browser) to see Bash ask the terminal for its cursor position and verify the reply through a PTY.

The package includes WebAssembly and TypeScript declarations. React is optional. No Zig or Ghostty desktop installation is required.

This README describes `main`. See the [changelog](packages/ghostty-vt-js/CHANGELOG.md) for the changes since the latest npm release.

## What you get

- **Keyboard and mouse.** Ghostty encodes keys using the terminal's active modes, including the kitty keyboard protocol. Shift selects text locally unless a mouse-aware program explicitly requests shifted events.
- **Text and editing.** Grapheme widths, programming ligatures, IME composition at the cursor and Option as Meta on macOS. Buffer reads preserve empty columns and combining marks.
- **Navigation.** Pixel-precise wheel and trackpad scrolling, touch gestures, search and selection. With OSC 133 shell integration, jump between prompts and receive command completion events with exit codes.
- **Sessions.** The host keeps output and resizes in order. Updated clients let the host answer terminal queries once. Set `limitLegacyInteractiveClients: true` during a rolling upgrade to prevent two older clients from both answering. [Compatibility with older clients](docs/getting-started.md#react-and-pty-sessions)
- **Rendering.** WebGL2 uses a glyph atlas and instanced drawing. In `auto` mode the terminal can fall back to Canvas 2D if the browser reclaims its context.
- **Application control.** Clipboard writes, potentially unsafe pastes and title reads require consent. The terminal supports a strict `style-src 'self'` policy.
- **Upstream releases.** `mise run wasm:update` verifies the signed module and checksum and regenerates TypeScript bindings from Ghostty's ABI. [How the engine is kept current](docs/adr/029-track-libghostty-vt-stable-releases.md)

## Long-standing xterm.js issues, solved here

| xterm.js issue | Here |
|---|---|
| Unicode and emoji widths: [#2668](https://github.com/xtermjs/xterm.js/issues/2668), [#2693](https://github.com/xtermjs/xterm.js/issues/2693) (2020) | Ghostty's grapheme-cluster widths: ZWJ sequences, flags and skin tones take two cells and stay whole |
| Ligatures with WebGL: [#3303](https://github.com/xtermjs/xterm.js/issues/3303) (2021) | Ligatures in both renderers, broken at a color change, a selection edge and the cursor |
| Touch: [#5377](https://github.com/xtermjs/xterm.js/issues/5377) | Pan, fling, tap, long press to select, pinch to zoom |
| IME: [#4486](https://github.com/xtermjs/xterm.js/issues/4486), [#5839](https://github.com/xtermjs/xterm.js/issues/5839), [#6336](https://github.com/xtermjs/xterm.js/issues/6336) | Composition drawn at the cursor; the preedit stays visible at the right edge |
| Keys: [#5823](https://github.com/xtermjs/xterm.js/issues/5823), [#4904](https://github.com/xtermjs/xterm.js/issues/4904) | Ghostty's encoder with the full kitty protocol; `macOptionIsMeta` |
| Wheel: [#6181](https://github.com/xtermjs/xterm.js/issues/6181), [#6105](https://github.com/xtermjs/xterm.js/issues/6105), [#5194](https://github.com/xtermjs/xterm.js/issues/5194) | Fractional wheel deltas accumulate; alternate-scroll mode |
| Shell integration: [#5807](https://github.com/xtermjs/xterm.js/issues/5807) | Prompt jumps, command events with exit codes, output selection |
| Reattach: [#6232](https://github.com/xtermjs/xterm.js/issues/6232), [#6233](https://github.com/xtermjs/xterm.js/issues/6233) | A compatible snapshot preserves state such as saved cursors and pending wraps |
| Many terminals per page: [#4379](https://github.com/xtermjs/xterm.js/issues/4379), [#6258](https://github.com/xtermjs/xterm.js/issues/6258) | A terminal whose WebGL context is reclaimed continues on Canvas |
| Content Security Policy: [#4445](https://github.com/xtermjs/xterm.js/issues/4445) | No inline styles |
| VT correctness: [#6302](https://github.com/xtermjs/xterm.js/issues/6302), [#6304](https://github.com/xtermjs/xterm.js/issues/6304), [#6305](https://github.com/xtermjs/xterm.js/issues/6305), [#6317](https://github.com/xtermjs/xterm.js/issues/6317) | Handled by Ghostty’s VT engine |

Each is verified by a unit test or a Chromium probe; the [ADRs](docs/adr/README.md) record the checks and what they measured.

## How it compares

| | ghostty-vt-js | coder/ghostty-web | xterm.js |
|---|---|---|---|
| Terminal engine | Ghostty's [libghostty-vt 1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0) (2026-12-10) | Ghostty at [`5714ed07a`](https://github.com/ghostty-org/ghostty/commit/5714ed07a1012573261b7b7e3ed2add9c1504496) (2025-12-01), from before libghostty-vt 1.0 | Its own, in TypeScript |
| Where the engine comes from | Ghostty's signed WebAssembly release, unpatched, checked against its signature and checksum | Built from Ghostty's source with Zig and a custom API patch | — |
| A new engine release | `mise run wasm:update`: verify it, regenerate the bindings from it, run the tests | Rebuild from source and carry the patch forward | — |
| Rendering | WebGL2 with a glyph atlas and instanced drawing; Canvas 2D fallback; ligatures in both | Canvas 2D | DOM; WebGL2 addon |
| The same engine on a server | Headless screens as data, text, HTML or ANSI; Ghostty's snapshot to restore a terminal elsewhere | Browser only | `@xterm/headless` and the serialize addon |
| Sessions | PTY host that sizes the grid by tmux's rules, several clients and read-only watchers, reconnect by snapshot; React component | Demo server | Attach addon; the rest is yours |
| API | xterm.js-shaped (`Terminal`, `write`, `onData`) with explicit geometry | An xterm.js drop-in: change the import | The reference API, a large addon ecosystem, a screen-reader mode |

[Full comparison, sources, and migration tradeoffs →](docs/comparison.md)

Check addon compatibility and screen-reader requirements before migrating. [ghostty-web](https://github.com/coder/ghostty-web) inspired this project; the browser code derived from it keeps its attribution, as does xterm.js's write queue.

## Know the scope

The browser requires WebAssembly and Canvas. WebGL2 enables acceleration. The server supports Node.js 22+ or Bun 1.4.2+. The optional React adapter supports React 18+.

The browser terminal currently lacks a screen-reader mode, clipboard reads and kitty inline graphics. A reconnect between different engine versions falls back to a replay of the screen with its styles, modes and cursor. See [compatibility](docs/getting-started.md#scope-and-compatibility) before migrating.

This monorepo also holds [`@gkoreli/ghostty-mcp`](packages/ghostty-mcp), a macOS CLI/MCP adapter for the Ghostty desktop app.

[Architecture](docs/architecture.md) · [Development](docs/development.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Unofficial community project. Not affiliated with or endorsed by Ghostty.
