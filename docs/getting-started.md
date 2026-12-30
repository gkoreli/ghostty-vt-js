# Getting started

[← Project overview](../README.md) · [Development](development.md) · [Performance design](performance.md)

## Install

```bash
bun add @gkoreli/ghostty-vt-js
```

This guide describes `main`. If something in it isn't on npm yet, [the changelog](../packages/ghostty-vt-js/CHANGELOG.md) lists it under Unreleased.

Browser rendering requires WebAssembly and Canvas. The default `renderer: "auto"` tries
WebGL2 first and falls back to Canvas 2D if the context is unavailable or lost.
Use `renderer: "canvas"` to select Canvas explicitly. Server and headless entry points
target Node.js 22+ or Bun 1.4.2+. The React adapter requires React 18+.

Since 1.19.0, large alphabets can span several WebGL2 draws.
If a single glyph exceeds a texture page or glyph storage becomes unavailable,
the pane tries again once. After a second failure `auto` keeps the session open on Canvas.
With `renderer: "gpu"`, listen to `onRendererFailure` for `glyph-storage` or
`context-loss-timeout`. The host can then offer to remount the pane on Canvas.

## Browser quickstart

First, serve the included WASM from your application's static directory. For an application that serves `public/` at its root:

```bash
mkdir -p public
cp node_modules/@gkoreli/ghostty-vt-js/wasm/ghostty-vt.wasm public/ghostty-vt.wasm
```

The default fetch URL is `/ghostty-vt.wasm`. For a different location, call `setGhosttyWasmUrl("/assets/ghostty-vt.wasm")` before `init()`. Use the WASM shipped with the same package version; arbitrary upstream binaries may have an incompatible ABI. The artifact is also exposed through the `@gkoreli/ghostty-vt-js/wasm` package export for asset-aware tooling.

