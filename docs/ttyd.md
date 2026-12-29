# Using Ghostty VT.js instead of ttyd

**VT.js can replace ttyd when your application owns the process.** A person and an
agent can work in the same shell, take turns typing and follow a command after the
browser disconnects. Your application supplies the web server and decides who gets access.

Keep [ttyd](https://github.com/tsl0922/ttyd) if you want one command to serve a terminal.
It packages a process launcher, a web server and [xterm.js in the browser](https://github.com/tsl0922/ttyd/blob/1.7.7/html/package.json#L55-L67).
It's also a good fit if the agent already runs jobs through a separate service and only
people use the shell.

## What should happen when the last tab closes?

Suppose a developer starts a test run, closes the laptop and opens the terminal on a phone.
Where does the test process live between those two connections?

| Setup                                           | Who keeps the shell?                                                                | What the phone sees                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| ttyd launching Bash                             | Each connection gets its own child. ttyd signals the running child on disconnect.   | A new shell.                                                |
| ttyd launching a client of a named tmux session | The tmux server owns the pane and its process.                                      | The same pane if the session is still running.              |
| VT.js with a retained `TerminalSessionHost`     | Your application keeps the process, its pseudoterminal (PTY) and the host together. | A snapshot or VT replay of that session, then live updates. |

Try this with a writable session. In the first shell, run `count=1` and `echo "$$ $count"`.
Open a second browser and repeat just the `echo`. Close both, reconnect and repeat it again.
In our counter test, [ttyd launched a new process](https://github.com/tsl0922/ttyd/blob/1.7.7/src/protocol.c#L328-L380)
for each connection. Both the [ttyd and tmux setup](https://github.com/tsl0922/ttyd/wiki/Example-Usage)
and the retained VT.js host preserved the Bash process ID and the count.

If you already use tmux, you can [capture a pane, send keys or use control mode](https://man.openbsd.org/tmux.1)
with no browser attached. Its server can outlive the web service and manage multiple panes.
A VT.js snapshot can restore a screen. It cannot revive a process.

## What application code gains

**A reader that can stay with the job.** `host.screen()` returns text, styles, cursor and
terminal modes. A [passive reader](getting-started.md#follow-a-terminal-without-joining-it)
can use `observe()` to refresh a dashboard without joining as a viewer or changing the grid.
`until()` follows specific conditions and events. With [OSC 133 shell integration](getting-started.md#follow-a-known-command),
`host.until(commandEnded(id))` can retrieve a failure after a redraw, report an interruption
or tell you that the command record was evicted.

**Control over pending input.** Suppose a browser queues `y` while disconnected.
The host acknowledges numbered typing only after the PTY adapter accepts it.
Under the same grant, typing can resume after the last acknowledged sequence. If control
passed to an agent, the browser discards stale typing and reports the loss. In our test,
Bash received only the agent's `n`. Revocation cannot recall accepted bytes. Check the
command or screen to learn what ran.

**Input without an open tab.** The agent can use [`sendInput`](getting-started.md#send-input-from-the-session-host)
for keys, paste, mouse, wheel and focus. When Bash enabled application cursor mode,
the host encoded Down as `ESC O B`. The agent supplied `parseKey("down")`.

**Read-only access with working terminal replies.** After printing `abc`, a program
asked for the cursor position. The ttyd CLI defaults to read-only. Without `-W`, the
server [blocked the reply from xterm.js along with keystrokes](https://github.com/tsl0922/ttyd/blob/1.7.7/src/protocol.c#L307-L327).
With tmux inside ttyd, tmux answered. A VT.js host
answered at row 1, column 4 with only a read-only viewer and with no viewer at all.
A watcher also can't resize the shared PTY or terminate it.

**Separate command status, process exit and end of output.** In our handoff test the
command returned 7, the shell exited 0 and the stream ended halfway through a character.
The host could report all three. In a separate test, Bash wrote the same bytes and
exited with codes 7 and 8. Both transports delivered the bytes. Through ttyd, Chrome
reported the same [WebSocket close code](https://github.com/tsl0922/ttyd/blob/1.7.7/src/protocol.c#L81-L108)
(1006) for both failures. With VT.js, viewers got the distinct exit codes and
[`host.until(outputDrained())`](getting-started.md#wait-for-output-to-drain) reported
`continuation: "utf8"` locally in both runs.

## What you take on

- **Run the service.** Your application supplies the PTY, HTTP and WebSocket endpoints,
  process limits, authentication, authorization and cleanup. Review the [ttyd options](https://github.com/tsl0922/ttyd/blob/1.7.7/README.md#usage)
  you use, including TLS, origin checks, proxy authentication and disconnect signals.
- **Check browser requirements.** ttyd offers [ZMODEM, trzsz and Sixel](https://github.com/tsl0922/ttyd/wiki/Example-Usage).
  VT.js has no bundled equivalents. The optional [`/xterm` adapter](getting-started.md#supported-xtermjs-subset)
  covers common browser calls and cannot load arbitrary xterm.js addons. Check the
  [accessibility and clipboard limits](getting-started.md#scope-and-compatibility) too.
- **Budget for the session.** ttyd sends [binary output](https://github.com/tsl0922/ttyd/blob/1.7.7/src/protocol.c#L167-L179)
  with a one-byte tag. A VT.js host parses output, retains a screen and sends JSON frames
  with Base64 for binary data. [Bound scrollback](getting-started.md#limit-scrollback-memory)
  and record the original PTY stream separately if you need every byte. A [slow viewer](getting-started.md#viewers-that-are-too-slow)
  can skip to the latest screen.

## Move one session over

### 1. Keep the host with the process

Start with a new process your application owns. [Connect a PTY](getting-started.md#connect-a-pty)
at its actual initial size. Call `createSession` once per process and `connect` once per
authorized transport connection. The [Bun demo](../packages/ghostty-vt-js/demo/server.ts)
deliberately creates a process per socket. For a reconnectable session, keep the object
returned here in your application when the socket closes.

```ts
import { TerminalSessionHost } from "@gkoreli/ghostty-vt-js/server";
import type { BytePtyHandle, SessionControl, TerminalClient } from "@gkoreli/ghostty-vt-js/server";
import type { TerminalClientFrame, TerminalGrid } from "@gkoreli/ghostty-vt-js/protocol";

export async function createSession(id: string, pty: BytePtyHandle, grid: TerminalGrid) {
  const host = await TerminalSessionHost.create({ sessionId: id, pty, initialGeometry: grid });

  function connect(send: TerminalClient["send"], control: SessionControl | null) {
    const client = { send, control };
    let open = true;
    return {
      receive(frame: TerminalClientFrame) {
        if (open) host.handle(client, frame);
      },
      close() {
        open = false;
        host.detach(client);
      },
    };
  }

  return { host, connect };
}
```

Feed every [output chunk](getting-started.md#feed-process-output) to `host.ingest(bytes)`,
including while no viewer is connected. Buffer early output while the host initializes.
Call `host.notifyExit(code)` on process exit and `host.endOutput()` on clean end of file.
Either event can come first. Your application owns process termination. Call `host.dispose()`
when the final screen is no longer needed.

### 2. Bind access on the server

Look up the authorized session before forwarding any frames. Use `connect(send, null)` for
a watcher. For a writer, create a grant with `host.grantControl()` and reuse that grant across
the writer's connections. For [exclusive control](getting-started.md#hand-off-control),
call `revoke()` before issuing the next grant. Keep grants on the server. When constructing a
`TerminalClient` yourself, omitting `control` enables shared input.

Have `send` serialize each server frame to JSON in order. Pass each decoded, validated
client frame to `receive`. Call `close` when the transport closes or fails. If a numbered
write throws, close that connection and let the viewer reconnect. Retrying the write
yourself could send the same command twice.

### 3. Connect the browser

Serve the [included WebAssembly file](getting-started.md#browser-quickstart), give the
terminal element a height and connect to your application's WebSocket endpoint.
Use the same session ID you passed to `createSession`. On reconnect the host sends a
[snapshot or VT replay](getting-started.md#show-it-somewhere-else) followed by live output.

```ts
import { init, Terminal } from "@gkoreli/ghostty-vt-js";
import { attachTerminal } from "@gkoreli/ghostty-vt-js/client";

export async function mount(element: HTMLElement, sessionId: string, warn: (s: string) => void) {
  await init();
  const terminal = new Terminal();
  terminal.open(element);
  const view = attachTerminal(terminal, {
    sessionId,
    url: "/ws",
    onError: warn,
    onTypingLost: () => warn("Check the input line before continuing."),
  });
  return () => {
    view.detach();
    terminal.dispose();
  };
}
```

Call the returned function when removing the view. In React, [`GhosttyTerminal`](getting-started.md#react-and-pty-sessions)
handles this lifecycle. Both clients speak the [VT.js session protocol](../packages/ghostty-vt-js/src/protocol/index.ts).
They cannot connect directly to [ttyd's `/ws` endpoint](https://github.com/tsl0922/ttyd/blob/1.7.7/html/src/components/terminal/xterm/index.ts#L224-L269).

If you only want a different browser terminal, [ttyd's `-I` option](https://github.com/tsl0922/ttyd/blob/1.7.7/README.md#usage)
accepts a custom page. We connected a VT.js browser terminal to writable ttyd with a small
adapter and verified output, a cursor reply, application cursor keys and resize. That path keeps
ttyd's process lifetime and input rules. You still need to implement login, flow control
and reconnect behavior for the custom page.

### 4. Check what reaches the agent

Start [command tracking](getting-started.md#follow-a-known-command) before the shell reports
a command start. Read the ID from the history. A keystroke acknowledgement cannot tell you
which command it started.

In a separate check, a Bash script printed `OUTCOME=7` and emitted OSC 133 command markers
and an OSC 7501 permission request. Direct ttyd carried all three. When we ran the script
inside tmux with an empty configuration, the outer client saw only the text.
If you need those events, observe the original shell stream or verify forwarding in your
configuration. A permission request is untrusted input. Your application decides what to allow.

## Try the checks

We checked these behaviors on macOS with Bash, ttyd 1.7.7, tmux 3.6a, VT.js 1.19.1,
Bun 1.5.0 and Chrome 159. The counter test used browser WebSockets for ttyd and
`SessionViewer` with in-memory JSON delivery for VT.js. We also ran the two examples
above together over a WebSocket with a real Bash PTY.

- [Run a PTY without a browser](../README.md#run-a-process-without-a-browser) and
  [check the cursor reply](getting-started.md#run-a-terminal-without-a-browser).
- [Try a session handoff](https://gkoreli.github.io/ghostty-vt-js/#sessions) and
  [follow a command after the screen clears](../README.md#read-a-screen-from-code).
- [Exercise reconnects and lost typing](../scripts/check-sessions.mjs) with the
  browser clients by running `bun scripts/check-sessions.mjs` from a [development checkout](development.md).
