# @gkoreli/ghostty-vt-js

**A programmable terminal runtime for humans and agents, powered by Ghostty.**

Embed a fast, fluid web terminal with **WebGL2 rendering, pixel-precise scrolling, 24-bit color and Unicode**. Ghostty handles parsing, character widths and input through its signed [libghostty-vt WebAssembly module](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0). The renderer falls back to Canvas 2D when needed.

[Run it on your display](https://gkoreli.github.io/ghostty-vt-js/) · [Try the playground](https://gkoreli.github.io/ghostty-vt-js/playground.html) · [Browser quickstart](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#browser-quickstart) · [Benchmarks](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#the-numbers) · [Reconnect a session](https://gkoreli.github.io/ghostty-vt-js/#sessions)

[![10,000 styled lines, smooth bidirectional scrolling, animated true color, Unicode and synchronized redraws with measured browser FPS and render CPU p95](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/renderer-demo.gif)](https://gkoreli.github.io/ghostty-vt-js/showcase.html)

**10,000 lines → smooth scrolling → color and Unicode → live redraws.** In this [September 2026 WebGL2 recording](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/renderer-demo.mp4), browser frame cadence averaged 113, 82, 118 and 120 fps across the four scenes. These rates count browser callbacks on the original Mac. The GIF plays at 20 fps. [See capture details](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/media/README.md) or [measure the current build](https://gkoreli.github.io/ghostty-vt-js/). After playback, click the terminal and type `help` to try the built-in commands.

```sh
bun add @gkoreli/ghostty-vt-js
```

## Performance

On [four 8 MiB workloads](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#the-numbers), ghostty-vt-js achieved 2.0–6.9× the parser throughput of `@xterm/headless` 6.0.0 under Node 24 and 1.6–5.4× under Bun 1.4.5. A 200×50 [snapshot attachment](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#session-ingest-and-reattach) took 0.60 ms median with a loaded engine and no scrollback, including JSON transfer in memory. Neither figure includes browser rendering or network latency.

**Compared with 1.8.1**, parser performance was mixed. Across [six paired runs per runtime](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/benchmarks/compare-181.md), median time changes ranged from 3.4% faster to 3.0% slower. Every workload varied in both directions.

## Pick an entry point

Start browser apps with `import { init, Terminal } from "@gkoreli/ghostty-vt-js"`. The existing `/browser-terminal` path resolves to the same module. An [optional migration adapter](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#migrating-a-standalone-xtermjs-embed) lives at `/xterm` for simple standalone embeds.

- [Browser terminal](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#browser-quickstart) for keyboard input, selection, search, WebGL2 and Canvas.
- [Headless terminal](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#headless-terminal) at `/headless` for reading an interactive CLI as data, text or HTML, hearing its events and sending it keys. No DOM, no renderer.
- [React and session host](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions) for joining a shared PTY from several tabs.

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

**Try it with a real process.** [Run the no-browser example](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#run-a-terminal-without-a-browser) to see Bash ask the terminal for its cursor position and verify the reply through a PTY.

The package includes WebAssembly and TypeScript declarations. React is optional. No Zig or Ghostty desktop installation is required.

## When every viewer disconnects

An agent starts a debugger. You open it in a browser, inspect the stack, hit **continue** and close the tab. When the next breakpoint hits, a new terminal can join the same process. Your app keeps the PTY and process alive. Ghostty maintains the screen and answers the program even with zero viewers.

[Try the handoff](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [Watch the session recording](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/terminal-demo.mp4) · [Run with a real PTY](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#run-a-terminal-without-a-browser)

The [demo reporter](https://github.com/gkoreli/ghostty-vt-js/blob/main/scripts/capture-handoff.ts) runs real Bun tests and asks for the cursor position between test files. The browser replays the PTY output, computes the answer live and restores the final screen into a new viewer.

Create a `TerminalSessionHost` for each running PTY and pass its output to `host.ingest()`. Forward browser frames to `host.handle()`. When a viewer leaves, call `host.detach(client)` and keep the host and process if someone will reconnect.

The React component negotiates the grid and asks for a Ghostty snapshot. A matching engine can restore hidden state such as a saved cursor or an unfinished escape sequence. Other clients can receive a VT replay. Your application controls process lifetime, permissions and session lookup.

[Wire up a PTY and React](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions) · [Explore the protocol](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/src/protocol/index.ts)

## Find the last failed command

An open browser terminal can keep a bounded history of OSC 133 commands, independently of its scrollback. Start tracking once per continuous observation, after the terminal is attached.

```ts
const commands = terminal.trackCommands({ sessionId, epoch: crypto.randomUUID(), capacity: 100 });

terminal.onCommandEnd(() => {
  const failure = commands.last({ outcome: "failed" });
  if (failure) console.log(failure.id, failure.exitCode);
});
```

Each observed output start gets an ID with the session, epoch and a one-based ordinal. `commands.running` exposes the current command. `commands.get(id)` resolves a past command until it expires. Identical command lines, scrolling and reflow cannot change the ID. A missing status is unknown. A new start without the preceding end records an interruption.

The index keeps no output. Its `output.kind` is `"unavailable"` because a shell step alone cannot prove which text belongs to it. Command lines and errors are omitted by default. To retain these untrusted fields, pass a positive `maxTextLength` in UTF-16 code units per field. Oversized fields are omitted. Existing `onCommandEnd` events are unchanged.

Use a fresh epoch every time. The IDs are local to one observation and do not travel in a terminal snapshot. A reset, a successful snapshot restore, a session replay, `commands.dispose()` or terminal disposal clears the index. Start a new observation after a gap. Shells without OSC 133 produce no records.

## What you get

- **Keyboard and mouse.** Ghostty encodes keys using the terminal's active modes, including the kitty keyboard protocol. Shift selects text locally unless a mouse-aware program explicitly requests shifted events.
- **Text and editing.** Grapheme widths, programming ligatures, IME composition at the cursor and Option as Meta on macOS. Buffer reads preserve empty columns and combining marks.
- **Navigation.** Pixel-precise wheel and trackpad scrolling, touch gestures, search and selection. With OSC 133 shell integration, jump between prompts and receive command completion events with exit codes.
- **Sessions.** The host keeps output and resizes in order. Updated clients let the host answer terminal queries once. Set `limitLegacyInteractiveClients: true` during a rolling upgrade to prevent two older clients from both answering. [Compatibility with older clients](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions)
- **Rendering.** WebGL2 uses a glyph atlas and instanced drawing. In `auto` mode the terminal can fall back to Canvas 2D if the browser reclaims its context.
- **Application control.** Clipboard writes, potentially unsafe pastes and title reads require consent. The terminal supports a strict `style-src 'self'` policy.

WebGL2 accelerates browser rendering, with a Canvas 2D fallback. Servers can use Node.js 22+ or Bun 1.4.2+. React 18+ is optional.

The browser terminal currently lacks a screen-reader mode, clipboard reads and kitty inline graphics. See [scope and compatibility](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#scope-and-compatibility).

[Comparison](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/comparison.md) · [Performance](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md) · [Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/architecture.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/development.md) · [License and attribution](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/THIRD_PARTY_NOTICES.md)

MIT. Built on Ghostty; inspired by and partly derived from Coder's ghostty-web, with xterm.js write-queue attribution preserved. Unofficial; not affiliated with or endorsed by Ghostty.
