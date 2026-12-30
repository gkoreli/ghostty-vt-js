# Architecture

## Keep the native API uncompromised

Design `@gkoreli/ghostty-vt-js` around what programs, people and session hosts need from a terminal.
The purpose of an optional `/xterm` entry is to reduce the cost of switching. Its supported subset
can grow independently. Native features can ship as soon as their own contracts are ready.

**Why this matters.** An adapter can discard information to satisfy a simpler interface. It cannot
reliably reconstruct information the runtime already threw away. A terminal reply and a keystroke
can contain identical bytes. A host may need to forward one while a pane is hidden and ignore the
other. Preserve the origin where the write is produced. A byte-only interface can still expose the
same data to existing callers.

**Review question** — Would we want this exact behavior if the xterm.js adapter disappeared tomorrow?

- If yes, describe the independent terminal use case and test it through the native API. A request
  discovered during migration can expose a real requirement, as the reply example shows.
- If only compatibility requires it, implement the translation in the adapter. A standalone `fit()`
  can accept a measured grid proposal. A hosted terminal must still let the session host decide
  the grid under [ADR-027](adr/027-terminal-geometry-session-authority.md).
- If faithful translation would break a native guarantee, document the limitation, reject unsupported
  requests explicitly and show the native alternative. Honor existing public contracts and SemVer.

Dependencies run from the adapter to the native API. Keep adapter code, types, runtime dependencies
and compatibility-only work out of native imports and execution. Test the native bundle separately
from compatibility tests so opting out has a measurable effect.

## Observation independence

**Observing a terminal must never change its behavior.** For the same initial state, PTY bytes,
input, geometry and application decisions, adding or removing a reader must preserve the program's
screen, history, cursor, modes, future behavior and reply bytes in order. Each reader owns its
scroll offset, selection, navigation and retained evidence. Sending a key, applying a size proposal or
changing a theme is an explicit action. A read must never imply one of those actions.

**Why this matters.** A tracked reference can affect how Ghostty reflows an erased continuation.
Two terminals with identical snapshot bytes returned different cursor reports to the same process
after resizing. A passive debugger could therefore change the behavior it was investigating.

**Only report what the terminal can establish.** A command keeps its identity even if its output
has scrolled away. Distinguish silence, a retained tail and an unavailable result. The insertion
cursor can move above output, and a row that survives a redraw can still belong to a previous
command. An agent acting on a false success or another command's text can compound that error.

**A failed observer must leave the process and other readers running.** A lost location can cost
a selection or a captured value. A throwing transport can cost its connection. Neither may swallow
the rest of a write, a peer's frame or a reply to the process. Only process exit closes the PTY
side of a live session. Trailing bytes can still change the mirror after exit.

| Review rule | Why it matters |
| --- | --- |
| Compare the next operation with and without a reader | A snapshot can omit latent state. Continue with a resize, another write and a query. |
| Give each fact one owner | An attached viewer observes the host's process. Its connection can end while the process runs. |
| Separate command identity, captured evidence and live coordinates | A cursor can move over rendered text. A retained result must never bind to a later occupant of the same row. |
| Keep reads independent of navigation | A search can return ranges without moving a user's selection, changing another search cursor or consuming paint damage. |
| Isolate subscribers | A recorder that transfers its reply bytes or throws must leave the PTY writer's delivery intact. Freeze shared data and copy mutable bytes. |
| Bound the lifetime and cost of observation | Unused capabilities should add no write-time history scan, and failed or cancelled observers must release their resources. |

**Review question** — If this reader had never attached, would the program receive exactly the same
bytes and behave the same on its next operation? [ADR-044](adr/044-observation-independence.md)
records the regressions, the scope of the tests and remaining upstream limitations.

## Canonical C ABI

`@gkoreli/ghostty-vt-js` runs libghostty-vt's latest stable release, the WebAssembly module Ghostty builds, signs and publishes with each `vt-X.Y.Z` tag, and maps its public C API directly into TypeScript. It does not patch Ghostty, build its own engine, or introduce a replacement WASM ABI ([ADR-029](adr/029-track-libghostty-vt-stable-releases.md)).

The mapping follows these rules:

