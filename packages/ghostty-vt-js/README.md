<h1 align="center">
  <a href="https://gkoreli.github.io/ghostty-vt-js/"><img src="https://gkoreli.github.io/ghostty-vt-js/favicon.svg" width="96" height="96" alt="Ghostty VT.js demo"></a>
  <br>
  Ghostty VT.js
</h1>

<p align="center">A programmable terminal runtime for humans and agents, powered by Ghostty.</p>

<p align="center">
  <a href="https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md"><strong>Get started</strong></a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/">Live demo</a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/playground.html">Playground</a> ·
  <a href="https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md">Benchmarks</a> ·
  <a href="#know-the-limits">Limitations</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@gkoreli/ghostty-vt-js"><img src="https://img.shields.io/npm/v/@gkoreli/ghostty-vt-js?label=npm&amp;color=503ee4" alt="Latest version on npm"></a>
</p>

At its core is a terminal without a screen. It runs [libghostty-vt 1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0), the WebAssembly module Ghostty builds and signs, and keeps what a program shows as data. Read that from code, draw it on a page, or keep it on a server for people to join. The browser terminal and the session host both run on this one terminal.

| You want to | Import | You get |
|---|---|---|
| Read and drive a program from code | [`/headless`](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#headless-terminal) | The screen as data, text or HTML. Titles, bells and replies as events. Keys, mouse and paste as bytes for the program. No DOM or drawing code |
| Put a terminal on a page | [the package root](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#browser-quickstart) | WebGL2 with a Canvas 2D fallback, input, selection, search and scrolling |
| Let people join and leave a running program | [`/server` and `/react`](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions) | One process with several people typing or watching, on one agreed size, and a way back in after a disconnect |

```sh
bun add @gkoreli/ghostty-vt-js
```

It works with npm too, and includes the WebAssembly module and TypeScript types. You don't need Zig or the Ghostty app. Your application starts the processes and decides who may use them.

Why does Pika keep a terminal beside the shell? [See how projects use ghostty-vt-js](https://gkoreli.com/ghostty-vt-js), including how xiaok-cli tests its prompt across resizes and how terminus handles a slow renderer. Two interactive examples show what plain text leaves out.

## Read a screen from code

Run this in Bun or Node.js. The program saves its cursor on the first line, prints a second line, then jumps back to finish the first. A log of its output would show both versions. The terminal shows what a person would see.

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

To run a real program, connect the terminal to its pseudoterminal (PTY). Here `pty` is yours, and `parseKey` comes from the same import.

```js
pty.onData((data) => terminal.write(data));
terminal.onReply((bytes) => pty.write(bytes)); // answers to the program, such as where the cursor is
terminal.onEvent((event) => console.log(event)); // a new title, a bell, a finished command
pty.write(terminal.encode(parseKey("ctrl+c"))); // encoded for the modes the program set
```

Finished commands and their exit codes need a shell with [OSC 133 integration](https://ghostty.org/docs/features/shell-integration).

[Headless guide](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#headless-terminal) · [Run it against real Bash](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#run-a-terminal-without-a-browser)

## Put a terminal on a page

[![10,000 styled lines, smooth bidirectional scrolling, animated true color, Unicode and synchronized redraws with measured browser FPS and render CPU p95](https://raw.githubusercontent.com/gkoreli/ghostty-vt-js/main/docs/media/renderer-demo.gif)](https://gkoreli.github.io/ghostty-vt-js/showcase.html)

This is a recording from September 2026, before version 1.9, and the GIF plays at 20 fps. [Run the current version on your own display](https://gkoreli.github.io/ghostty-vt-js/) to see how it moves there. [What the numbers in it mean](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/media/README.md)

- **Keyboard and mouse.** Ghostty encodes both by the program's modes, including the kitty keyboard protocol. Hold Shift to select text while a program has the mouse.
- **Text.** Emoji and combined characters keep Ghostty's widths. Ligatures, input methods (IME) and Option as Meta on macOS work.
- **History.** Set a [scrollback byte budget](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#limit-scrollback-memory) alongside the row target. Adjust it while the terminal runs.
- **Navigation.** Smooth wheel and trackpad scrolling, touch gestures, [incremental search](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#search-as-you-type) and selection. With shell integration, jump between prompts.
- **Looks.** Change the theme or font while it runs, let the page show through the background, and use web fonts without waiting for them. [How](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#change-how-it-looks-while-it-runs)
- **Consent.** A program can't write to the clipboard, and a paste can't run commands by itself, unless your page allows it. The page can keep a strict `style-src 'self'` policy.

[Browser quickstart](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#browser-quickstart) · [Canvas only](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#omit-webgl-when-canvas-2d-is-the-only-backend) · [Move a simple xterm.js embed](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#migrating-a-standalone-xtermjs-embed)

## Let people join and leave

An agent starts a debugger. You open it in a browser, inspect the stack, hit **continue** and close the tab. When the next breakpoint hits, you open it again and see the current screen. Your application keeps the process running. The session host keeps the screen and answers the program while nobody watches.

- **Joining.** A viewer on the same engine version gets a Ghostty snapshot, which is complete even in the middle of an escape sequence. Any other viewer gets a replay: the screen, its history, modes and cursor as escape sequences. [What a replay leaves out](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#show-it-somewhere-else)
- **Typing.** What people type arrives whole and once, across reconnects. If it can't, because the connection was gone for more than 30 seconds or the session ended, none of it is sent and your application is told.
- **Size.** The program has the size of the viewer in use. Type on your phone and it fits the phone; type at your desk and it fits the desk. Meanwhile the smaller screen follows the cursor. Other rules, or your own, are [one option](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#viewers-of-different-sizes).
- **Slow connections.** A viewer that falls behind skips to the current screen, so a flood of output can't fill the server's memory and Ctrl+C shows its effect at once. Nobody waits for the slowest viewer. [How it works](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#viewers-that-are-too-slow)
- **Watching.** Read-only viewers can't type or change the size.

[Try the handoff](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [Set up a host and React](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#react-and-pty-sessions) · [Without React](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#without-react) · [Protocol](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/src/protocol/index.ts)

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

By default the index omits command lines, errors and output. Set `maxTextLength` to keep shell-reported lines and errors that fit. Set `maxOutputLength` to keep the tail of each command’s rendered text. Both limits count UTF-16 code units. These fields may contain secrets.

The engine reads the output at the command end, even when the next command clears the display in the same write. A text result has `complete: false` if the start was lost or the text was shortened. Check for `output.kind === "unavailable"` before using it. A redraw can leave no reliable range. Existing `onCommandEnd` events are unchanged.

Use a fresh epoch every time. The IDs are local to one observation and do not travel in a terminal snapshot. A reset, a successful snapshot restore, a session replay, `commands.dispose()` or terminal disposal clears the index. Start a new observation after a gap. Shells without OSC 133 produce no records.

## Wait for a command or a permission request

In a headless terminal, start the wait **before** sending input to your PTY. A session host can use `host.until(condition, options)` on its own mirror even with no viewers attached.

```ts
import { anyOf, commandEnded, programBlocked, until } from "@gkoreli/ghostty-vt-js/headless";

terminal.trackCommands({ sessionId, epoch: crypto.randomUUID(), capacity: 20, maxOutputLength: 4_096 });
const next = until(terminal, anyOf(commandEnded(), programBlocked({ kind: "permission" })), { timeout: 60_000 });
pty.write("bun test\r");
const result = await next;
if (result.type === "command") {
  const output = result.indexed?.output;
  if (output?.kind === "text") showResult(result.command.exitCode, output.text, output.complete);
} else {
  askUser(result.status);
}
```

A blocked report requires a program that emits OSC 7501. A command end requires shell integration. The browser exposes `onProgramStatus`, `programs` and `onNotification`. Treat all three as untrusted data. The application controls consent and display. [Runnable example, text waits and cancellation](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#wait-for-a-program)

## The numbers

Version 1.12.0 parsed the same 8 MiB of output **1.7 to 6.7 times as fast as `@xterm/headless` 6.0.0 on Node** and **1.5 to 5.2 times as fast on Bun**, depending on what the output contains.

| Node 24.22.2 on an Apple M5, median | ghostty-vt-js | `@xterm/headless` 6.0.0 |
|---|---:|---:|
| Plain build log | 8.3 ms | 56.2 ms |
| A color per word | 43.1 ms | 72.0 ms |
| CJK and combining marks | 26.2 ms | 51.5 ms |
| Full-screen redraws | 28.9 ms | 52.9 ms |

This is parsing alone. [In Chrome](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#the-path-a-person-sees), a key press through a session host on the same machine was drawn after 4 ms at the median and 19 ms at the 95th percentile, most of it the wait for the next frame. Six panes with streaming agents kept the page's thread 5% busy.

A new viewer of a 200×50 screen without history was ready in 0.16 ms, not counting the network or drawing.

| What you load | Minified | Compressed (gzip) |
|---|---:|---:|
| `/headless` | 121 kB | 35 kB |
| The browser terminal | 260 kB | 75 kB |
| The WebAssembly module, for both | 875 kB | 314 kB |

[Method, raw data and other machines](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/performance.md#the-numbers)

## How it compares

Checked on December 22, 2026.

| | ghostty-vt-js | coder/ghostty-web | xterm.js |
|---|---|---|---|
| Engine | Ghostty's signed libghostty-vt 1.1.0 | The same module since December 18, on `main` and in the `next` builds. Version 0.4.0, npm's `latest`, has a patched Ghostty build from December 2025 | Its own, in TypeScript |
| Drawing | WebGL2, with Canvas 2D as a fallback | Canvas 2D | DOM, with WebGL2 as an addon |
| Without a browser | `/headless`: data, events, replies, input, snapshots and replays | No documented entry point | `@xterm/headless`, and an addon that serializes the screen |
| Shared sessions | A host, a React component, and `attachTerminal` for any other page | A demo server | An addon that connects a socket. The rest is yours |
| API | Its own, plus `/xterm` with xterm.js's common calls | xterm.js's: change the import | The original, with many addons |
| Screen readers | No | No documented mode | Yes |

**Already on xterm.js or ghostty-web?** Import `Terminal` and `FitAddon` from [`/xterm`](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#migrating-a-standalone-xtermjs-embed) and keep the calls you know, now on Ghostty's engine with WebGL2 drawing. It covers [the common ones](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#supported-xtermjs-subset) for a terminal on a page, not xterm.js's own addons. Use the native API for everything else on this page.

[Full comparison and sources](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/comparison.md) · [xterm.js issues that don't occur here](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/comparison.md#open-xtermjs-issues-that-dont-occur-here)

## Know the limits

- **No screen-reader mode.** The browser terminal's text is drawn, not readable by assistive software.
- **No inline images and no clipboard reads.** The images are missing from every WebAssembly build of Ghostty's engine.
- **Touch is untested on real phones.** The gestures were built and checked in desktop Chromium.
- **A viewer that is too slow misses output.** It skips to the current screen and the history the host retains, with a default target of 1,000 rows. What was printed in between is not in its history. [Two options](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#viewers-that-are-too-slow) send everything instead, or make the program wait.
- **Search has [known limits at storage page boundaries](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/upstream/libghostty-vt-1.1.0/README.md#search).** [Headless search](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#search-without-a-browser) returns the ranges the engine found. A missing match can still be visible on screen.

You need Node.js 22+ or Bun 1.4.2+ on a server, a browser with WebAssembly and Canvas on a page, and React 18+ for the React component. [Compatibility](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/getting-started.md#scope-and-compatibility)

[Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/architecture.md) · [Changelog](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/CHANGELOG.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/development.md) · [Security](https://github.com/gkoreli/ghostty-vt-js/blob/main/SECURITY.md)

MIT. [Coder's ghostty-web](https://github.com/coder/ghostty-web) inspired this project and parts of the browser code come from it. The write queue is ported from xterm.js. [License and attribution](https://github.com/gkoreli/ghostty-vt-js/blob/main/packages/ghostty-vt-js/THIRD_PARTY_NOTICES.md)

Unofficial community project. Not affiliated with or endorsed by Ghostty.
