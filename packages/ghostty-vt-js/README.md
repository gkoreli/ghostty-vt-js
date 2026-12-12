# @gkoreli/ghostty-vt-js

**A programmable terminal runtime for humans and agents, powered by Ghostty.**

A test runner prints `FAIL`, retries, then overwrites it with `PASS`. A person sees `PASS` in the browser. An agent reading the current screen gets `PASS` too.

Use the [GPU-accelerated browser terminal](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#browser-quickstart) for interactive work or run the [same engine headlessly](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#headless-terminal) to inspect the screen and save snapshots.

Both use Ghostty's signed [libghostty-vt WebAssembly build](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0), unpatched.

**[Try the live playground →](https://gkoreli.github.io/ghostty-vt-js/)** No install or sign-in required.

[![10,000 styled lines, smooth scrolling, color, and live redraws](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/terminal-demo.gif)](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/media/terminal-demo.mp4)

## Why it's different

- **Ghostty does the hard part.** Parsing, key encoding, Unicode widths, selection, search, paste safety, shell prompts and snapshots are Ghostty's own code, called through its stable C ABI.
- **Fast.** Parses output 1.7× to 4.5× faster than xterm.js: 8 MiB of plain lines in 27 ms against 123 ms, of full-screen TUI redraws in 59 ms against 113 ms ([the numbers](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#the-numbers)). WebGL2 with a glyph atlas and instanced draws.
- **Current.** Each version ships Ghostty's release as signed, with its SHA-256 in `wasm/release.json`, and bindings generated from its ABI manifest.
- **One engine from browser to server.** Headless text, HTML and ANSI output, a PTY session host, and a React component.

## What you get

- **Keys:** Ghostty's encoder with the full kitty keyboard protocol; IME composition at the cursor; Option as Meta on macOS.
- **Scrolling:** pixel-precise wheel and trackpad scrolling, sent to tmux, vim and less by Ghostty's rules.
- **Touch:** scroll and fling, tap to click, long press to select, pinch to zoom.
- **Text:** grapheme-cluster widths, so emoji stay whole; programming ligatures in both renderers.
- **Shell integration:** prompt jumps, command-end events with exit codes, a command's output as a selection (OSC 133).
- **Sessions:** a PTY host that sizes the grid by tmux's rules, several clients and watchers, reconnect by Ghostty's snapshot.
- **Safe defaults:** unsafe pastes refused; clipboard writes and title reads only when the page allows them; works under `style-src 'self'`.

It solves long-standing xterm.js issues with widths, ligatures, touch, IME, keys, the wheel, shell integration and reattach: [the list](https://github.com/gkoreli/ghostty-vt-js#long-standing-xtermjs-issues-solved-here).

## Install

```bash
bun add @gkoreli/ghostty-vt-js
```

No Zig or Ghostty desktop app required. Serve the included WASM as a static asset, initialize the terminal, and connect a PTY when you need a shell.

**[Getting started →](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md)**

[Browser](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#browser-quickstart) · [React + sessions](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions) · [Headless](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#headless-terminal) · [All entry points](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#entry-points)

Browser: WebAssembly + Canvas, with WebGL2 acceleration when available. Server: Node.js 22+ or Bun 1.4.2+. React 18+ is optional. Compiled ESM and declarations are included.

Not yet: a screen-reader mode, clipboard reads, kitty inline graphics. See [scope and compatibility](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#scope-and-compatibility).

[Comparison](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/comparison.md) · [Performance](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md) · [Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/architecture.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/development.md) · [License and attribution](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/THIRD_PARTY_NOTICES.md)

MIT. Built on Ghostty; inspired by and partly derived from Coder's ghostty-web, with xterm.js write-queue attribution preserved. Unofficial; not affiliated with or endorsed by Ghostty.