- `wasm/release.json` names the release: its version, tag and commit, the file's URL, size and SHA-256, and the signing key. `mise run wasm:update` moves the module, the record and the `vendor/ghostty` pin together, after checking the signatures.
- `scripts/generate-abi.ts` writes `src/wasm/abi.ts` and `src/wasm/abi/` from the release's own manifest, `ghostty_type_json()`, and the headers at its tag: every exported function typed for WebAssembly, every enum, the integer `#define`s, every struct and union layout and size, every callback signature. Runtime code imports named layouts such as `GhosttyPointLayout` so bundlers can discard unrelated types. The release check compares each size and offset to the binary. Regenerate this file from the pin for every change.
- `src/wasm/` is the one kernel that knows WebAssembly: loading (each export checked against its generated parameter count, the major version against the bindings'), allocation, handles, results as errors named by `GhosttyResult`, sized structs and the output-buffer convention. Everything else reaches the module through it.
- `src/engine/vt` groups wrappers by the corresponding Ghostty headers; wrapper comments identify the C symbols they implement.

The ABI is stable within libghostty-vt 1.x, so a layout cannot move under a release. `test/release.test.mts` checks the committed module against its record and the generated ABI against the module's manifest.

[ADR-052](adr/052-browser-engine-delivery.md) separates validation from renderer creation.
The `/init` entry depends on the native signatures and the browser loader. It accepts a compiled
module from `loadEngine()` so a viewer and a session host can share compiled code while keeping
their native memory and effects independent.

## One terminal under every surface

```
domain ← wasm ← engine ← headless ← terminal-screen-emulator, server, browser-terminal
```

A module imports only from its own layer and those before it, which `test/headless-bundle.test.ts` checks.

- `src/domain/` has values and the pure rules over them: a screen, a command, a key, a color. It knows no engine.
- [NativeEngine](../packages/ghostty-vt-js/src/engine/instance.ts) creates the terminal handle, encoders and native screen state. A [display terminal](../packages/ghostty-vt-js/src/engine/ghostty.ts) extends this with paint and buffer access. The same factory serves creation and restore, so a headless terminal never acquires a display cache and a browser keeps its renderer across streams.
- [HeadlessTerminalCore](../packages/ghostty-vt-js/src/headless/core.ts) owns the engine terminal, its options, its callbacks and the order of writes, resets and restores. It needs no DOM or Node ([ADR-033](adr/033-headless-terminal-primitives.md)).
- [HeadlessTerminal](../packages/ghostty-vt-js/src/headless/terminal.ts) extends that same owner with a structured screen, input encoding and snapshot and replay production. It serves the session host and `/terminal-screen-emulator`. Browser builds use the core directly and draw its render state. Their imports can omit the structured screen reader and replay encoder ([ADR-045](adr/045-terminal-working-memory.md)).

Behavior that would be right without a screen belongs in the headless terminal, so every surface gets it.

## Effects and re-entrancy

Ghostty reports PTY writes, bell, title, working-directory changes, and other effects through C function pointers. JavaScript installs callbacks without `WebAssembly.Function` and without modifying Ghostty:

1. a small synthetic WASM module imports a JavaScript function with an explicit signature;
2. the module re-exports a typed WASM function;
3. that function is stored in Ghostty's indirect function table;
4. the table index is passed to the C API as the callback pointer.

Effects fire synchronously during parsing. Borrowed WASM memory is copied before dispatch, callbacks stay short, and callback slots are released before the terminal handle is freed.

The headless terminal keeps what callbacks report in an outbox and delivers it, in order, once the engine is done and before the call returns. A listener may therefore use the terminal, and its exceptions never cross the engine's frames. Only what the engine needs an answer to runs while it parses: the clipboard policy, and the size and color-scheme reports.

Browser output passes through a FIFO, time-sliced write queue. A standalone terminal reports query responses through `onPtyData` with `source: "reply"`. A host can forward a reply while ignoring keystrokes in a hidden pane. Forward one stream per connection. `onData` projects those same events to their data strings. In a session the host writes the mirror's replies to the PTY after broadcasting the corresponding output or resize. A synchronous response can safely produce more output then. A browser that defers replies still forwards user input, including the paste bytes Ghostty emits through the same `WRITE_PTY` callback.

### Program-initiated column changes

After a program enables DEC private mode 40, [DECCOLM](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/Terminal.zig#L4923-L4959) can change Ghostty's width to 80 or 132 columns during parsing. The host still owns the grid. At the end of each nonempty `write`, the binding reads the actual column count using the consumed input storage. On a mismatch it restores the host width before delivering effects, without issuing a second mode 2048 size report. A cursor query inside that write can describe the temporary grid. A query in the next write sees the host grid. Internal UTF-8 windows and command observation leave that boundary alone.

DECCOLM can also end synchronized output silently, even without a width change. Discard a stale capture when mode 2026 is off. [Ghostty reports only real transitions](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/stream_terminal.zig#L2105-L2115), so two hold starts in succession require capturing the newer completed frame. A hold begun after the width change still protects unfinished output.

## Memory and render state

[ADR-047](adr/047-queued-output-and-canvas.md) records how the browser queue owns its input until parsing finishes, how a drain shares native staging, and when an animation frame is ready to draw.

Each engine terminal owns its scalar scratch space and its input buffer. A render state owns one fixed-size frame header and lazily creates its row reader. Any call that can grow WebAssembly memory requires a fresh view or an identity and range check before reuse. [ADR-048](adr/048-input-views-and-reply-delivery.md) describes why the input extent stays fixed even when a callback resizes its source. The core copies each native reply before returning from the effect. It gives each listener independent bytes and reports a write only for input the parser accepted. The [working memory decision](adr/045-terminal-working-memory.md) explains the limits, who owns returned values and what `memoryUsage()` measures.

A frame starts with `beginFrame()` or the GPU's `updateInto()`. A synchronized output hold can supply an already captured frame. Renderers read its cursor, colors, cells and graphemes together. A successful paint acknowledges damage with `endFrame()` or `clearDirty()`.

Both renderers use [RowCellsReader](../packages/ghostty-vt-js/src/engine/vt/row-cells.ts) for a row's packed cells (`ROW_DATA_CELLS_RAW`). Canvas reuses one paint row. WebGL copies dirty rows into typed arrays. [ScreenLinesReader](../packages/ghostty-vt-js/src/engine/vt/screen-lines.ts) also reads row metadata and retains immutable spans for headless consumers. All three use the loaded module's bit positions and share the extra-codepoint reader. The ABI leaves the packed layout open to change ([ADR-029](adr/029-track-libghostty-vt-stable-releases.md), Decision 5).

A theme can change at any time. The engine keeps what the program chose apart from it, and a renderer that can't show a transparent background on its canvas says so and gets a new one ([ADR-042](adr/042-appearance-is-a-value.md)).

The browser entry defaults to `auto`, which tries WebGL2 first. Canvas 2D is the fallback and the only backend in `/canvas`. Both share keyboard handling, the write queue, PTY replies, frame scheduling and geometry. A cursor change can invalidate an image even when every row is clean. WebGL2 keeps glyph placements in a texture array owned by each surface. A failed copy rebuilds the rows from the current snapshot. A failed allocation leaves the damage pending for retry. See [ADR-050](adr/050-webgl2-streaming-panes.md).

Since 1.19.0, a WebGL2 terminal can opt into [OffscreenCanvas](adr/051-offscreen-webgl2.md). The same writer and renderer run on the main thread. The renderer can request a submission after an output drain in place of the normal window animation callback. The HTML element stays in the layout. Its backing surface owns the bitmap and the context. Both paths check synchronized output, update the snapshot and report the submitted rows in the same place.

## Geometry ownership

A terminal has one geometry owner. It measures cell metrics and the host content box, proposes a cell grid, and computes the canvas surface. Consumers size the host; the terminal owns only its internal subtree.

The canvas is absolutely positioned outside the measured layout flow. The geometry owner sizes it before context acquisition. `ResizeObserver` can immediately report that same content box. Only a changed measurement needs another layout on the next animation frame. A hidden or collapsed surface forgets its applied size so that reopening it always repaints.

For attached PTY sessions, clients propose geometry and the server decides. The host is the sole writer of PTY size. Multiple-client arbitration follows the same vocabulary as tmux: `latest`, `smallest`, `largest`, or `manual`, or a function of the proposals. By default it is the viewer in use, the one that typed, attached or changed its size last, that has the size. A viewer whose box is smaller than the grid follows the cursor ([ADR-041](adr/041-a-session-keeps-its-viewers-pace-and-size.md)).

## Session protocol and replay

The session owner can [send a local action](getting-started.md#send-input-from-the-session-host)
even when no viewer is attached. The live mirror encodes it without assigning a viewer, a size
proposal or a typing sequence. The host keeps raw mouse reports as bytes through delivery.
An application may provide a single byte writer for the whole session. A UTF-8 writer can carry
only packets it can reproduce exactly. [ADR-039](adr/039-nothing-goes-missing-unnoticed.md#input-at-the-pty-boundary)
explains the write and retry rules.

The protocol carries attach, viewport proposal, input, output, geometry decision, acknowledgement, control revocation, exit and error frames. Geometry decisions share the ordered output channel so terminal bytes are parsed under the dimensions that produced them.

The mirror answers size queries from the decided grid and one measured cell in device pixels. The first interactive client whose proposal matches the decision supplies the cell. If two proposals determine the rows and columns independently, the column winner supplies it. The host retains the last measurement when no client is attached. Before the first measurement, pixel dimensions are zero. A pixel-only change updates the mirror for mode 2048 without resizing the PTY.

Typing survives a lost connection. A viewer names itself in its attach frame and numbers what is typed. The host writes each number to the PTY once and in order, and says how far it got. After a reconnect the viewer sends the rest, or none of it when that would leave a hole. The host numbers the session's frames too, so a viewer that misses one connects again instead of showing a wrong screen. `SessionViewer`, exported from `/protocol`, holds the viewer's side of this, without a socket or React ([ADR-039](adr/039-nothing-goes-missing-unnoticed.md)). `attachTerminal` from `/client` gives it connections and a terminal, and the React component is an element around that.

A [grant of control](getting-started.md#hand-off-control) can outlive a socket and end while its
viewer keeps watching. The host binds control to each connection and checks it at the PTY boundary.
The viewer compares the input sequence on each new screen before retrying any keys. A local task
can use the same grant's `sendInput`. The application chooses when grants begin and end.

For a [delayed decision](getting-started.md#guard-a-delayed-decision), `host.guardInput(grant)`
checks the grant **and** whether the session has advanced. The mirror tracks terminal
mutations. The host also sees PTY writes that produce no echo. A command's identity
can outlive either observation. [ADR-055](adr/055-terminal-revisions-and-guarded-input.md)
describes the three lifetimes and the limits of each.

A viewer says how far its terminal is, once per 64 Ki units of output. One that is 2 seconds or 1 Mi units behind gets no more output until that has arrived, and then the current screen on the same connection. If the application's pty can pause, the program waits before that happens, as long as every viewer has enough to do ([ADR-041](adr/041-a-session-keeps-its-viewers-pace-and-size.md)).

A [passive monitor](getting-started.md#follow-a-terminal-without-joining-it) uses the same
`ObservableTerminal` contract on a headless terminal and a session host. `observe()` coalesces
changes to the latest view without entering viewer delivery. `until()` matches individual reports
and states as they arrive. Both use the core's existing mutation and lifecycle boundaries
([ADR-044](adr/044-observation-independence.md#passive-observation)).

[ADR-056](adr/056-publishing-executable-terminal-experiences.md) proposes a separate publishing
tool for walkthroughs. A terminal snapshot can continue parsing bytes. Continuing the
running program also requires the process, PTY and consistent private resources.
The [guest experiments](experiments/executable-terminal-publications/README.md) show
what can happen before a reader attaches. The runtime supplies no publishing CLI.

A host maintains a headless mirror terminal. A new client that runs the host's libghostty-vt version, and says so in its attach frame, receives the mirror's snapshot: the terminal's complete state, which `Terminal.restore()` shows exactly (ADR-032 decision 4). Any other client receives a self-contained rendered screen prefixed by a terminal reset rather than an arbitrary suffix of historical bytes. Both prevent a reattach from starting inside an escape sequence or relying on discarded mode and style state.

Replay is `HeadlessTerminal.replay()`: a reset, then Ghostty's VT formatter with the extras a reconstruction needs (the modes, tab stops, the cells with the history above them, the scrolling region, keyboard modes, the working directory, the cursor's position, style, hyperlink, protection, Kitty keyboard state and character sets), and last the cursor's shape and the title. Lines the terminal broke stay joined, so the viewer wraps them anew when it is resized. History can be limited by rows or by bytes. It leaves out the palette, which the viewer's theme owns, the saved cursor, the shell's marks, and the primary screen while the alternate one is active. It ends with the start of an unfinished sequence, up to 64 KiB. Text replay omits a partial UTF-8 character. For raw output use `replayBytes()` and continue with byte writes. A headless snapshot receiver asks Ghostty to retain the prefix during decode so it can immediately hand the stream to another terminal. A browser only resumes parsing. ADR-027's amendment of 2026-12-03 and ADR-033's of 2026-12-22 have the reasons.

[ADR-053](adr/053-terminal-replay-and-line-text.md) separates the history search from native
formatting. A reader can stop a selection that cannot fit, then check a complete shorter one.
The [row reader](../packages/ghostty-vt-js/src/engine/vt/replay-rows.ts) preserves the
difference between a spacer and an erased column. It also keeps a split emoji separate
from an older glyph at the cursor. The formatter follows its terminal. A borrowed
selection lasts one call, and only consecutive
requests at the same stream position can share a small result. A browser link provider uses
[`lineText(row)`](getting-started.md#map-a-text-match-to-terminal-cells) to read text and
its cell positions together. The [link detector](adr/054-link-activation.md) owns pending
lookups and provider priority. A click can survive output elsewhere only while the same
row and directory still apply. The shared core exposes the raw directory report as
`workingDirectory`. The application interprets it and authorizes destinations.

## Package boundaries

- The VT package owns C bindings, WASM loading, terminal state, rendering, geometry, protocol, session host, and framework adapters.
- The MCP package owns AppleScript transport, CLI adaptation, and MCP schemas.
- Applications own process selection, authentication, authorization, retention, resource limits, and network exposure.

See [ADR 0001](adr/0001-bun-monorepo.md) for the workspace decision.
