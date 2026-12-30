<h1 align="center">
  <a href="https://gkoreli.github.io/ghostty-vt-js/"><img src="https://gkoreli.github.io/ghostty-vt-js/favicon.svg" width="80" height="80" alt="Ghostty VT.js demo"></a>
  <br>
  Ghostty VT.js
</h1>

<p align="center">A programmable terminal runtime for humans and agents.</p>

<p align="center">
  <a href="https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md"><strong>Get started</strong></a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/">Live demo</a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/playground.html">Playground</a> ·
  <a href="https://gkoreli.github.io/ghostty-vt-js/benchmarks.html">Benchmarks</a> ·
  <a href="#know-the-limits">Limitations</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@gkoreli/ghostty-vt-js"><img src="https://img.shields.io/npm/v/@gkoreli/ghostty-vt-js?label=npm&amp;color=503ee4" alt="Latest version on npm"></a>
</p>

Ghostty VT.js turns a program's output into a terminal you can [open in a browser](#put-a-terminal-on-a-page),
[read from code](#read-a-screen-from-code) or [share with an agent](#share-a-running-session).
Search a test run in your browser while an agent follows the same command. Close the tab
and a session host can keep answering the program until you return.

```sh
bun add @gkoreli/ghostty-vt-js
```

The package includes TypeScript declarations and Ghostty's [signed libghostty-vt 1.1.0](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0)
WebAssembly module. No Zig or desktop app required.

> **Can VT.js replace ttyd?** Yes, if your app runs the shell and serves the web terminal.
> An agent can follow a command after you close the tab and hand the same session back
> to you without replaying stale keystrokes. For a ready-made server, ttyd is simpler.
> [When to keep ttyd, add tmux or switch to VT.js](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/ttyd.md)

[Entry points](#choose-an-entry-point) · [Try a shared session](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [Run a process without a browser](#run-a-process-without-a-browser) · [Performance](#the-numbers)

## Put a terminal on a page

Give a build log a search box. The browser loads [the package's WebAssembly file](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#browser-quickstart)
from `/ghostty-vt.wasm`. If your app serves `public/` at the site root, copy the file there.

```sh
mkdir -p public
cp node_modules/@gkoreli/ghostty-vt-js/wasm/ghostty-vt.wasm public/
```

Give the terminal a height and connect a search field in your app's JavaScript entry point.

```html
<label>Find in output <input id="find" type="search"></label>
<div id="terminal" style="height: 320px"></div>
```

```js
import { init, Terminal } from "@gkoreli/ghostty-vt-js";

await init();
const terminal = new Terminal({ disableStdin: true });
terminal.onProposal(grid => terminal.applyGeometry(grid));
terminal.open(document.getElementById("terminal"));
terminal.applyGeometry(terminal.proposal);

const find = document.getElementById("find");
find.oninput = () => terminal.search(find.value);
terminal.write("Running tests…\r\x1b[2K\x1b[31mFAIL\x1b[0m login.test.ts\r\n");
```

Search for `login`. The terminal has replaced the progress line with a red `FAIL` and the file name.
Keep feeding `write()` strings or byte chunks. On teardown, set `find.oninput = null` and call
`terminal.dispose()`. For a shell, [attach a session](#share-a-running-session)
or [connect a raw byte stream](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#connect-raw-terminal-bytes).

## Read a screen from code

This Node.js 22+ or Bun 1.4.2+ example simulates the same test run. The shell clears
the screen before the agent asks for the result. The command ID still identifies the failure.

```js
import { commandEnded, createHeadlessTerminal } from "@gkoreli/ghostty-vt-js/headless";

const terminal = await createHeadlessTerminal();
try {
  const history = terminal.trackCommands({
    sessionId: "tests", epoch: "run-1", capacity: 20, maxOutputLength: 4096,
  });
  terminal.write("\x1b]133;C\x07"); // Shell reports command start.
  if (!history.running) throw new Error("Missing command start");
  const { id } = history.running;
  terminal.write("Running tests…\r\x1b[2K\x1b[31mFAIL\x1b[0m login.test.ts\r\n");
  console.log(terminal.format()); // FAIL login.test.ts

  terminal.write("\x1b]133;D;1\x07\x1b[2J\x1b[H"); // Exit status 1, then clear.
  const result = await terminal.until(commandEnded(id));
  if (result.type === "command-unavailable") throw new Error(result.reason);
  console.log(result.indexed.exitCode, result.indexed.output);
  // 1 { kind: "text", text: "FAIL login.test.ts", complete: true }
} finally {
  terminal.dispose();
}
```

`history.recentStatuses(16)` lists the most recent [command IDs, times and outcomes](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#list-recent-command-statuses),
including a running command. It omits shell text, errors and output.

For a real shell, [enable OSC 133 shell integration](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#wait-for-a-program)
and start tracking before the command. Use a fresh `epoch` each time tracking starts.
[`commandEnded(id)`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#follow-a-known-command) waits for that command or returns
its retained record, including an interruption. An evicted ID returns `command-unavailable`.
Check `output.kind` and, for text, `output.complete`.

Without markers, [read rows, styles, cursor and modes](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#read-the-screen)
with `screen()`, or import `text` from `/headless` and wait for `terminal.until(text("Ready"))`.
A headless terminal takes output through `write()`. Send its `onReply` bytes back to the process.

## Share a running session

Keep one `TerminalSessionHost` from `/server` with each running pseudoterminal (PTY).
Your application starts the process, authenticates connections and decides how long to keep it.
The host answers terminal queries and [decides the grid size](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#viewers-of-different-sizes).
A phone watching a desktop session can follow the cursor without resizing the shell.

[Since 1.19.0](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/packages/ghostty-vt-js/CHANGELOG.md#1190---2026-12-28), the host can
[send input and hand off control](#send-input-and-hand-off-control),
[observe changes](#follow-a-session-without-joining-it) and
[wait for the last bytes](#run-a-process-without-a-browser) with no browser attached.

### Join from a browser

Serve the same WebAssembly file as above. The React 18+ component handles sizing,
reconnects and cleanup. Render `<BuildTerminal watch />` for a read-only view.

```tsx
import { useState } from "react";
import { GhosttyTerminal } from "@gkoreli/ghostty-vt-js/react";

export function BuildTerminal({ watch = false }) {
  const [error, setError] = useState("");
  return (
    <>
      <GhosttyTerminal
        sessionId="tests" url="/ws" watch={watch}
        style={{ height: 420, width: "100%" }}
        onError={setError}
      />
      {error && <p role="alert">{error}</p>}
    </>
  );
}
```

The `/ws` endpoint must speak the [VT.js session protocol](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#react-and-pty-sessions).
[`attachTerminal`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#without-react) does the same work without React.
The [Bun demo server](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/packages/ghostty-vt-js/demo/server.ts) starts a fresh process per connection.
For a [resumable session](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#let-a-browser-join-later), look up the same host
on reconnect, forward frames to `host.handle(client, frame)` and call `host.detach(client)` on close.

### Send input and hand off control

An agent can move through a menu and leave the final choice to a person.
Here `host` owns the session and `sendToBrowser` sends one protocol frame to a newly
authenticated browser connection.

```js
import { parseKey } from "@gkoreli/ghostty-vt-js/headless";

const agent = host.grantControl();
const move = agent.sendInput(parseKey("down"));
console.log(move.kind);
agent.revoke();

// Bind a fresh grant to the person's new connection.
const human = host.grantControl();
const client = { control: human, send: sendToBrowser };
console.log(agent.sendInput(parseKey("enter")).kind); // "revoked"
```

The host encodes [keys, paste, mouse, wheel and focus](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#send-input-from-the-session-host)
using the program's current modes. `accepted` means the PTY adapter took the bytes.
Check the screen or command result for the effect. An `uncertain` write may already have arrived.

[Reuse the same grant](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#hand-off-control) across a writer's reconnects.
The host acknowledges numbered typing only after the PTY adapter accepts it.
On reconnect the client can resume after that sequence.
For exclusive control, revoke the old grant before issuing the next. A handoff discards
pending typing and reports the loss through `onError` in React. Accepted bytes cannot
be recalled. Enforce read-only access with `control: null` on the server.
Omitting `control` allows shared input.

### Check a prompt before sending a delayed answer

The writer can still have control when a second question replaces the first.
Capture the sender before reading the prompt. Keep both on the server.

```js
const send = host.guardInput(human);
const prompt = host.format();
if (await approveSelection(prompt)) {
  const result = send(parseKey("enter"));
  console.log(result.kind); // "stale" sends nothing, even after an identical redraw
}
```

A [guarded sender](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#guard-a-delayed-decision) also expires on PTY input
without echo. Discard a stale answer. Read the new prompt and decide again.
A change outside the session can still go unseen.

### Follow a session without joining it

A headless terminal and a session host both implement [`TerminalReader`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#read-an-existing-session)
and [`ObservableTerminal`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#follow-a-terminal-without-joining-it).
A dashboard can read the current view and follow changes without joining the session,
proposing a size or holding up delivery to other viewers.

```ts
import type { ObservableTerminal } from "@gkoreli/ghostty-vt-js/headless";

export async function follow(
  source: ObservableTerminal,
  display: (text: string) => void,
  signal: AbortSignal,
) {
  for await (const change of source.observe({ signal })) {
    display(source.format({ scrollback: 10 }));
    if (change.programEnded && change.outputDrained) break;
  }
}
```

`observe()` gives you the current revision, then the latest one when several changes accumulate.
Use `until()` for a specific event such as `commandEnded(id)` or `programBlocked({ kind: "permission" })`.
Host command tracking works like the headless example above, with the host supplying `sessionId`.
Treat program reports as untrusted input.

### Run a process without a browser

Pass [process output](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#feed-process-output) to `host.ingest(chunk)`.
It accepts strings and `Uint8Array`. Pass bytes for byte-exact delivery to compatible
viewers, even across split characters or malformed UTF-8. Text clients receive streaming UTF-8.

Process exit and end of file can arrive in either order. Call `host.notifyExit(code)` on exit
to stop input. Feed any trailing bytes, then call `host.endOutput()` on clean end of file.
[`await host.until(outputDrained())`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#wait-for-output-to-drain)
reports the local parser's state, including an unfinished UTF-8 character or control sequence.

<details>
<summary>Try it with Bun and Bash on macOS or Linux</summary>

Save this as `suite.mjs` and run `bun suite.mjs`. Bash asks which suite to run. The host waits
for the question, sends one key and reads the final screen after both exit and clean EOF.

```js
import { outputDrained, parseKey, text } from "@gkoreli/ghostty-vt-js/headless";
import { TerminalSessionHost } from "@gkoreli/ghostty-vt-js/server";

const grid = { cols: 80, rows: 24 };
const host = await TerminalSessionHost.create({
  sessionId: "tests",
  initialGeometry: grid,
  pty: {
    writeBytes(bytes) {
      const pty = proc.terminal;
      if (pty.closed || pty.write(bytes) !== bytes.length) throw new Error("Short PTY write");
    },
    resize: ({ cols, rows }) => proc.terminal.resize(cols, rows),
    kill: () => proc.kill(),
  },
});

const read = new AbortController();
const script = 'read -r -n 1 -p "Unit (u) or integration (i)? " key && printf "\\nSelected %s\\n" "$key"';
const proc = Bun.spawn(["bash", "-c", script], {
  terminal: {
    ...grid,
    data: (_, bytes) => host.ingest(bytes),
    exit(_, status) {
      if (status === 0) host.endOutput();
      else read.abort(new Error("PTY read failed"));
    },
  },
});
const exited = proc.exited.then(code => {
  host.notifyExit(code);
  return code;
});

try {
  await host.until(text("integration (i)?"), { signal: read.signal, timeout: 5000 });
  const sent = host.sendInput(parseKey("u"));
  if (sent.kind !== "accepted") throw new Error(sent.kind);
  const drained = host.until(outputDrained(), { signal: read.signal, timeout: 5000 });
  const [code, output] = await Promise.all([exited, drained]);
  console.log(code, output.continuation, host.format());
} finally {
  if (proc.exitCode === null) proc.kill();
  proc.terminal.close();
  host.dispose();
}
```

A successful run prints exit code `0`, continuation `none` and a screen containing `Selected u`.
[Connect your own PTY](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#connect-a-pty) or [test a cursor reply](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/packages/ghostty-vt-js/demo/no-viewers.ts).

</details>

## Choose an entry point

| Goal | Import | Start here |
| --- | --- | --- |
| Put a terminal on a page | Package root or `/canvas` | [WebGL2 with Canvas fallback](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#browser-quickstart) or [Canvas alone](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#omit-webgl-when-canvas-2d-is-the-only-backend) |
| Map a text match to whole cells | Package root or `/canvas` | [`lineText(row)` and `range(start, end)`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#map-a-text-match-to-terminal-cells) |
| Read the current directory report | Package root, `/canvas` or `/headless` | [`workingDirectory` and relative paths](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#resolve-relative-paths) |
| Preload the browser engine | `/init` | [Start loading and check readiness](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#load-a-terminal-on-demand) |
| Drive a program from an agent or test | `/headless` | [Read cells, encode keys, search, snapshot and replay](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#headless-terminal) |
| Render output as text, HTML or ANSI | `/terminal-screen-emulator` | [Format a screen](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#only-text-or-html) |
| Keep a PTY live between connections | `/server` | [Host a session](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#react-and-pty-sessions) |
| Connect a browser | `/client` or `/react` | [Any framework](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#without-react) or [React 18+](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#react-and-pty-sessions) |
| Build a custom viewer | `/protocol` | [`SessionViewer` and ordered frames](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/packages/ghostty-vt-js/src/protocol/index.ts) |
| Migrate a standalone xterm.js embed | `/xterm` | [Supported calls and migration limits](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#supported-xtermjs-subset) |

See [all exports](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#entry-points) for themes, cell geometry and the WebAssembly asset.
[Limit scrollback by rows or bytes](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#limit-scrollback-memory) and use `memoryUsage()`
to measure native storage.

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
Version 1.19.1 ships the same JavaScript and WebAssembly as 1.19.0.
All four libraries received `write(bytes)` without a completion callback.
Both VT.js columns use the same WebGL2 renderer. The second uses
`new Terminal({ offscreenCanvas: true })` on all seven panes.
For a shell and several logs, [try the option on the logs first](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#stream-several-visible-panes).
On all four large single-pane commands, the default surface reached 50%
capture coverage sooner. Chrome missed some final images.

[Compare the renderers](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#session/typing/capture/offscreen/median) · [Full results, CPU and downloads](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/1.19.0.md) · [Defaults and renderer options](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/1.19.0.md#when-did-a-browser-image-show-the-answer) · [Earlier three-browser study](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/)

### First browser download

The [December 30 size check](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/browser-downloads.md)
uses VT.js 1.22.1 and the same competitor files as the study above.
With Brotli, VT.js WebGL2 needs **314,698 bytes** for the first terminal.
JavaScript accounts for 70,016 bytes and the signed engine for 244,682.
The complete WebGL2 downloads are 90,875 bytes for xterm.js and 84,593 for wterm.
[Load the terminal on demand](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#load-a-terminal-on-demand)
to keep those files off pages that never open a pane.

### Sending a replay to a new viewer

With a 512 KiB budget, replaying a history with a color change at every cell
after a write took **30.77 ms in 1.20.0 and 5.36 ms in 1.21.0** on Node.js
22.23.2. Both returned the same 521,637 bytes. An ordinary log took 0.66 ms
and 0.38 ms. [First reads, repeats and Bun results](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/1.21.0.md)
include the slower first read of a short prompt on Bun. These measurements
cover replay construction before transport and display.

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

[Explore agent reads](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#agents/node/median) · [Node.js and Bun results](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/1.19.0.md#headless-writes) · [Paired comparisons](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/1.19.0.md#consistency-across-processes) · [Memory and correctness](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/1.19.0.md#memory-and-output-checks) · [Reproduce](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/benchmarks/1.19.0.md#verify-the-results)

## How it compares

The browser, headless reader and session host share Ghostty's terminal engine. The browser
supports keyboard and mouse protocols, selection, input methods, ligatures, incremental search
and synchronized redraws. [`onPtyData`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#forward-terminal-replies-separately-from-user-input)
distinguishes a terminal reply from a keystroke even when their bytes match.

Reconnecting viewers get a [snapshot or VT replay](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#show-it-somewhere-else)
followed by live output. A matching engine can restore both screens and parser state.
For a different engine, `replayBytes()` carries the active screen, retained history and
the first bytes of a split character.

[Compare features and trade-offs](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/comparison.md) · [Capability map](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/capabilities.md) · [See how projects use it](https://gkoreli.com/ghostty-vt-js)

## Know the limits

- No screen-reader mode, inline images or clipboard reads. Touch gestures have only been checked in desktop Chromium.
- A [slow viewer](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/getting-started.md#viewers-that-are-too-slow) can skip to the latest screen. For a complete transcript, record PTY bytes before ingestion.
- [Search can miss text across storage pages](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/upstream/libghostty-vt-1.1.0/README.md#search).
- The optional xterm.js adapter covers common calls. It cannot run xterm.js addons.

[Architecture](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/architecture.md) · [Development](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/development.md) · [Decisions](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/docs/adr/README.md) · [Changelog](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/packages/ghostty-vt-js/CHANGELOG.md) · [Security](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/SECURITY.md)

[MIT license](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/LICENSE) · [Third-party notices](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.23.0/THIRD_PARTY_NOTICES.md). Parts of the browser code derive from [Coder's ghostty-web](https://github.com/coder/ghostty-web) and the write queue from xterm.js. This is an independent community project, unaffiliated with Ghostty.
