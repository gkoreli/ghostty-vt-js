# ghostty-vt-js

[![npm](https://img.shields.io/npm/v/@gkoreli/ghostty-vt-js?label=npm&color=cb3837)](https://www.npmjs.com/package/@gkoreli/ghostty-vt-js)

**A programmable terminal runtime for humans and agents, powered by Ghostty.**

A test runner prints `FAIL`, retries, then overwrites it with `PASS`. A person sees `PASS` in the browser. An agent reading the current screen gets `PASS` too.

Use the [GPU-accelerated browser terminal](docs/getting-started.md#browser-quickstart) for interactive work or run the [same engine headlessly](docs/getting-started.md#headless-terminal) to inspect the screen and save snapshots.

Both use Ghostty's signed [libghostty-vt WebAssembly build](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0), unpatched.

[Try it live](https://gkoreli.github.io/ghostty-vt-js/) · [Get started](docs/getting-started.md) · [Why it's fast](docs/performance.md) · [Compare](docs/comparison.md) · [Develop](docs/development.md)

[![10,000 styled lines, smooth scrolling, animated color, and live redraws—with measured browser cadence and render CPU time](docs/media/terminal-demo.gif)](docs/media/terminal-demo.mp4)

## Why it's different

- **Ghostty does the hard part.** Parsing, key encoding, Unicode widths, selection, search, paste safety, shell prompts and snapshots are Ghostty's own code, called through its stable C ABI. None of it is reimplemented in JavaScript, so the terminal behaves as Ghostty does.
- **It is fast.** It parses output 1.7× to 4.5× faster than xterm.js, and a WebGL2 renderer draws from a glyph atlas with instanced draws. [The numbers ↓](#the-numbers)
- **It stays current.** One command (`mise run wasm:update`) verifies Ghostty's next release against its signature, regenerates the bindings from its ABI manifest, and a test proves the result.
- **One engine from browser to server.** The same engine runs headless for text, HTML and ANSI output, behind a PTY session host, and in a React component.

## What you get

- **Keys:** every key goes through Ghostty's encoder, with the full kitty keyboard protocol, so Neovim, Helix and fish get the keys they ask for. IME composition is drawn at the cursor. Option can act as Meta on macOS.
- **Scrolling:** pixel-precise wheel and trackpad scrolling. The wheel goes to tmux, vim and less by Ghostty's rules, and new output keeps your place in history.
- **Touch:** scroll and fling, tap to click, long press to select, pinch to zoom.
- **Text:** grapheme-cluster widths, so emoji stay whole. Programming ligatures render in both renderers.
- **Shell integration:** jump between prompts, get an event with the exit code when each command ends, select a command's output (OSC 133).
- **Sessions:** a PTY host sizes the grid by tmux's rules and serves several clients and read-only watchers. A reconnect restores the whole terminal from Ghostty's own snapshot.
- **Safe defaults:** pastes that could run commands are refused; a program may write the clipboard or read the title back only when the page allows it; the terminal takes the keyboard focus only when asked. It runs under a strict `style-src 'self'`.
- **Rendering:** WebGL2, with Canvas 2D when WebGL2 is unavailable. When the browser reclaims a WebGL context, that terminal continues on Canvas, so dozens can share a page.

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
| Reattach: [#6232](https://github.com/xtermjs/xterm.js/issues/6232), [#6233](https://github.com/xtermjs/xterm.js/issues/6233) | Ghostty's snapshot restores the whole terminal |
| Many terminals per page: [#4379](https://github.com/xtermjs/xterm.js/issues/4379), [#6258](https://github.com/xtermjs/xterm.js/issues/6258) | A terminal whose WebGL context is reclaimed continues on Canvas |
| Content Security Policy: [#4445](https://github.com/xtermjs/xterm.js/issues/4445) | No inline styles |
| VT correctness: [#6302](https://github.com/xtermjs/xterm.js/issues/6302), [#6304](https://github.com/xtermjs/xterm.js/issues/6304), [#6305](https://github.com/xtermjs/xterm.js/issues/6305), [#6317](https://github.com/xtermjs/xterm.js/issues/6317) | Correct out of the box: Ghostty's engine |

Each is verified by a unit test or a Chromium probe; the [ADRs](docs/adr/README.md) record the checks and what they measured.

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

![Why it stays responsive: time-sliced input, Ghostty WASM, cached GPU glyphs, continuous scrolling, and synchronized redraws](docs/media/rendering-pipeline.svg)

## Start building

```bash
bun add @gkoreli/ghostty-vt-js
```

Prebuilt WASM and TypeScript declarations included. No Zig or Ghostty desktop installation needed. The browser API is framework-free and xterm.js-shaped (`Terminal`, `write`, `onData`); React is optional.

**[Browser quickstart →](docs/getting-started.md#browser-quickstart)** · [React + sessions](docs/getting-started.md#react-and-pty-sessions) · [Headless](docs/getting-started.md#headless-terminal)

## How it compares

| | ghostty-vt-js | coder/ghostty-web | xterm.js |
|---|---|---|---|
| Terminal engine | Ghostty's [libghostty-vt 1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0) (2026-12-10) | Ghostty at [`5714ed07a`](https://github.com/ghostty-org/ghostty/commit/5714ed07a1012573261b7b7e3ed2add9c1504496) (2025-12-01), from before libghostty-vt 1.0 | Its own, in TypeScript |
| Where the engine comes from | Ghostty's signed WebAssembly release, unpatched, checked against its signature and checksum | Built from Ghostty's source with Zig and a custom API patch | — |
| A new engine release | `mise run wasm:update`: verify it, regenerate the bindings from it, run the tests | Rebuild from source and carry the patch forward | — |
| Rendering | WebGL2 with a glyph atlas and instanced drawing; Canvas 2D fallback; ligatures in both | Canvas 2D | DOM; WebGL2 addon |
| The same engine on a server | Headless screens as text, HTML or ANSI; Ghostty's snapshot to restore a terminal elsewhere | Browser only | `@xterm/headless` and the serialize addon |
| Sessions | PTY host that sizes the grid by tmux's rules, several clients and read-only watchers, reconnect by snapshot; React component | Demo server | Attach addon; the rest is yours |
| API | xterm.js-shaped (`Terminal`, `write`, `onData`) with explicit geometry | An xterm.js drop-in: change the import | The reference API, a large addon ecosystem, a screen-reader mode |

[Full comparison, sources, and migration tradeoffs →](docs/comparison.md)

Choose xterm.js only if its addons or its screen-reader mode are essential to you. [ghostty-web](https://github.com/coder/ghostty-web) inspired this project; the browser code derived from it keeps its attribution, as does xterm.js's write queue.

## Know the scope

Browser: WebAssembly + Canvas; WebGL2 enables acceleration. Server: Node.js 22+ or Bun 1.4.2+. React: optional, 18+.

Not yet: a screen-reader mode, clipboard reads (OSC 52 `?`), and kitty inline graphics, which no WebAssembly build of libghostty-vt includes. A reconnect between different engine versions falls back to a replay of the screen with its styles, modes and cursor. See [compatibility](docs/getting-started.md#scope-and-compatibility) before migrating.

This monorepo also holds [`@gkoreli/ghostty-mcp`](packages/ghostty-mcp), a macOS CLI/MCP adapter for the Ghostty desktop app.

[Architecture](docs/architecture.md) · [Development](docs/development.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Unofficial community project. Not affiliated with or endorsed by Ghostty.
