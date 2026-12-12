# @gkoreli/ghostty-vt-js

**A programmable terminal runtime for humans and agents, powered by Ghostty.**

An agent starts a debugger. You join at a breakpoint from your browser, inspect the stack, type `continue` and close the tab. When the program stops again, you can pick up at the next breakpoint.

Your application keeps the process running. **ghostty-vt-js keeps the screen current and answers terminal queries even when nobody is connected.** The same signed [libghostty-vt 1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0) WebAssembly module runs on the server and in the browser.

[Live playground](https://gkoreli.github.io/ghostty-vt-js/) · [Browser quickstart](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#browser-quickstart) · [React + sessions](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions) · [Headless](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#headless-terminal) · [Benchmarks](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#the-numbers)

[![10,000 styled lines, smooth scrolling, color, and live redraws](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/terminal-demo.gif)](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/media/terminal-demo.mp4)

## Install

```bash
bun add @gkoreli/ghostty-vt-js
```

Try this in Bun or Node.js. The program saves its cursor on the first line, prints a second line, then jumps back to finish the first.

```js
import { createTerminalScreen } from "@gkoreli/ghostty-vt-js/terminal-screen-emulator";

const screen = await createTerminalScreen({ columns: 24, rows: 2 });
try {
  screen.write("Build: \x1b7--\r\nTests: OK");
  console.log(screen.render()); // "Build: --\nTests: OK"

  screen.write("\x1b8OK");
  console.log(screen.render()); // "Build: OK\nTests: OK"
} finally {
  screen.dispose();
}
```

The first printout hides one important detail. `\x1b7` saved the cursor just before `--`. When `\x1b8` restores that position, `OK` replaces those two characters. A Ghostty snapshot taken between the writes preserves the saved cursor too.

**Try it with a real process.** [Run the no-browser example](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#run-a-terminal-without-a-browser) to see Bash ask the terminal for its cursor position and verify the reply through a PTY.

The package includes WebAssembly and TypeScript declarations. React is optional. No Zig or Ghostty desktop installation is required.

## Sessions

Create a `TerminalSessionHost` for each running PTY and pass its output to `host.ingest()`. Forward browser frames to `host.handle()`. When a viewer leaves, call `host.detach(client)` and keep the host and process if someone will reconnect.

The React component negotiates the grid and asks for a Ghostty snapshot. A matching engine can restore hidden state such as a saved cursor or an unfinished escape sequence. Other clients can receive a VT replay. Your application controls process lifetime, permissions and session lookup.

[Wire up a PTY and React](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions) · [Explore the protocol](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/src/protocol/index.ts)

## Performance

On [four 8 MiB workloads](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#the-numbers), ghostty-vt-js achieved 2.0–6.9× the parser throughput of `@xterm/headless` 6.0.0 under Node 24 and 1.6–5.4× under Bun 1.4.5. A 200×50 [snapshot attachment](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#session-ingest-and-reattach) took 0.60 ms median with a loaded engine and no scrollback, including JSON transfer in memory. Neither figure includes browser rendering or network latency.

## What you get

- **Keyboard and mouse.** Ghostty encodes keys using the terminal's active modes, including the kitty keyboard protocol. Shift selects text locally unless a mouse-aware program explicitly requests shifted events.
- **Text and editing.** Grapheme widths, programming ligatures, IME composition at the cursor and Option as Meta on macOS. Buffer reads preserve empty columns and combining marks.
- **Navigation.** Pixel-precise wheel and trackpad scrolling, touch gestures, search and selection. With OSC 133 shell integration, jump between prompts and receive command completion events with exit codes.
- **Sessions.** The host keeps output and resizes in order. Updated clients negotiate a single responder for terminal queries. [Compatibility with older clients](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions)
- **Rendering.** WebGL2 uses a glyph atlas and instanced drawing. In `auto` mode the terminal can fall back to Canvas 2D if the browser reclaims its context.
- **Application control.** Clipboard writes, potentially unsafe pastes and title reads require consent. The terminal supports a strict `style-src 'self'` policy.

WebGL2 accelerates browser rendering, with a Canvas 2D fallback. Servers can use Node.js 22+ or Bun 1.4.2+. React 18+ is optional.

The browser terminal currently lacks a screen-reader mode, clipboard reads and kitty inline graphics. See [scope and compatibility](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#scope-and-compatibility).

[Comparison](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/comparison.md) · [Performance](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md) · [Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/architecture.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/development.md) · [License and attribution](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/THIRD_PARTY_NOTICES.md)

MIT. Built on Ghostty; inspired by and partly derived from Coder's ghostty-web, with xterm.js write-queue attribution preserved. Unofficial; not affiliated with or endorsed by Ghostty.
