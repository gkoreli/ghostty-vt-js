# ghostty-vt-js

[![npm](https://img.shields.io/npm/v/@gkoreli/ghostty-vt-js?label=npm&color=cb3837)](https://www.npmjs.com/package/@gkoreli/ghostty-vt-js)

**Ghostty's VT engine. A fast, fluid web terminal.**

An interactive TypeScript terminal built on Ghostty's **public C ABI**, compiled to WebAssembly. WebGL2 rendering, smooth scrollback, and the same engine on your backend—with React and PTY session integration included.

[Try it live](https://gkoreli.github.io/ghostty-vt-js/) · [Get started](docs/getting-started.md) · [Why it's fast](docs/performance.md) · [Compare](docs/comparison.md) · [Develop](docs/development.md)

[![10,000 styled lines, smooth scrolling, animated color, and live redraws—with measured browser cadence and render CPU time](docs/media/terminal-demo.gif)](docs/media/terminal-demo.mp4)

[Watch the video](docs/media/terminal-demo.mp4) · [Run it yourself](docs/development.md) · [What the live metrics mean](docs/performance.md#read-the-live-showcase-metrics)

## Why pick this terminal?

- **Fast output, less repeated work.** Ghostty parses terminal state in WASM. Packed typed arrays feed a GPU glyph cache and instanced drawing; unchanged frames skip GPU drawing. An ordered, time-sliced write queue gives other browser work a turn.
- **Scrolling that follows your hand.** Pixel-precise wheel input steers an ongoing animation instead of restarting it. New output preserves your position in history. Synchronized output keeps partial application redraws off screen.
- **Keys and the wheel the way Ghostty sends them.** Every key goes through Ghostty's own encoder and follows the program's modes: legacy, modifyOtherKeys and the full kitty keyboard protocol, with repeats and releases, so Neovim, Helix and fish get the keys they asked for. The wheel reports to tmux and vim, and scrolls less, by the rules of Ghostty's app.
- **Touch that works like a terminal app.** A finger scrolls and flings by the wheel's rules (the viewport, tmux and vim's mouse reports, less's cursor keys), a tap clicks, a long press selects a word and the finger extends it, and a pinch changes the font size, with Android's and iOS's own thresholds.
- **Shell integration from the engine.** With a shell that marks its prompts (OSC 133, as Ghostty's and kitty's shell scripts do), Ctrl+Shift+Up and Down jump between prompts as in Ghostty, each command that ends is an event with its exit code, and one call selects a command's output. The engine keeps the marks on every row, so they stay through scrollback and snapshots.
- **Ligatures in both renderers.** With Fira Code, JetBrains Mono, Cascadia Code or Iosevka, `->`, `=>`, `!=` and `===` draw as the font designs them, on the Canvas and the WebGL renderer alike, and break at a color change, a selection edge and the cursor, as Ghostty breaks its runs.
- **One engine from browser to backend.** Use the interactive terminal, or run headlessly and export text, HTML, and ANSI. The included PTY host and optional React component share a geometry and session protocol.
- **The latest stable Ghostty engine, as Ghostty ships it.** The engine is [libghostty-vt 1.0.2](https://github.com/ghostty-org/ghostty/releases/tag/vt-1.0.2), the newest stable release: Ghostty's own signed WebAssembly build, checked against its signature and checksum, called through its stable public C ABI with no patches. The bindings are generated from that release's ABI manifest and headers, so an upgrade is one command (`mise run wasm:update`) and a test proves the result.

![Why it stays responsive: time-sliced input, Ghostty WASM, cached GPU glyphs, continuous scrolling, and synchronized redraws](docs/media/rendering-pipeline.svg)

[See the implementation behind these choices](docs/performance.md). The video shows a paced workload with real capture-time metrics; it does not establish a cross-library speed ranking.

## The numbers

ghostty-vt-js parses terminal output 1.7× to 4.5× faster than xterm.js, on the same bytes, to the same screen:

| Time to parse 8 MiB of output, ms (lower is better) | ghostty-vt-js | xterm.js 6.0 | Faster by |
|---|---|---|---|
| Plain lines (a build log) | 27 | 123 | 4.5× |
| A color per word | 82 | 141 | 1.7× |
| CJK, emoji and combining marks | 47 | 116 | 2.5× |
| Full-screen TUI redraws | 59 | 113 | 1.9× |

- A full 200×50 frame reaches the GPU renderer in 0.13 ms (plain text) to 0.70 ms (a style per word).
- The engine is 233 KB with brotli (297 KB gzip). Chrome 156 compiles it in 15 ms as it streams in from a local server, and instantiates it in 0.6 ms.

Node 24 (V8, Chrome's JavaScript engine) on Linux, Intel Xeon Platinum 8488C; medians over isolated, alternating runs. [Method, ranges, raw results and the command to rerun it →](docs/performance.md#the-numbers)

## Start building

```bash
bun add @gkoreli/ghostty-vt-js
```

Prebuilt WASM and TypeScript declarations included. No Zig or Ghostty desktop installation needed. The browser API is framework-free; React is optional. Canvas 2D is available when WebGL2 cannot be acquired.

**[Browser quickstart →](docs/getting-started.md#browser-quickstart)** · [React + sessions](docs/getting-started.md#react-and-pty-sessions) · [Headless](docs/getting-started.md#headless-terminal)

## How it compares

| | ghostty-vt-js | coder/ghostty-web | xterm.js |
|---|---|---|---|
| Terminal engine | Ghostty's [libghostty-vt 1.0.2](https://github.com/ghostty-org/ghostty/releases/tag/vt-1.0.2) (2026-11-24), the latest stable release | Ghostty at [`5714ed07a`](https://github.com/ghostty-org/ghostty/commit/5714ed07a1012573261b7b7e3ed2add9c1504496) (2025-12-01), from before libghostty-vt 1.0 | Its own, in TypeScript |
| Where the engine comes from | Ghostty's signed WebAssembly release, unpatched, checked against its signature and checksum | Built from Ghostty's source with Zig and a custom API patch | — |
| A new engine release | `mise run wasm:update`: verify it, regenerate the bindings from it, run the tests | Rebuild from source and carry the patch forward | — |
| Rendering | WebGL2 with a glyph atlas and instanced drawing; Canvas 2D fallback | Canvas 2D | DOM; WebGL2 addon |
| The same engine on a server | Headless screens as text, HTML or ANSI, and a replay that restores the screen, its modes and its cursor | Browser only | `@xterm/headless` and the serialize addon |
| Sessions | PTY host that decides the size by tmux's rules, several clients and read-only watchers, reconnect with replay; React component | Demo server | Attach addon; the rest is yours |
| API | xterm.js-shaped (`Terminal`, `write`, `onData`) with explicit geometry | An xterm.js drop-in: change the import | The reference API, a large addon ecosystem, a screen-reader mode |

[Full comparison, sources, and migration tradeoffs →](docs/comparison.md)

Pick ghostty-vt-js for Ghostty's engine at its latest stable release, a GPU renderer, and one engine and session protocol from the browser to the server. Choose xterm.js only if its addons or screen-reader mode are essential to you. [ghostty-web](https://github.com/coder/ghostty-web) inspired this project; the browser code derived from it keeps its attribution, as does xterm.js's write queue.

## Know the scope

Browser: WebAssembly + Canvas; WebGL2 enables acceleration. Server: Node.js 22+ or Bun 1.4.2+. React: optional, 18+.

Some Ghostty capabilities still need browser integration, including clipboard reads (OSC 52 `?`). Kitty inline graphics is in no WebAssembly build of libghostty-vt, ours included. Reattaching restores the whole terminal from Ghostty's own snapshot when both sides run the same engine, and otherwise replays the screen with its styles, the terminal's modes and its cursor. See [compatibility](docs/getting-started.md#scope-and-compatibility) before migrating.

This monorepo also publishes the independent [`@gkoreli/ghostty-mcp`](packages/ghostty-mcp), a macOS CLI/MCP adapter for the Ghostty desktop app.

[Architecture](docs/architecture.md) · [Development](docs/development.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Unofficial community project. Not affiliated with or endorsed by Ghostty.