Serve the URL with `Content-Type: application/wasm` to enable streaming compilation. If your server or
CDN negotiates Brotli, return `Content-Encoding: br` and `Vary: Accept-Encoding` for the compressed
representation and keep the same URL. Browsers decode it automatically. Keep an uncompressed fallback.
See [the Bun example](../packages/ghostty-vt-js/demo/wasm-response.ts) and [the transfer measurements](performance.md#size-and-start-up).

Give the terminal an explicitly sized host:

```html
<div id="terminal" style="height: 420px; width: 100%"></div>
```

Then initialize and write terminal output:

```ts
import { init, Terminal } from "@gkoreli/ghostty-vt-js";

await init();
const terminal = new Terminal({ fontSize: 14, renderer: "auto" });

// Standalone mode: accept the grid measured from the host.
terminal.onProposal((grid) => terminal.applyGeometry(grid));
terminal.open(document.querySelector<HTMLElement>("#terminal")!);
terminal.applyGeometry(terminal.proposal);
terminal.write("\x1b[1;32mHello from Ghostty VT.\x1b[0m\r\n");
terminal.focus();

// On view teardown: terminal.dispose();
```

`write()` queues output in order. You can reuse or transfer a byte array as soon as `write()` or `restore()` returns. The write callback runs after the chunk is parsed. `onData` emits keyboard input and engine-generated terminal responses; route both toward the process.

The browser buffer's visible rows come from a frame snapshot. A read of
`terminal.buffer.active.getLine()` in a write callback can still return the
previous frame. For an overlay, subscribe to `onRender` and inspect the rows
in the event's range. Output that does not change a visible row may need no
draw. For an agent that must read the parsed state without waiting for a frame,
use [the headless entry](#headless-terminal).

### Load a terminal on demand

Version 1.20.0 adds `/init`, `isInitialized()` and support for a compiled module.
If every visit opens a terminal, keep the single root import above. If a terminal
is optional, dynamically import the whole terminal feature on first use. This
avoids fetching the engine on visits that never open the feature.

When a pane is likely to open, you can start fetching the engine earlier while
leaving the renderer in a later chunk. Enable code splitting in your bundler.

```ts
import { init } from "@gkoreli/ghostty-vt-js/init";

export function warmTerminal() {
  return init();
}

export async function openTerminal(host: HTMLElement) {
  const [{ Terminal }] = await Promise.all([
    import("@gkoreli/ghostty-vt-js"),
    init(),
  ]);
  const terminal = new Terminal();
  terminal.open(host);
  return terminal;
}
```

Call `warmTerminal()` when you anticipate the interaction. Handle a rejected
promise at the call site. Opening the pane joins the same initialization or
retries a failed one. Dispose the returned terminal on teardown. The [download
study](benchmarks/browser-downloads.md) separates the initial scripts from the
bytes needed to open the terminal.

If your code has already imported the renderer, `isInitialized()` lets you
open a preloaded pane in the same call. A pending or failed load returns
`false`. The check starts no work. Call `init()` to start, join or retry the load.

```ts
import { init, isInitialized, Terminal } from "@gkoreli/ghostty-vt-js";

export async function mountPane(host: HTMLElement) {
  if (!isInitialized()) await init();
  const terminal = new Terminal();
  terminal.open(host);
  return terminal;
}
```

The root, `/init` and `/canvas` report the same state within one loaded copy
of the package. A separate worker, a headless engine or a terminal constructed
with its own `ghostty` instance has independent state.

#### Reuse a compiled engine

If a browser page also runs a [headless terminal](#headless-terminal), pass its
compiled module to the browser before any component starts initialization.

```ts
import { init, Terminal } from "@gkoreli/ghostty-vt-js";
import { loadEngine } from "@gkoreli/ghostty-vt-js/headless";

const engine = await loadEngine("/ghostty-vt.wasm");
await init(engine.module);
const mirror = engine.createTerminal({ columns: 80, rows: 24 });
const viewer = new Terminal({ cols: 80, rows: 24 });
```

The two terminals share compiled code. They keep separate state, memory and
callbacks. Dispose both when finished. Passing a different module after loading
starts rejects that call. Calling `init()` with no argument joins the existing
initialization, including from `/canvas`, React and the migration adapter.

#### Cache the engine across JavaScript updates

Use the package's `/wasm` asset export with a bundler that emits a file URL.
Configure the URL before calling `init()`. Choose the import for your bundler.

```ts
// Vite application
import url from "@gkoreli/ghostty-vt-js/wasm?url";
```

```ts
// Bun.build
import url from "@gkoreli/ghostty-vt-js/wasm" with { type: "file" };
```

```ts
import { init, setGhosttyWasmUrl } from "@gkoreli/ghostty-vt-js/init";

setGhosttyWasmUrl(url);
await init();
```

TypeScript projects using Vite can include `vite/client`. For Bun’s file
loader, declare the URL type in an application `assets.d.ts` file if your
tooling does not already supply it. Other loaders can return a compiled module
instead, so the SDK leaves this asset type to the application.

```ts
declare module "@gkoreli/ghostty-vt-js/wasm" {
  const url: string;
  export default url;
}
```

Check the [Vite asset output](https://vite.dev/guide/assets.html#explicit-url-imports)
or [Bun file loader](https://bun.com/docs/bundler/loaders#file) for your deployment
base path. Serve one separate file with a content hash in its URL. Keep that URL
stable while the engine bytes stay the same. A versioned URL can use
[`Cache-Control: public, max-age=31536000, immutable`](https://www.rfc-editor.org/rfc/rfc8246).
Keep the ordinary `/ghostty-vt.wasm` URL revalidatable. If a preload link is used,
its URL and credential mode must match the fetch.

### Stream several visible panes

**Since 1.19.0**, a dashboard can ask WebGL2 to draw through
an `OffscreenCanvas`. Use the package root and set the option when you
create each terminal. It also works on a pane that takes keyboard input.

For a dashboard with one interactive shell and several panes following
logs, start with the default surface on the shell. Try the option on
the log panes. The [seven-pane experiment](benchmarks/webgl2-panes/README.md#when-to-use-offscreencanvas)
measures that layout separately. If the page continuously requests
animation frames, also [try the option on the active pane alone](benchmarks/webgl2-panes/results.md#how-did-each-layout-compare-with-the-other-libraries).
That layout gave the earliest answers in the test with a continuous
animation callback. If a log updates several times between frames,
[check how current its images are and what they cost](benchmarks/webgl2-panes/results.md#how-does-the-update-rate-affect-the-result).
The renderer can revise a frame once at the same document time.

```ts
const terminal = new Terminal({ offscreenCanvas: true });
terminal.open(host);
const active = terminal.renderer?.offscreenCanvas !== undefined;
```

The same thread still parses and draws. After the queued writes and their
completion callbacks, ordinary output can submit a frame in a microtask.
Repeated updates can share a frame. The browser updates the visible element
separately. Keep using `onRender` for the submitted rows. The first screenshot
can still show the previous image, particularly in WebKit.

The default is `false`. Keep it if you need the ordinary window animation
schedule or read the WebGL context from the HTML canvas. After transfer,
`renderer.getCanvas()` returns a layout placeholder. The renderer owns the
backing surface, its dimensions and its context. If transfer or offscreen
WebGL2 acquisition fails, the terminal tries ordinary WebGL2 and then
Canvas 2D. Canvas 2D ignores this option.

### Omit WebGL when Canvas 2D is the only backend

An application that always uses Canvas can replace its import and keep the same initialization and terminal methods.

```ts
import { init, Terminal } from "@gkoreli/ghostty-vt-js/canvas";
```

The fixed entry accepts `renderer: "canvas"` or no renderer option. It excludes the GPU implementation
from the dependency graph and shares initialization with the native root. Keep the root if you want
automatic GPU selection or runtime renderer choices. Both entry points use the same signed WASM asset.

### Search as you type

```ts
terminal.onSearchResults(({ total, index, complete }) => {
  const count = index === null ? String(total) : `${index + 1} of ${total}`;
  counter.textContent = complete ? count : count + "…";
});
field.addEventListener("input", () => terminal.search(field.value));
older.addEventListener("click", () => terminal.findNext());
newer.addEventListener("click", () => terminal.findPrevious());
```

`search(needle)` marks all visible occurrences and searches history in small steps while the display is active.
The count can grow. `complete` means caught up with the latest output. New output updates the results.
Navigation steps through the available matches, starting at the newest for `findNext()`. It leaves any text
selection in place for copying. Use `clearSearch()` or an empty needle to remove the highlights.

If you need to finish synchronously and select a match for copying, pass the needle to `findNext(needle)`
or `findPrevious(needle)`. Choose colors with the theme's `searchBackground`, `searchForeground`,
`searchSelectedBackground` and `searchSelectedForeground`. Text selection takes priority over the active
match. Try the [playground](https://gkoreli.github.io/ghostty-vt-js/playground.html) with Enter, Shift+Enter and Escape.
See the [matching rules and engine limitations](#search-without-a-browser).

### Limit scrollback memory

A wide grid can take several times as much space as a narrow one for the same short log lines.
Give each terminal a budget when you open it, especially if you keep many panes running.

```ts
const terminal = new Terminal({ scrollback: 10_000, scrollbackBytes: 4 * 1024 * 1024 });
terminal.open(host);
terminal.options.scrollbackBytes = 1024 * 1024; // Reduce history while the pane is idle.
terminal.options.scrollbackBytes = Infinity;    // Keep the row target alone for future output.
```

`scrollback` counts physical rows. Browser and headless terminals default to 10,000. `scrollbackBytes`
accepts an integer from 0 through 4,294,967,294 or `Infinity` (the default). The first limit reached
wins. **Zero on either option disables history.** Lowering the budget can permanently discard rows.
The browser applies a change in order with writes. Raising it preserves only what remains.

Ghostty prunes whole pages and always makes room for the active screen. The SDK allows extra
rows for one eviction at the current width. A byte budget can still cut history below the row target. A small positive budget can
still retain history. Check `terminal.buffer.active.baseY` or `headless.screen().history` for the actual
depth. WebAssembly can reuse freed space while its allocated capacity stays the same.
See the [measurements at two widths](performance.md#scrollback-memory).

Call `terminal.memoryUsage()` on a headless terminal, an open browser terminal or a session host
to sample the engine pages and images that belong to that terminal. In a browser, wait for the
write callback to include queued output. Each read scans the pages, so sample between bursts.

```ts
const { totalBytes, primary, alternate } = terminal.memoryUsage();
console.log(totalBytes, primary.pages, alternate.pages);
```

`totalBytes` adds resident pages and images on both screens. Compressed bytes already count
toward resident pages. Reserved pages can include spare capacity. JavaScript, drawing surfaces,
allocator overhead and the rest of the process are outside this figure.

- Headless terminals accept the same options. Call `headless.setScrollbackBytes(bytes)` to change the budget.
  A reset or snapshot restore keeps the receiving terminal's current budget. Decoding a snapshot can
  temporarily allocate its full history. `replay({ maxBytes })` controls the serialized replay separately.
- A session host keeps its own history for new viewers and recovery. Set `mirrorScrollback` (default 1,000 rows)
  and `mirrorScrollbackBytes`, or call `host.setMirrorScrollbackBytes(bytes)`. Each viewer controls its local copy.
- `createTerminalScreen` accepts `maxScrollbackBytes` alongside `maxScrollbackLines`. Give it a positive
  line target to enable history. It defaults to zero.

### Keep a pane mounted while hidden

Use `display: none` on the host or an ancestor, or collapse either host dimension to zero. The terminal
also suspends painting when the document is hidden. A pane that merely scrolls out of view keeps its renderer.
You can continue to write, resize and forward PTY replies. A collapsed host keeps its last measured proposal
or, before its first layout, the grid assigned to the terminal.

Write callbacks and `onWriteParsed` can run while hidden. Wait for `onRender` before reading the newly
painted viewport. The terminal recreates its surface on reveal, so avoid holding a reference to
`terminal.renderer` or its canvas across a visibility change. Call `dispose()` to close a pane permanently.

### Read wrapped lines

A four-column pane displaying `abcdef` has two physical rows. On `abcd`, native `isWrapped` is true
because text continues on the next row. On `ef`, native `isWrapContinuation` is true because the row
continues the previous one. A middle row can have both flags. To reconstruct text across rows, insert
a newline before each subsequent row only when `isWrapContinuation` is false. A line can fill the
last column and still end with an explicit newline.

### Map a text match to terminal cells

A browser can recognize file names or issue numbers with a regular expression. The match
offset counts UTF-16 code units. A terminal counts columns, so the two can diverge after a
wide character, a combining mark or an emoji. Read the text and its mapping together.

```ts
const line = terminal.lineText(row);
const match = line?.text.match(/issue-\d+/);
if (line && match?.index !== undefined) {
  const range = line.range(match.index, match.index + match[0].length);
  if (range) highlight(range);
}
```

`row` counts from the oldest retained row. A missing row returns `undefined`. The text includes
trailing spaces. Pass a nonempty half-open interval as for `slice(start, end)`. Invalid bounds
return `null`. The result is a zero-based `ScreenRange` with both ends included, ready for a
link provider. A match inside a grapheme covers its entire cell. Read again if the row changes.

### Resolve relative paths

Read `terminal.workingDirectory` when a link provider needs the current directory.
Browser and headless terminals return the raw string reported by the program, or
`""` if the program has reported none or cleared it. An OSC 7 report may look like
`file://build-host/work/a%20b`. OSC 9;9 and OSC 1337 can supply a bare path.
Keep the host when deciding where a file lives. A program can print an arbitrary
path, so check access in the application before opening it.

For browser notifications, use `onPwdChange`. A full terminal reset (RIS) clears
the title and directory, while a soft reset (DECSTR) retains them. Calling
`reset()` starts a fresh stream. Read the property again after a reset or restore.

Capture the directory and `lineText(row)` before the first `await` in a provider.
Hover and click share a pending lookup. Explicit hyperlinks and recognized URLs
take precedence. A late answer cannot populate a replaced row. The application
still owns any filesystem request and its cancellation. See [link activation](adr/054-link-activation.md).

### Connect raw terminal bytes

For an existing backend that sends terminal bytes over WebSocket, wire the already-created `terminal` when the socket opens:

```ts
const socket = new WebSocket("wss://your-host.example/terminal");
socket.binaryType = "arraybuffer";
let input: { dispose(): void } | undefined;

socket.addEventListener("open", () => {
  input = terminal.onData((data) => socket.send(data));
});
socket.addEventListener("message", ({ data }) => {
  terminal.write(typeof data === "string" ? data : new Uint8Array(data));
});
socket.addEventListener("close", () => input?.dispose());

function dispose() {
  input?.dispose();
  socket.close();
  terminal.dispose();
}
```

This example transports raw output only. Don't add a reconnect to it as it stands: keys typed in between would be lost and the rest sent, so the program could get a command nobody typed. Your backend must also receive size changes using its own protocol. For synchronized PTY geometry and reconnect handling, use the React/session integration below instead. Its WebSocket frames are JSON protocol messages, not raw terminal bytes.

## Run a terminal without a browser

A program can ask its terminal a question and wait for an answer. For example, after printing `abc`, it can write `ESC [ 6 n` to ask for the cursor position. It expects the terminal to send `ESC [ 1 ; 4 R` back through the pseudoterminal (PTY). An ordinary output log has no way to answer.

Try the [Bash example](../packages/ghostty-vt-js/demo/no-viewers.ts) on macOS or Linux with Bun, Bash and a checkout of this repository. Run this from the repository root after `bun install`.

```bash
bun packages/ghostty-vt-js/demo/no-viewers.ts
# Row 1, column 4. No browser connected.
```

1. Bun starts Bash in a PTY. The output callback passes the bytes directly to `host.ingest()`.
2. Ghostty updates the host's screen and produces the cursor reply. The host waits until parsing returns before writing the reply to the PTY.
3. Bash checks the actual bytes it read and exits. A wrong reply or a three-second timeout fails the example.
4. The host waits for both the process status and the PTY reader's clean end of output.

### Let a browser join later

Keep the process and its `TerminalSessionHost` together in your application. Look up the authorized session on each connection. Pass the client's frames to `host.handle(client, frame)` and call `host.detach(client)` on disconnect. Keep feeding output to `host.ingest()` while the viewer is away.

A new viewer proposes a grid size and identifies its engine version. The host decides the grid, sends a snapshot or VT replay, then forwards live output in order. The React adapter calls `onAttach` after it applies the restored screen. At that point a caller can read `terminal.buffer.active` from the terminal supplied by `onTerminal`.

Call `host.notifyExit(code)` once the process exits. The first exit wins. You can still pass trailing
output to `host.ingest` and attach a viewer to inspect the screen and exit code. The host stops
forwarding input, replies, size changes, signals and flow control to the PTY. Call `host.endOutput()`
after the last successful read to [signal output completion](#wait-for-output-to-drain).
Call `host.dispose()` once you have finished with the mirror. Your application owns process termination.

If a client's `send` throws synchronously, the host detaches that connection and continues delivering
frames to its peers. Supply `onClientError(client, error)` when creating the host to close the failed
transport or record the failure. It runs in a microtask. For asynchronous transport failures, call
`host.detach(client)` from the transport's own error or close handler.

## React and PTY sessions

Give the component its own dimensions through `style` or `className`. A percentage height needs a parent with a definite height.

```tsx
import { GhosttyTerminal } from "@gkoreli/ghostty-vt-js/react";

export function Shell() {
  return (
    <div style={{ height: 480, width: "100%" }}>
      <GhosttyTerminal
        style={{ width: "100%", height: "100%" }}
        sessionId="my-session"
        url="/ws"
        options={{ fontSize: 14 }}
        onExit={(code) => console.log("Process exited:", code)}
        onError={(message) => console.error(message)}
      />
    </div>
  );
}
```

To reach the terminal the component made (its selection, search and scrolling), pass `onTerminal`. It receives the
terminal once it is open and `undefined` before it goes. A bar beside a finished selection:

```tsx
<GhosttyTerminal
  style={{ width: "100%", height: 480 }}
  sessionId="my-session"
  url="/ws"
  onTerminal={(terminal) => {
    terminal?.onSelectionEnd(() => {
      const end = terminal.getSelectionPosition()?.end;
      const cell = end && terminal.cellClientRect(end.x, end.y);
      if (cell) showBar(terminal.getSelection(), cell.left + cell.width, cell.top);
    });
  }}
/>
```

Serve WASM as described above. The component handles initialization, socket lifecycle, reconnect attempts, geometry proposals/decisions, and teardown. The `/ws` endpoint must implement the package's `TerminalClientFrame`/`TerminalServerFrame` protocol.

Changes to the theme, font, cursor and `scrollbackBytes` in the `options` prop reach the open terminal without another attach. Set `renderer`, `padding` and the `scrollback` row target when creating the terminal.

If the connection drops, the component reconnects and resumes typing after the last sequence the PTY adapter accepted.
It discards pending typing if control changed hands, it waited more than 30 seconds, the session is gone or a write
has an uncertain outcome. `onError` reports the loss after `onAttach` on reconnect, or immediately on live revocation.
If the server lost some output, the component connects again for the right screen, and `onClose` reports code 1006.

On the server, `TerminalSessionHost.create({ sessionId, pty, initialGeometry })` takes a PTY supplied by your application. Feed process output into `host.ingest(data)` and client frames into `host.handle(client, frame)`. The host owns PTY resizing and maintains a headless screen mirror. New clients receive reconstructed screen content and styling.

#### Connect a PTY

For a PTY that accepts bytes, supply a single `writeBytes` method. It receives a `Uint8Array` for
local input, viewer input and terminal replies. This example uses a Bun process with a terminal.

```ts
import { TerminalSessionHost, type BytePtyHandle } from "@gkoreli/ghostty-vt-js/server";

const terminal = proc.terminal!;
const pty: BytePtyHandle = {
  writeBytes(bytes) {
    if (terminal.closed || terminal.write(bytes) !== bytes.byteLength) throw new Error("Incomplete PTY write");
  },
  resize: ({ cols, rows }) => terminal.resize(cols, rows),
  kill: () => proc.kill(),
};
const host = await TerminalSessionHost.create({ sessionId, pty, initialGeometry });
```

For a UTF-8 text writer, use `PtyHandle` with `write(data: string)`. The adapter must encode the
string as UTF-8 unchanged. The host checks each packet as a whole. Two legacy mouse coordinates
can form a valid UTF-8 sequence together, while a single byte such as `0x8f` cannot. In the latter
case, the host writes nothing. Local input returns `unsupported` and a remote sender gets an error.
Keep both ends up to date so viewers preserve the `binary` flag on raw mouse packets.

Existing adapters with both methods keep receiving viewer text and mirror replies through `write`,
and local input and raw mouse reports through `writeBytes`. Supply `TerminalSessionHostOptions<BytePtyHandle>`
when explicitly typing options for a byte-only adapter. The default type keeps the text writer required.

Either method must accept the entire input synchronously, for example by queuing it. A normal return lets
the host acknowledge acceptance. It cannot tell whether the process has read the bytes or run a command.
If a numbered write throws, the host reports an error to that viewer, blocks its remaining typing and rethrows.
Close the failed connection and let the viewer reconnect. Retrying the write can send the same command twice.
The host does not await promises. The adapter owns failures after it accepts a write.

The host answers program queries once, even with no browser connected. Pass the same `theme` to the host and browser
for consistent color reports, and give the host a new one with `host.setTheme(theme)`. The React component negotiates who answers.

Pass each frame on as it is. A server that merges or leaves out frames must remove `position` and `inputApplied` from all of them, or the viewer takes the missing numbers for lost output.

#### Feed process output

Pass the PTY's `Uint8Array` directly to `host.ingest`. Node `Buffer` views work too. Keep using
strings if your adapter already supplies text. Both forms feed one terminal in call order.

```ts
host.ingest("output ");
host.ingest(Uint8Array.of(0xf0, 0x9f)); // first half of 💡
host.ingest(Uint8Array.of(0x92, 0xa1)); // now the terminal can display it
```

You can reuse or transfer the buffer after the call. Ghostty handles split UTF-8 characters and
escape sequences. A nonempty string contributes its own UTF-8 bytes, so it cannot complete a
character that started in a byte chunk. Empty writes and `notifyExit` leave pending bytes alone.
Keep feeding trailing output until the PTY closes. See the [Bun adapter](../packages/ghostty-vt-js/demo/server.ts).

`attachTerminal` with a native `Terminal` and the React component negotiate byte delivery automatically.
The host can serve both types of viewer at once.

| Viewer | Live byte chunks | Join or skip halfway through a character |
| --- | --- | --- |
| Byte-capable | Original bytes in order | Matching-engine snapshot or VT byte replay includes the prefix. Live output supplies the remaining bytes. |
| Text-only | Streaming UTF-8 text | Text replay leaves out the prefix. The complete character arrives once in live text. |

Text-only clients can lose information on malformed UTF-8. For instance, they cannot distinguish
`0xff` from a real replacement character. To record every original byte, capture the PTY stream
before ingestion. A viewer that falls behind can skip to a later screen.

For a custom terminal, implement `showReplay(bytes, applied)` and accept `Uint8Array` as well
as text in `write`. Existing text-only terminals can leave `showReplay` out. When using
`SessionViewer` directly, request `canReceiveBytes: true` on attach. The wire stays JSON.
If `encoding === "base64"`, use `bytesFromWire` from `/protocol` on `output.data` or
`attached.replay` and apply the result as VT bytes. `attached.snapshot` still holds a
base64 engine snapshot. See [the protocol decision](adr/041-a-session-keeps-its-viewers-pace-and-size.md#byte-exact-process-output).

#### Send input from the session host

An agent or test can drive the program with no browser attached. Keep feeding output to
`host.ingest()`. Each `sendInput` call uses the modes the program has set so far. For example,
Up sends the normal or application cursor sequence depending on the program currently running.

```ts
import { parseKey } from "@gkoreli/ghostty-vt-js/headless";
import type { SessionInput } from "@gkoreli/ghostty-vt-js/server";

const input: SessionInput = parseKey("up");
const result = host.sendInput(input);
if (result.kind === "uncertain") {
  throw new Error("The program may already have received the key", { cause: result.cause });
}
```

`SessionInput` accepts every [`TerminalInput`](#send-input) and a `PasteInput`. Choose one action per call.

| Action | What the host does |
| --- | --- |
| `host.sendInput(parseKey("ctrl+c"))` | Uses the current keyboard protocol. |
| `host.sendInput({ type: "paste", text: "hello" })` | Applies paste protection and the program's bracketed paste mode. |
| `host.sendInput({ type: "mouse", action: "press", button: "left", x: 2, y: 3 })` | Reports the button at a zero-based cell on the live screen when tracking is enabled. |
| `host.sendInput({ type: "wheel", x: 2, y: 3, rows: -2 })` | Sends two steps up as mouse reports or alternate-screen cursor keys. Local history stays put. |
| `host.sendInput({ type: "focus", focused: true })` | Reports focus if the program requested it. |

Check `result.kind` on the returned `HostedInputResult` before sending the next action.
`accepted` means the PTY adapter took the bytes.
Use [the session's screen](#read-an-existing-session) or `host.until()` to observe what the program did.
If the adapter throws, `uncertain` carries its `cause`. Stop the sequence and inspect the session.
An automatic retry could run a command twice.

The other outcomes write nothing. `ignored` means the terminal produced no bytes. If a paste is
`refused`, ask the user to confirm the text. With their approval, call
`host.sendInput(paste, { allowUnsafe: true })`. The input value itself cannot grant permission.
`unsupported` means the report needs [a byte writer](#connect-a-pty).
`busy` means a synchronous callback is still running. `closed` means the process
exited or the host was disposed. The host never queues these actions for later.

Keep this method with the session owner. Local actions share one pointer and logical focus.
Your application decides who controls them. They leave viewer sizing and typing acknowledgements
alone. Continue to pass remote viewer frames through `host.handle(client, frame)` so watcher
restrictions and reconnects apply.

#### Hand off control

Use `host.grantControl()` for one uninterrupted turn at the terminal. A grant can span several
connections. Keep it on the server and bind it to a fresh `TerminalClient` for each authenticated
connection. Reuse the grant only while the same writer retains control.

```ts
import type { SessionControl, TerminalClient, TerminalServerFrame } from "@gkoreli/ghostty-vt-js/server";

function connect(send: (frame: TerminalServerFrame) => void, control: SessionControl | null): TerminalClient {
  return { send, control };
}

const turn = host.grantControl();
const client = connect(sendToBrowser, turn);
// On each message call host.handle(client, frame). On close call host.detach(client).
// A reconnect during this turn uses connect(sendToNewSocket, turn).

turn.revoke();
const task = host.grantControl();
const send = task.sendInput;
const result = send({ type: "paste", text: "hello" });
task.revoke();
// A delayed call to send now returns { kind: "revoked" }.
```

| Server choice | Effect |
| --- | --- |
| Same grant, new connection | The same viewer resumes at the last accepted key. |
| `turn.revoke()` | All its connected viewers keep watching. Input, resize proposals and kill requests stop counting. |
| Fresh grant, new connection | Start a fresh input sequence, even for a returning writer. Keys typed before the viewer learns of the grant are discarded. |
| `control: null` or `control: undefined` | Force a read-only view. An empty lookup cannot enable writing. |
| Omit `control` | Keep the original shared-input behavior. A client can still request `watch: true`. |

When pending typing is discarded, `attachTerminal` calls `onTypingLost` once. The viewer also
drops the rest of that typing run so a command's tail cannot arrive alone. Previously accepted
bytes can still reach the program. Revocation cannot recall them or stop a running command.

Each grant is independent. For exclusive control, revoke the old grant before issuing the next,
and assign every connection a grant or `null`. Keep `host.sendInput` with the owner. The application
authenticates users, authorizes viewing and control, handles takeovers and updates the UI.
Never take `client.control` from a message. Upgrade both endpoints for handoff.
`SessionViewer`, `attachTerminal` and the React component negotiate it automatically.
For custom clients, see [the protocol rules](adr/039-nothing-goes-missing-unnoticed.md#control-handoff).

#### Guard a delayed decision

The same writer can still own the terminal when the next question appears.
Capture a sender **before** reading the prompt. Keep the sender, the evidence
and the proposed action together on the server while you wait.

```ts
import { parseKey } from "@gkoreli/ghostty-vt-js/headless";
import type { SessionControl, TerminalSessionHost } from "@gkoreli/ghostty-vt-js/server";

async function confirmSelection(
  host: TerminalSessionHost,
  turn: SessionControl,
  approve: (prompt: string) => Promise<boolean>,
) {
  const send = host.guardInput(turn);
  const prompt = host.format();
  const action = parseKey("enter");
  if (!(await approve(prompt))) return "cancelled";
  return send(action).kind;
}
```

On `stale`, discard the answer. Read the current situation and ask again.
Another writer, a reply to a terminal query, a resize or even an identical
redraw can change what Enter would do. On `revoked`, the writer has lost
control. Both outcomes write nothing. The usual [input outcomes](#send-input-from-the-session-host)
still apply. Never retry an `uncertain` write automatically. The program may
already have received it. Use a fresh decision for each subsequent action.

`host.guardInput()` without an argument uses the host's own authority. Keep it
private. An explicit missing or foreign grant cannot fall back to the owner.
Keep ordinary immediate typing on `sendInput` or the viewer protocol.

If you drive the PTY yourself, use `const revision = terminal.captureRevision()`
before taking a headless screen. Read `revision.current` on the original
object at delivery. Destructuring or sending that boolean across a worker
boundary freezes an old answer. Keep the revision with the owner, track input
attempts and permissions there, then check all three immediately before writing.
Neither API can detect a change that the host never saw. See
[ADR-055](adr/055-terminal-revisions-and-guarded-input.md) for the limits.

#### Viewers that are too slow

You don't need to count bytes, watch `bufferedAmount` or drop output yourself. A viewer says how far its terminal is. One that is more than 2 seconds or about 1 MB behind gets no more output, and once it has caught up with what was already on its way, it gets the screen as it is then. So a flood of output can't fill the server's memory, Ctrl+C shows its effect at once, and no viewer waits for a slower one.

The viewer recovers only the [history the host keeps](#limit-scrollback-memory). Two options control whether a viewer skips output.

- `maxLagMs` is how late a viewer may be. `Infinity` sends everything to everyone, however long it takes.
- A `pty` with `pause()` and `resume()`, such as node-pty's, makes the program wait while every viewer has enough to do. With one viewer that keeps responding, nothing is skipped. One slow viewer among others doesn't hold up the program.

#### Viewers of different sizes

A program has one size. By default it is that of the viewer in use: the one that typed, attached or changed its size last. Another viewer shows the same grid. If its box is smaller, its view follows the cursor, and a click or a key there takes the size over.

`policy` chooses another rule: `"smallest"` fits every viewer, `"largest"` the largest, and `"manual"` leaves the size to you. A function decides itself, from the proposals in order of use, the latest last:

```ts
const host = await TerminalSessionHost.create({
  sessionId, pty, initialGeometry: { cols: 80, rows: 24 },
  // As the default, but never narrower than a full-screen program needs.
  policy: (proposals) => {
    const { cols, rows } = proposals.at(-1)!.viewport;
    return { cols: Math.max(cols, 80), rows };
  },
});
```

`host.setSizePolicy(policy)` changes it later, for a button such as "fit to my screen". Watchers never count.

An older host leaves replies to the browser. The 1.8.1 React client and custom clients that omit `canDeferQueries`
answer queries in the browser. While one such interactive client is attached, the host lets that client
answer and newer clients defer. By default, two older clients can still reply twice because their protocol sends
replies and keystrokes as identical input frames.

To prevent duplicate replies during an upgrade, pass `limitLegacyInteractiveClients: true` to
`TerminalSessionHost.create()`. A second interactive client without `canDeferQueries: true` receives an `error` frame
instead of attaching. It can retry after the first leaves. Watchers and clients that can defer replies do not count toward the limit.

**Compress large frames.** A viewer that joins gets the session's history in one frame. With 10,000 rows of real output that was 2.3 MB, and 0.35 MB compressed: 0.3 seconds instead of 1.9 on a 10 Mbit/s connection, for 17 to 37 ms of work on the server ([measured](performance.md#joining-over-a-network)). Browsers accept compression on their own. The server has to turn it on, and small frames are better left alone:

```ts
// Bun
Bun.serve({ websocket: { perMessageDeflate: true, message, open(ws) {
  client.send = (frame) => { const json = JSON.stringify(frame); ws.send(json, json.length > 1024); };
} } });

// Node.js, with the ws package
new WebSocketServer({ server, perMessageDeflate: { threshold: 1024 } });
```

Your application owns process creation, session lookup and retention, authentication, authorization, and resource limits. Keeping a session alive across reconnects requires retaining its host and PTY. A snapshot restores everything. A replay, which a client on another engine version gets, [leaves a few things out](#show-it-somewhere-else). The [Bun demo server](../packages/ghostty-vt-js/demo/server.ts) deliberately creates a fresh process per WebSocket and terminates it on disconnect.

### Without React

`attachTerminal` is what the component does for a session, without React. Give it an open terminal and an address:

```ts
import { init, Terminal } from "@gkoreli/ghostty-vt-js";
import { attachTerminal } from "@gkoreli/ghostty-vt-js/client";

await init();
const terminal = new Terminal();
terminal.open(document.getElementById("terminal")!);

const attachment = attachTerminal(terminal, {
  sessionId: "build",
  url: "/ws",
  onExit: (code) => notify(`The program ended with code ${code}.`),
  onError: notify,
  onTypingLost: () => notify("Some of what you typed may not have reached the program."),
});
```

It connects and reconnects, proposes the terminal's size and takes the host's, orders typing, notices lost output, and says how far the terminal is. `attachment.detach()` lets go of the session, which goes on. For a read-only view, pass `watch: true`, and `disableStdin: true` to the terminal.

- **A new ticket for each connection.** `url` can be a function, also an async one. It is called before every connection.
- **Your own transport.** Pass `transport` in place of `url`: a function that opens a connection, reports `open`, `frame` and `close`, and returns `send` and `close`. Use it to carry many sessions over one socket, to add your own messages, or to run a session in the page, as [the demo site](../packages/ghostty-vt-js/demo/landing.ts) does. `webSocketTransport(url, protocols)` is the one it has by default.
- **Your own terminal or loop.** `SessionViewer` in `/protocol` keeps the same rules with no terminal, socket or timer in it. Call `connect` for each connection, `receive` for each frame, and `applied` once your terminal has it. Apply a frame only when `receive` returns true.

A client in another language follows [the protocol's rules 6 through 9](../packages/ghostty-vt-js/src/protocol/index.ts).
Keep the same random `viewer` name across connections, number keys and pastes with `seq` from 1, and wait for `attached`
before sending. Within the same input scope, a numeric `inputApplied` lets you resend the remaining contiguous typing. A `null` on reconnect
means there is no safe position to resume, even if the session ID is unchanged. Discard the unconfirmed run,
tell the user and number fresh typing from 1. When `attached` has `confirmEvery`, send `applied` with the frame's
`position` for each `attached` and after each that many UTF-16 code units of `output.data`. Count base64
characters before decoding. A client that never sends it
gets everything. Without `viewer`, the host behaves as it did before 1.12.1.

### Change how it looks while it runs

Assign an option at any time:

```ts
terminal.options.theme = dark ? { background: "#1e1e2e" } : { background: "#eff1f5", foreground: "#4c4f69" };
terminal.options.fontSize = 16;
```

- **Theme.** The screen and its history change at once, except for colors the program chose itself. A program that asked to hear of it (mode 2031) is told when dark turns to light. In a session the host talks to the program, so call `host.setTheme` as well.
- **Transparency.** Give the background an alpha, such as `#1e1e2ecc` or `rgba(255, 255, 255, 0)`, and the page shows through. Only the default background does. Text and colors that the program sets stay solid. Give it the color that the page has there, since that is the color programs are told.
- **Web fonts.** Don't wait for them. When a font in `fontFamily` arrives later, the terminal measures and draws again.

## Headless terminal

A terminal without a screen to draw on. Write a program's output to it, and read what the program shows as data. It needs no browser and no static WASM route.

```ts
import { createHeadlessTerminal, parseKey } from "@gkoreli/ghostty-vt-js/headless";

const terminal = await createHeadlessTerminal({ columns: 120, rows: 40, scrollback: 10_000 });

terminal.onReply((bytes) => pty.write(bytes));   // answers to the program's questions, such as "where is the cursor?"
terminal.onEvent((event) => {
  if (event.type === "title") rename(event.title);
  if (event.type === "command") console.log(event.command.exitCode);
});
pty.onData((data) => terminal.write(data));

const { lines, cursor, title } = terminal.screen();
console.log(lines.map((line) => line.text).join("\n"));

pty.write(terminal.encode(parseKey("ctrl+c")));  // bytes, by the modes the program set
terminal.dispose();
```

`pty` and `rename` are yours. The terminal holds no process and sends nothing itself: `encode` and `paste` return bytes.

Headless reads and mutations are synchronous. Listeners run in order after the engine has returned and may use the terminal.
Each `onReply` listener owns its byte array. You can transfer it to a worker, retain it or write it to the PTY.
Doing so cannot detach another listener's bytes. A listener's own write adds its replies behind the ones
already waiting. See [reply ownership](adr/048-input-views-and-reply-delivery.md#one-owned-copy-per-recipient).

The browser `Terminal.write()` queues input. Its optional callback signals that the corresponding chunk
has finished parsing. Use `onRender` when you need the rows actually painted.

### Wait for a program

This example runs without a PTY. A simulated shell reports a failing command and immediately clears the display.
The wait keeps the matching result even if the screen has changed by the time the promise resolves.

```js
import { createHeadlessTerminal, until, commandEnded } from "@gkoreli/ghostty-vt-js/headless";

const terminal = await createHeadlessTerminal();
try {
  terminal.trackCommands({ sessionId: "build", epoch: "one", capacity: 10, maxOutputLength: 4096 });
  const next = until(terminal, commandEnded(), { timeout: 1000 });
  const mark = step => "\x1b]133;" + step + "\x07";
  terminal.write(mark("A") + "$ " + mark("B") + "test\r\n" + mark("C")
    + "FAIL a.test.ts\r\n" + mark("D;1") + "\x1b[2J\x1b[H");
  const { command, indexed } = await next;
  console.log(command.exitCode, indexed?.output);
  // 1 { kind: "text", text: "FAIL a.test.ts", complete: true }
} finally {
  terminal.dispose();
}
```

In a real session, feed PTY output into `terminal.write` and start the wait before sending input.
[Ghostty's shell integration](https://github.com/ghostty-org/ghostty/tree/main/src/shell-integration) emits OSC 133.
For a small experiment in a fresh interactive zsh, the following hooks report command boundaries.
The first end without a start is ignored.

```zsh
preexec() { printf '\033]133;C\007' }
precmd() { printf '\033]133;D;%d\007' "$?" }
PROMPT=$'%{\e]133;A\a%}$ %{\e]133;B\a%}'
```

| Condition from `/headless` | What satisfies it |
| --- | --- |
| `commandEnded()` | The next paired OSC 133 end, including a failure or an unknown exit code. `indexed` is optional. |
| [`commandEnded(id)`](#follow-a-known-command) | The outcome of one tracked command or the reason its record is unavailable. |
| [`outputDrained()`](#wait-for-output-to-drain) | The owner called `endOutput()` for this stream, including before this wait began. |
| `programBlocked({ kind: "permission" })` | A new OSC 7501 blocked report. Filter by `id`, `kind`, both or neither. Read `terminal.programs` for existing reports. |
| `atPrompt()` | The visible cursor is at a marked prompt, including one already present. |
| `text("ready")` | The current visible text or a later view contains the text. Soft wraps join. Marked input and prompts are excluded by default. Without marks the terminal cannot distinguish echo. Use `{ in: "screen" }` to include all spans. |
| `quietFor(500)` | No nonempty writes for 500 ms. A quiet program may still be working. |
| `anyOf(commandEnded(), programBlocked())` | The first match, identified by `result.type`. |

Events arrive in order within each write. Screen conditions inspect the resulting view, so text erased in the same write can go unseen.
Pass `{ signal, timeout }` to cancel or set a deadline in milliseconds. The default is 30 seconds.
A `TerminalTimeoutError` carries the last `screen`, which may contain secrets. Process exit ends program
waits. The command index and output stream can still answer their own conditions.
Both a headless terminal and a session host accept `source.until(condition, options)`
and `until(source, condition, options)`. A session host accepts `host.trackCommands({ epoch, capacity, maxOutputLength })`.
The host supplies its own session ID. Retained results stay local to the observer.

Handle `program-status` and `notification` with `terminal.onEvent` or use the browser's `onProgramStatus` and
`onNotification`. A request never opens a desktop notification. Treat reports as untrusted plain text, label their
source and remove invisible formatting controls before showing them outside the terminal. Never authorize an action
based on a program's report alone.

For a standalone PTY call `terminal.endProgram()` on process exit. A session host does this through
`host.notifyExit(code)`. Pending work ends while completed records remain available. Disconnecting
a viewer leaves the process running. A change in width or height can invalidate a selection or an
output location on blank cells or on a hidden primary screen. The command ID survives.

A custom `now()` supplies finite milliseconds at command start and end. If the clock fails,
the write still finishes and listeners receive the shell steps and replies. The write then throws.
The SDK discards the untimed pair and interrupts any command already running in the index.

At OSC 133 C the SDK checks for text from the cursor through the bottom of the live screen.
If that area contains old text, the command result reports `unavailable` with reason `redrawn`.
At D a cursor above the last printed line does not by itself exclude that line. Check `output.kind`
first. For text, `complete: false` means only part of the rendered result is available. Even a
complete result describes the rendered cells. Record PTY bytes separately if you need a transcript.

### List recent command statuses

After `trackCommands`, use `history.recentStatuses(16)` for the last sixteen
retained commands in observation order, oldest first. A running command takes
the final slot. Each status contains `id`, `startedAt`, `endedAt`, `exitCode`
and `outcome`. A running command has `null` for both the end and exit code.
Keep the full ID for [later lookup](#follow-a-known-command). A saved status
stays as you read it, even when its command finishes or leaves the index.

The list omits shell text, error messages and output even if you enabled
their capture. Session and epoch labels still come from you. Use opaque IDs
when exposing them to other readers. Zero returns an empty list. A negative,
fractional or unsafe integer limit throws `RangeError`.

### Follow a known command

Call `trackCommands` before the shell reports a start. Save the ID from `history.running`
or a completed record. The same function works on a headless terminal or a session host.

```ts
import { commandEnded, type CommandId, type ObservableTerminal } from "@gkoreli/ghostty-vt-js/headless";

async function followCommand(source: ObservableTerminal, id: CommandId) {
  const result = await source.until(commandEnded(id));
  if (result.type === "command-unavailable") {
    return { id: result.id, reason: result.reason };
  }
  return result.indexed;
}
```

`until(source, commandEnded(id))` does the same thing. The ID includes the session,
the observation epoch and the command's ordinal. The host supplies its session ID.
Choose a fresh epoch when starting a new observation of the shell. A PTY acknowledgement
cannot tell you which command a keystroke started. Never guess the next ordinal.

| Command state | Result |
| --- | --- |
| Running | Wait for the index to publish this record. Even a later end that evicts it in the same write cannot change the result. |
| Finished and retained | Return the same frozen record as `history.get(id)` immediately, including after process exit. |
| Interrupted | Return `outcome: "interrupted"` with null `exitCode` and `endedAt`. A replacement start, a reset sequence (RIS) or process exit can interrupt a command. |
| End reported without status | Return `outcome: "unknown"` with an end time and a null exit code. |
| Evicted | Return `type: "command-unavailable"` with `reason: "evicted"` immediately. |

An `indexed-command` result carries the retained record in `indexed`. Check
`indexed.output.kind` separately. Output can be unavailable even for a known success.

Other unavailable reasons are `not-tracked`, `other-session`, `other-epoch` and `not-observed`
(an ordinal this index has never issued). Stopping tracking, calling `reset()`, successfully
restoring a snapshot or disposing the owner ends a pending ID wait with `not-tracked`.
Starting a wait on a disposed terminal rejects. An explicit `undefined` ID is an error.

Use `commandEnded()` without an ID for the next paired shell end. You can combine either
form with `anyOf()`. An unavailable ID is an immediate result. After process exit, a mixed
wait can still match a known ID or output completion. Timeout and cancellation reject the wait and
leave the command history intact.

### Wait for output to drain

`await host.until(outputDrained())` waits for the owner to call `host.endOutput()`. A headless
terminal supports the same pair of calls. The owner reports two independent events.

| Event | Session host | Headless terminal | Effect |
| --- | --- | --- | --- |
| Process exit | `host.notifyExit(code)` | `terminal.endProgram()` | Stop replies and active program work. The host also stops input. Trailing output can still arrive. |
| End of output | `host.endOutput()` | `terminal.endOutput()` | Seal the stream after its last write and report what the parser still holds. The process may still be running. |

For example, the process can exit while the PTY reader still has half a character to deliver.

```ts
import { outputDrained } from "@gkoreli/ghostty-vt-js/headless";

const finished = host.until(outputDrained());
host.ingest(Uint8Array.of(0xf0, 0x9f));
host.notifyExit(7);
host.ingest(Uint8Array.of(0x92, 0xa1));
host.endOutput();

const result = await finished;
// { type: "output-drained", continuation: "none" }
// The screen now shows 💡.
```

Call `endOutput()` only on clean end of file (EOF), after delivering all buffered output.
In the [Bun example](../packages/ghostty-vt-js/demo/no-viewers.ts), `terminal.exit` reports
the PTY reader's status and `proc.exited` supplies the process code. The PTY's `drain` callback
concerns writes **to** the program. On a read error, abort the wait with its `signal` and
handle the error in the adapter. A timeout or a quiet interval cannot establish EOF.

| `result.continuation` | State at EOF |
| --- | --- |
| `none` | The parser has no unfinished sequence. This makes no claim about earlier malformed input. |
| `utf8` | An incomplete UTF-8 character remains. Ending after `f0 9f` alone leaves the screen unchanged. |
| `control` | An unfinished VT control sequence remains, possibly including partial text. |
| `unavailable` | The engine could not retain the continuation, for example after a control string exceeded 64 KiB. |

Completion adds no replacement character or terminator. It describes the local terminal and
does not wait for remote viewers to render or acknowledge output. The same frozen result is
available to late callers. Repeating `endOutput()` is safe. Further writes to that stream
throw. A reset or successful restore starts a fresh headless stream. Replacement and disposal
reject pending drain waits. A failed restore leaves the stream intact.

In `anyOf(commandEnded(), outputDrained())`, process exit retires the first alternative while
the second can still finish. To require both the process status and the final output, wait for
both promises as in the Bun example.

### Read the screen

`screen()` returns plain, JSON-safe data. Each line has its `text`, whether it `wraps` into the next, and its `spans`: runs of text in one style, with the columns they cover. A color is a palette index or `#rrggbb`. For a grid, `cellsOf(line)` gives the cells.

- **Read `screen()` as often as you like.** Consecutive reads of the live view share one native frame. Each caller gets its own array, cursor and modes. After a write it reads the rows that changed. A line that says the same is the same object, so `line === before.lines[y]` finds what is new without comparing text.
- `textOf(screen)` joins rows where the terminal wrapped the text and keeps real line breaks, including blank rows. Import it from `/headless` to read a saved screen without starting another engine. It includes any visible prompt and input. For program output alone, use [command tracking](#wait-for-a-program).
- `screen({ scrollback: 200 })` puts up to 200 rows of history before the view. `top` says where the first line is among all the rows.
- `cursor` has the position, `shape`, `blinking`, `visible` and `atPrompt`. It is `null` when the view is scrolled away from it.
- `modes` says whether the program wants the mouse, focus changes and bracketed pastes.
- `format()` returns text. Choose `format({ format: "html" })` or `format({ format: "ansi" })` for styled output. `colors()` has the theme with the program's changes.
- `formatBytes({ scrollback: 200 })` takes the same options and returns an owned UTF-8 `Uint8Array`. Send it to a worker or write it to a file directly. Use `snapshot()` when the recipient needs to continue parsing the same stream.

### Read an existing session

A headless terminal and a `TerminalSessionHost` both implement `TerminalReader`. Pass either one to
the same code. The host reads its existing mirror. A local read attaches no viewer and sends
nothing to the process. After exit, trailing output stays readable until disposal.

```ts
import type { TerminalReader } from "@gkoreli/ghostty-vt-js/headless";

function latestError(reader: TerminalReader) {
  const [range] = reader.search("error");
  return range && reader.format({ range, unwrap: true });
}
```

The type describes the operations this function uses. Your application decides who may
read retained output. Keep the host on the server and return only what a caller may see.

### Follow a terminal without joining it

A dashboard can follow the current screen without opening a viewer, proposing geometry or
holding up the PTY for a delivery confirmation. A headless terminal and a session host both
implement `ObservableTerminal`. It adds two operations to [`TerminalReader`](#read-an-existing-session).

| What the caller needs | Operation |
| --- | --- |
| One read now | `source.screen()`, `source.format()` or another reader method |
| The latest view whenever the terminal advances | `source.observe({ signal })` |
| The first matching state or reported event | [`source.until(condition, options)`](#wait-for-a-program) |

```ts
import type { ObservableTerminal, Screen } from "@gkoreli/ghostty-vt-js/headless";

async function follow(
  source: ObservableTerminal,
  display: (screen: Screen, programEnded: boolean) => Promise<void>,
  signal: AbortSignal,
) {
  for await (const change of source.observe({ signal })) {
    const screen = source.screen();
    await display(screen, change.programEnded);
  }
}
```

The first pull yields the current revision, including for an idle terminal. Each later pull
waits for a newer revision or returns the latest one if the terminal already advanced.
Many writes during `display` cost one pending update. Each loop has its own pace.
The terminal never copies a screen for a notification. Use `source.format()` instead when you
only need text. Do expensive work off the terminal's JavaScript thread.

Each `TerminalChange` carries `revision`, `programEnded` and `outputDrained` in a frozen value.
A revision is local to one stream. It advances on nonempty writes, scrolling, resizing, theme or
history budget changes, program exit and output completion. A cursor can move while every row stays the same. A rewrite can also leave the
whole screen unchanged. Read the live view when the notification arrives. Keep the returned
`Screen` if you need that exact view after an `await`.

Use a separate `observe()` call for each consumer. Each iterator accepts one outstanding
`next()`. Leaving the loop, aborting the signal, or calling `dispose()` ends that observation.
Reset, successful restore and terminal disposal end all observations of the previous stream.
Process exit ends program waits and sets `programEnded` to true. The view stays observable
because the PTY can deliver trailing output. `endOutput()` sets `outputDrained`. Neither event
ends the loop. Break when both flags are true if you need the view after both events.

For a command completion or a permission request, start `until()` before sending input.
It follows ordered events even when the next passive read sees only a later state.

### Search without a browser

```ts
const hits = terminal.search("error");
const newest = hits[0];
if (newest) console.log(terminal.format({ range: newest, unwrap: true }));
```

Headless and session host `search(needle)` and browser `searchRanges(needle)` run synchronously over the active screen and its history. They return distinct `ScreenRange`
values, newest first. Rows count from the oldest retained row and both ends are inclusive. Read the text
before another write or resize changes what those coordinates mean. A common one-character query can
return a large array.

Ghostty's literal search joins soft wraps and ignores ASCII letter case. Browser `searchRanges`
leaves live highlighting, the find cursor and text selection alone. Completed searches combine
the full and live viewport scans to correct [page-boundary failures](upstream/libghostty-vt-1.1.0/README.md#search).
Counts during incremental search are provisional. A match omitted by both scans can still be missed.
An empty result alone cannot establish that a program never printed a message.

### Send input

For an existing PTY session, [send the action through its host](#send-input-from-the-session-host).
For a standalone headless terminal, write the returned bytes to the program yourself.

`encode` takes a key, a mouse or wheel event in cells, or a change of focus. The result is empty when the program did not ask to hear of it.

```ts
terminal.encode(parseKey("shift+tab"));
terminal.encode({ type: "key", code: "KeyA", text: "a" });
terminal.encode({ type: "mouse", action: "press", button: "left", x: 10, y: 3 });
terminal.encode({ type: "wheel", x: 10, y: 3, rows: -3 }); // three steps up over this cell
terminal.encode({ type: "focus", focused: true });
```

For a wheel event, `x` and `y` are zero-based cell integers. A target outside the grid sends nothing.
Positive `rows` move down and positive `columns`
move right. Each defaults to zero and accepts a whole number from −65,535 to 65,535. Send the returned bytes
once. The terminal chooses mouse reports or alternate-screen cursor keys from the program's modes. If the wheel
belongs to local history, `encode` returns no bytes. To read earlier output yourself, use `terminal.scroll(-3)`.

Browser terminals do this automatically. One wheel event can produce several reports in one `onPtyData`
callback, vertical first. Forward the entire payload in order. Each new event uses the current pointer,
modifiers and terminal modes.

`paste(text)` returns `null` when the text could run commands by itself. Ask the person, then pass `{ allowUnsafe: true }`.

### Create terminals without waiting

Compiling the engine is the slow part, and happens once. After that a terminal takes under a millisecond.

```ts
import { loadEngine } from "@gkoreli/ghostty-vt-js/headless";

const engine = await loadEngine();
const terminal = engine.createTerminal({ columns: 80, rows: 24 });   // no await
```

A program that cannot wait at all compiles the bytes on the spot:

```ts
import { readFileSync } from "node:fs";
import { Engine } from "@gkoreli/ghostty-vt-js/headless";

const wasm = new URL(import.meta.resolve("@gkoreli/ghostty-vt-js/wasm"));
const engine = new Engine(readFileSync(wasm));
```

A TypeScript project without the DOM library needs `skipLibCheck`, since `WebAssembly` is typed there.

`loadEngine()` finds the module in Node, Bun, Deno and on pages that load modules unbundled. In a bundle, name it: `loadEngine(url)` with the URL your bundler gives for `@gkoreli/ghostty-vt-js/wasm`, or the compiled module itself on Cloudflare Workers.

### Show it somewhere else

| | `snapshot()` | `replay()` and `replayBytes()` |
|---|---|---|
| Is | Ghostty's own bytes | VT escape sequences as text or bytes |
| Restores on | The same `engineVersion`, with `restore(bytes)` | Any terminal of the same size, with a plain write |
| Carries | Both screens and parser state, including a split character | The active screen, history, modes, tab stops, cursor with its shape, title, directory and a retained sequence |

Use `replayBytes()` for a PTY that can split a UTF-8 character between reads. Write the result and
the following bytes directly. Decoding them separately can introduce replacement characters.
The session host exposes the same choice as `host.serializeBytes()` and `host.serialize()`.
To show a VT replay in the browser, call `terminal.showReplay(textOrBytes, onReady)`.
`terminal.showAttachment(bytes)` and `terminal.restore(bytes)` expect an engine snapshot.
`replay()` omits a partial character. If an unfinished control string exceeds 64 KiB, `snapshot()`
throws until the parser recovers. Both replays consume the rest of that string without displaying its payload.
A restored headless terminal can issue another snapshot before more input arrives.

Limit a replay by rows and UTF-8 bytes together. History gives way oldest first.

```ts
const data = terminal.replayBytes({ scrollback: 500, maxBytes: 256 * 1024 });
```

The visible screen always stays whole, even if it exceeds the byte allowance by itself.
For a hard transport limit, check the size of the completed message, including metadata
and any JSON escaping, before sending it. Each byte array can be transferred independently.
Repeated reads can reuse a small reconstruction until the next terminal operation.
[ADR-053](adr/053-terminal-replay-and-line-text.md) describes the lifetime and size checks.

### Only text or HTML

For output in, text out, there is a shorter way:

```ts
import {
  createTerminalScreen,
  OutputFormat,
} from "@gkoreli/ghostty-vt-js/terminal-screen-emulator";

const screen = await createTerminalScreen({ columns: 120, rows: 40 });
try {
  screen.write("\x1b[1;31mERROR\x1b[0m: connection refused\r\n");
  console.log(screen.render(OutputFormat.PlainText));
  const html = screen.render(OutputFormat.Html);
  const ansi = screen.render(OutputFormat.AnsiEscapes);
} finally {
  screen.dispose();
}
```

Both represent the screen rather than the original stream of process logs. This one's HTML names palette colors as CSS variables, `--vt-palette-0` to `--vt-palette-255`, which the page defines.

## Entry points

| Import suffix | Purpose | Runtime |
|---|---|---|
| Package root | Native terminal, input, selection, links, scrolling and WebGL2/Canvas rendering | Browser |
| `/browser-terminal` | Existing spelling for the same native module | Browser |
| `/init` | [Initialize the engine before importing a renderer](#load-a-terminal-on-demand) | Browser |
| `/canvas` | Native terminal with a fixed Canvas 2D backend | Browser |
| `/xterm` | Optional standalone compatibility subset for migration | Browser |
| `/headless` | Headless terminal: the screen as data, events, replies, input encoding, snapshots and replays | Any with WebAssembly |
| `/terminal-screen-emulator` | The headless terminal as text, HTML or ANSI output only | Node.js, Bun |
| `/react` | React component with WebSocket session handling | Browser, React 18+ |
| `/client` | [A terminal attached to a session](#without-react): connections, typing, size and pace, without React | Browser |
| `/server` | PTY session host, geometry arbitration, mirror state, screen replay | Node.js, Bun |
| `/protocol` | Session frames, `SessionViewer` for a client of your own, and geometry arbitration | Any |
| `/geometry` | Cell measurement and geometry model | Browser or test host |
| `/themes` | Optional terminal themes | Browser |
| `/wasm` | `ghostty-vt.wasm`, libghostty-vt's signed release module (`wasm/release.json` records which) | WebAssembly host |

Use the root for new browser applications. It shares the constructor, loader and types of `/browser-terminal`. The headless terminal, React, server code and the compatibility adapter are separate imports. A bundle of `/headless` has no drawing or DOM code in it.

## Forward terminal replies separately from user input

Choose one outbound subscription per connection. `onData` delivers each string. `onPtyData` adds the origin of the same string at the point where it was produced.

```ts
term.onPtyData(({ data, source, binary }) => {
  if (source === "reply") sendTerminalReply(data)
  else if (binary) sendViewerBytes(Uint8Array.from(data, c => c.charCodeAt(0)))
  else sendViewerInput(data, source)
})
```

A key sequence identical to a cursor report still has source `keyboard`. Paste bytes, including bracket markers, have source `paste`. Pointer reports and wheel keys use `mouse`. A legacy mouse packet carries `binary: true`. Its coordinate bytes can form a valid UTF-8 sequence by coincidence. Send each character as a single byte. Focus reports use `focus`. The host decides which viewer may send input. In a session where the host already answers queries, set `deferQueries` on the client as usual. A client-supplied source is never proof of authority.

### Mouse gestures in a browser

When a program tracks the mouse, hold **Shift before pressing** to select text locally. The program can
ask to receive shifted presses too (XTSHIFTESCAPE). Read-only viewers always select locally.

The press decides where the drag and release go. Changing Shift during a drag changes the reported
modifiers. Releasing over another terminal in the same document still ends the original drag.
A right-click sent to the program suppresses the browser menu. The keyboard menu stays available.
Ghostty chooses the wire format and which events to send. A cancelled selection stops without copying.

## Read logs with the keyboard

Set `disableStdin: true` for a read-only viewer and give the host a descriptive `aria-label`.
Tab and Shift+Tab move between the viewer and the surrounding page. Page Up and Page Down scroll
through history with one row of overlap, with or without Shift. A custom key handler still gets
first choice. Switch `terminal.options.disableStdin` off to send these keys to the program.

The read-only state and keyboard navigation do not expose the painted output as accessible text.
Provide a text view when users need screen-reader access to the logs.

When switching log sources, stop the old feed, call `terminal.reset()`, then write the new feed.
Reset runs in write order and starts with fresh normal and alternate screens, history and parser
state. It runs immediately when idle. Reapply any display sequences, such as hiding the cursor,
after reset. Use `terminal.clear()` to clear just the display and keep the same stream's history.

## Migrating a standalone xterm.js embed

Serve the same WASM asset as in the browser quickstart. For an embed using
[xterm.js addons](https://xtermjs.org/docs/guides/using-addons/), import both the terminal and the replacement
fit addon from the adapter.

```ts
import { FitAddon, Terminal } from "@gkoreli/ghostty-vt-js/xterm";

const terminal = new Terminal({ cols: 80, rows: 24, scrollback: 1000 });
const fit = new FitAddon();
terminal.loadAddon(fit);
terminal.onData(sendToProcess);
terminal.onBinary(data => sendBytes(Uint8Array.from(data, c => c.charCodeAt(0))));
terminal.onResize(({ cols, rows }) => resizeProcess(cols, rows));
try {
  await terminal.open(host);
  fit.fit();
  terminal.writeln("Connected");
} catch (error) {
  terminal.dispose();
  throw error;
}
```

- `open(host)` starts loading WASM and returns `terminal.ready`. Handle rejection to show an error or mount a fallback. Set `setGhosttyWasmUrl` before opening if needed. Multiple terminals share one load. Disposing a pending terminal rejects readiness with `AbortError`.
- Before readiness, up to 8,192 operations and 4 MiB of input can wait for mounting. Strings count as two bytes per UTF-16 code unit. Overflow throws synchronously. For bulk output, await readiness before starting the stream. A write callback still means parsed. It gives no guarantee about paint.
- Use `resize(cols, rows)` for a fixed grid. Both `terminal.fit()` and `fit.fit()` adopt the current native proposal once. `fit.proposeDimensions()` reads that proposal without resizing and returns `undefined` before mount. For a host-managed PTY, use the native proposal and decision API.
- `loadAddon` calls `activate(terminal)` immediately, even before opening. Dispose an addon early or let the terminal dispose the remaining addons in reverse order. Use addons written for this subset. The upstream `@xterm/addon-fit` depends on private renderer services.

### Supported xterm.js subset

The [adapter tests](../packages/ghostty-vt-js/test/xterm.test.ts) compare output, input, scrolling and addon
lifecycle with `@xterm/headless` 6. Browser operations use Ghostty's selection, paste and geometry.

| Area | Behavior |
| --- | --- |
| Output | `write` and `writeln` accept strings and UTF-8 bytes. `onWriteParsed` coalesces parsed writes per renderer frame or per write drain while hidden. Read `buffer.active` after readiness and use `onRender` for updated viewport rows. `onBell` and `onTitleChange` report engine effects. |
| Input | `focus`, `blur`, `input` and `paste` are available. Both forms of `input(data, wasUserInput)` send data to `onData`. The default `true` clears selection and returns to live output. `disableStdin` suppresses both input channels, including replies. `onBinary` carries fixed-width mouse packets. SGR mouse and keyboard events use `onData`. For separate reply routing use native `onPtyData`. |
| Paste | `paste` follows Ghostty's paste protection and bracketed paste mode. Wait for a mode-setting write's callback before pasting. Use the native `allowUnsafePaste` option for a consent prompt. |
| Selection | `select`, `selectLines`, `selectAll`, `getSelection`, `getSelectionPosition`, `hasSelection`, `clearSelection` and `onSelectionChange`. The end column is exclusive and can equal `cols`. Ghostty formats copied text. |
| Wrapped lines | `buffer.active.getLine(y)?.isWrapped` uses the [xterm.js convention](https://xtermjs.org/docs/api/terminal/interfaces/ibufferline/#iswrapped). It means the row continues from the previous one. The [native equivalent](#read-wrapped-lines) is `isWrapContinuation`. |
| Scroll | `scrollLines`, `scrollPages`, `scrollToTop`, `scrollToBottom`, `scrollToLine`. Pages overlap by one row. Row zero is the oldest retained row. Read `buffer.active.viewportY` for position. |

Constructor options include `cols` (80), `rows` (24), `scrollback` (1,000 rows, subject to whole-page eviction),
`fontFamily` (monospace), `fontSize` (15), `lineHeight` (1), `smoothScrollDuration` (0), `cursorStyle` (block),
`cursorBlink`, `theme`, `macOptionIsMeta`, `disableStdin` and `convertEol`. For line-oriented logs,
`convertEol: true` starts Ghostty in ANSI new line mode (20). A program can change this mode. Leave it off
for ordinary PTY output. The adapter still accepts `allowTransparency`, but it has no effect on the renderer.

Change `terminal.options.disableStdin` and `terminal.options.convertEol` before or after mounting.
Other runtime options and unsupported constructor keys throw on assignment. xterm CSS, parser handlers, screen-reader mode,
`onScroll`, serialization and private services are outside this contract. Native `clear()` retains history and
homes the cursor, so the adapter omits xterm's different `clear()` operation. A dependency alias cannot target
the `/xterm` subpath.

## Scope and compatibility

The library directly integrates Ghostty's VT stream, render state, key/mouse encoders, paste, selection, search, modes, and selected effects. The browser integration does not yet expose every upstream capability: clipboard reads (OSC 52 `?`) remain unwired, clipboard writes need the page's consent (`allowClipboardWrite`), and a paste that could run commands needs it too (`allowUnsafePaste`). Kitty inline graphics is in no WebAssembly build of libghostty-vt, because it needs an operating system's clock (`features.md` in Ghostty's libghostty-vt documentation). There is no equivalent to xterm.js's screen-reader mode today.

The API uses familiar `Terminal`, `write`, and `onData` concepts, but geometry is explicit and xterm.js addon compatibility is not guaranteed. Consult the [capability map](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/capabilities.md) and [comparison](https://github.com/gkoreli/ghostty-vt-js/blob/main/docs/comparison.md) before migrating an existing integration.
