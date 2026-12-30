# Changelog

All notable changes to `@gkoreli/ghostty-vt-js` are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [SemVer](https://semver.org/): since 1.0.0 a breaking change to the public API takes a major
version, a feature a minor one and a fix a patch (before 1.0: minor = features and breaking changes, patch = fixes).

> Lineage: this package was extracted from `@gkoreli/ghostty-mcp` on
> 2026-07-24 (the 0.1.0/0.2.0 entries below shipped under that name; the
> AppleScript/MCP bridge kept the old package and now depends on this one).

## [Unreleased]

## [1.23.0] - 2026-12-30

### Added

- [Guard a delayed decision](../../docs/getting-started.md#guard-a-delayed-decision) with
  `host.guardInput(grant)`. A redraw or another PTY write can change what a key means
  while the writer still holds control. The sender returns `stale` without writing if
  the session advanced. Existing typing and reconnect behavior stay the same.
- Capture a [headless terminal revision](../../docs/adr/055-terminal-revisions-and-guarded-input.md)
  before reading a prompt. Check `revision.current` on the original object, including
  across an identical redraw, reset or restore. Hosts that write directly to a PTY
  still own the ordering of input.
- [Read recent command statuses](../../docs/getting-started.md#list-recent-command-statuses)
  with `history.recentStatuses(limit)`. Get the original IDs, times, outcomes and exit
  codes, including a running command, without copying command lines, errors or output.

## [1.22.1] - 2026-12-30

### Fixed

- After a program scrolls a wide character into history and clears the screen,
  the next resize can leave a reconnecting viewer one row off. Both replay
  methods now preserve the erased boundary after reconstructing the margin,
  including its style or link. [ADR-053](../../docs/adr/053-terminal-replay-and-line-text.md)
  explains why the cursor reply can be wrong even when the first frame looks right.

## [1.22.0] - 2026-12-30

Asynchronous link providers can share a lookup across hover and click. Reconnecting
viewers preserve more of the original terminal when a program edits a wrapped line
or a write stops inside an emoji.

### Added

- Browser and headless terminals expose [`workingDirectory`](../../docs/getting-started.md#resolve-relative-paths).
  Read the program's raw report, including file URIs and bare paths. An empty
  string means no current report.

### Fixed

- An explicit hyperlink or a recognized URL can open without waiting for a later
  provider. A pending click can survive output on another row. Changing the
  row, directory, viewport or stream retires stale results. Adjacent OSC 8
  destinations underline separately on Canvas and WebGL2.
- A full terminal reset clears the reported title and working directory. A soft
  reset retains them. Reporting the same value after a full reset works again.
- `replay()` and `replayBytes()` preserve edited right margins, including wide
  spacers, styled blanks and hyperlinks, through more writes and reflow. An
  emoji interrupted after its zero-width joiner stays separate from an older
  glyph at the cursor. History selection accounts for link transitions.
  Some edits to blank cells and disconnected wraps still cannot be reproduced
  exactly in VT text. See [the replay limits](../../docs/adr/053-terminal-replay-and-line-text.md).

### Changed

- Replay asks Ghostty for stream metadata together and skips copying a
  continuation when the parser is at ground. [ADR-053](../../docs/adr/053-terminal-replay-and-line-text.md)
  covers reconstruction and [ADR-054](../../docs/adr/054-link-activation.md)
  covers link lifetimes and application responsibilities.

## [1.21.0] - 2026-12-29

A browser can map a text match back to the cells that display it. A headless terminal
can prepare a bounded replay for a reconnecting viewer with less work.

### Added

- [`Terminal.lineText(row)`](../../docs/getting-started.md#map-a-text-match-to-terminal-cells)
  returns the physical row's text together with `range(start, end)`. Pass the UTF-16
  offsets from a JavaScript match to get an inclusive range of whole terminal cells.
  The WebGL2 and Canvas entries both export the `LineText` type.

### Fixed

- Detected URLs stay aligned with their cells when emoji, wide characters or combining
  marks appear before or inside the link.

### Changed

- `replay()` and `replayBytes()` can stop an oversized history selection early while
  preserving the visible screen, soft wraps and unfinished input. Consecutive viewers
  can share a small reconstruction. Each byte array is independently transferable.
  [Replay measurements](../../docs/benchmarks/1.21.0.md) separate the first read, a
  read after a write and an immediate repeat.
- [ADR-053](../../docs/adr/053-terminal-replay-and-line-text.md) records the ownership,
  byte limits and coordinate rules.

## [1.20.0] - 2026-12-29

A page can start loading the engine while its terminal UI is still downloading.
Once the engine is ready, a pane can open synchronously without keeping its own
copy of the loader state. Existing calls to `await init()` keep working.

### Added

- `@gkoreli/ghostty-vt-js/init` lets a page load and validate the engine before importing a
  renderer. The root and `/canvas` share the same `init()` and `setGhosttyWasmUrl()`.
- [`isInitialized()`](../../docs/getting-started.md#load-a-terminal-on-demand) checks the shared
  browser engine without starting a load. It returns false during initialization and after
  a failed attempt. The next call to `init()` can retry.
- `init(engine.module)` reuses code compiled by `loadEngine()` with independent browser memory
  and callbacks. The session demo now compiles once in the host page, including across restarts.

### Changed

- The engine loader checks every function signature without allocating a pair of values per
  export. Browser and headless applications can drop unused native selectors during bundling.
- Terminal imports defer keyboard lookup tables until input needs them. Browser key events
  no longer build the reverse index for `parseKey()`.

### Documentation

- The [browser download study](../../docs/benchmarks/browser-downloads.md) counts the engine, JavaScript,
  CSS and deferred code separately. [ADR-052](../../docs/adr/052-browser-engine-delivery.md)
  covers module reuse, caching and the generated bindings.
- [Using VT.js instead of ttyd](../../docs/ttyd.md) compares direct and tmux-backed
  sessions and shows how to connect a browser to a retained PTY host.

## [1.19.1] - 2026-12-29

This patch updates the npm README. The runtime, TypeScript declarations and
signed WebAssembly module are unchanged from 1.19.0.

### Documentation

- The [README](../../README.md#put-a-terminal-on-a-page) now follows a test failure from a searchable
  browser log to a command result an agent can read after the screen clears. The
  [session examples](../../README.md#share-a-running-session) cover control handoff, passive
  observation and a real Bash process that runs without a browser.
- The [benchmark summary](README.md#the-numbers) includes the completed Node.js and Bun
  measurements alongside the Chrome results. The [full report](../../docs/benchmarks/1.19.0.md)
  keeps the original 1.19.0 measurements and identifies the tested packages.

## [1.19.0] - 2026-12-28

Use `new Terminal({ offscreenCanvas: true })` to try lower latency on a page with
several streaming terminals. The default still tries WebGL2 first on the page canvas.
For headless applications, a session host can now send input, observe commands and
wait for the final bytes of output without attaching a viewer.

### Added

- [OffscreenCanvas](../../docs/getting-started.md#stream-several-visible-panes)
  is an opt-in WebGL2 surface for streaming output. Set `offscreenCanvas: true`
  when constructing the terminal. Rendering can start after a write drain,
  without asking the window for a frame on every update. The default is unchanged.
- `VtTerminal.getSelectionRange()` reads the active screen’s tracked selection,
  including both end cells and whether it is rectangular. It returns `null`
  when nothing is selected.
- [Output completion](../../docs/getting-started.md#wait-for-output-to-drain) on headless terminals
  and session hosts. Call `endOutput()` after the last read. `until(outputDrained())` survives
  process exit and reports unfinished UTF-8 or control sequences. `TerminalChange` adds
  `outputDrained`. Exhaustive `WaitResult` switches should handle `output-drained`.
- [Byte-exact process output](../../docs/getting-started.md#feed-process-output) through
  `host.ingest(string | Uint8Array)`. Native clients negotiate bytes for live output and VT replay.
  Existing clients keep receiving text, including characters split between reads. `host.serializeBytes()`
  and `terminal.showReplay()` carry a VT replay across a split UTF-8 character.
- [Revocable session control](../../docs/getting-started.md#hand-off-control) for remote viewers
  and local tasks. `host.grantControl()` returns a `SessionControl` with `sendInput` and `revoke`.
  Reuse it across reconnects. Ending a grant leaves its viewers watching. Custom clients that
  switch exhaustively on `TerminalServerFrame` should handle `control-revoked`.
- [`until(commandEnded(id))`](../../docs/getting-started.md#follow-a-known-command) follows one
  tracked command, including interruption and results retained after exit. Exhaustive switches
  over `WaitResult` can now encounter `indexed-command` and `command-unavailable`.
  `commandEnded()` still waits for the next shell end.
- [Passive observation](../../docs/getting-started.md#follow-a-terminal-without-joining-it) on
  headless terminals and session hosts. `observe()` yields the current revision and coalesces
  later changes without attaching a viewer. Both surfaces support `source.until(condition)`
  and `until(source, condition)` for ordered waits.
- [`TerminalSessionHost.sendInput()`](../../docs/getting-started.md#send-input-from-the-session-host)
  sends keys, pastes, mouse, wheel and focus events using the running program's current modes,
  even with no viewer attached. The result distinguishes PTY acceptance, an uncertain write
  and actions that produced no write.
- [`BytePtyHandle`](../../docs/getting-started.md#connect-a-pty) needs just one input method,
  `writeBytes`, for local actions, viewer input and terminal replies. Existing text and dual
  adapters still work.

### Changed

- Opening a pane skips an identical resize notification. WebGL2 sizes the canvas before
  context creation, queues both shader links together and allocates glyph texture layers
  as needed. Unfocused panes with a hidden cursor avoid moving the text input on each update.
- WebGL2 uploads 24 bytes per glyph instance. Both renderers reuse the configured
  text when shaping a programming ligature.
- Canvas, WebGL2 and keyboard input read the current selection through the
  terminal’s existing scratch buffer. Ordinary checks need no new WebAssembly
  allocation after warmup.
- If a glyph exceeds one texture page or a storage allocation fails, the renderer
  retries once. After two failures, `auto` switches to Canvas.
  Hosts using `renderer: "gpu"` can handle the new `glyph-storage` reason on
  `onRendererFailure`. Update any exhaustive checks of `RendererFailure.reason`.

### Fixed

- A selection listener can resize, reset or close the terminal during a drag.
  The interrupted drag no longer asks the previous gesture to scroll.
- A viewer that regains control cannot retry keys from before a read-only interval. If a
  replacement screen goes missing, the next one still identifies a fresh typing sequence.
- A cursor can move, hide or change color on WebGL2 when the cells stay the same.
  Both renderers rejoin ligatures when a program hides a blinking cursor.
- WebGL2 repacks visible glyphs when old entries leave no room. A screen with more
  distinct glyphs than the texture can hold still draws them all, in order.
  Blank glyphs use a bounded cache. A lost rasterization context cannot turn
  missing pixels into a permanent blank on browsers that report the loss.
- A failed batch keeps the last complete image. Concurrent errors from
  WebGL2 and glyph rasterization belong to that attempt. A successful retry
  can draw again without waiting for more output or forcing a renderer switch.
- A pane that regains focus, finishes a local clipboard action or resumes text composition
  places the input at the current cursor. Failed layout attempts can retry at the same size.
- The session host acknowledges numbered typing only after the PTY adapter accepts it.
  A resize or synchronous echo cannot confirm a pending key early. If a write throws,
  reconnecting discards the uncertain typing and reports the loss. See the
  [PTY adapter contract](../../docs/getting-started.md#connect-a-pty).
- Mouse and wheel reports keep their original bytes after a program resets its mouse format.
  UTF-8-only PTYs accept every packet they can reproduce exactly and reject the rest as a whole.

### Documentation

- The [seven-pane study](../../docs/benchmarks/webgl2-panes/README.md) measures how
  soon a key gets an answer while six visible terminals stream output. Use the
  [interactive charts](https://gkoreli.github.io/ghostty-vt-js/webgl2-panes/) to
  check the active pane, the age of the other panes’ images and CPU costs.
  The study identifies the measured build and peer versions separately.
- [Terminal benchmarks](../../docs/benchmarks/terminals.md) compare the published VT.js,
  xterm.js, ghostty-web and wterm packages. The [charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html)
  separate captured output, program replies, browser writes, headless throughput, agent reads,
  resources and complete downloads. [ADR-049](../../docs/adr/049-end-to-end-terminal-comparisons.md)
  describes the controls. The [WebGL2 release measurements](../../docs/benchmarks/1.18.0/webgl/README.md)
  remain available in the archive.
- The browser guide explains when a write callback and a visible buffer snapshot can differ.

## [1.18.0] - 2026-12-27

Faster Canvas drawing and bounded input reuse for busy terminals. This release keeps the
signed [libghostty-vt 1.1.0](wasm/release.json) engine and the asynchronous browser write contract.

In Chrome 159 on an Apple M5, the median cursor reply after a plain log fell from 3.40 to
2.00 ms. After 512 synchronized redraws it fell from 4.30 to 2.60 ms. The same-engine
ghostty-web prerelease still answered the three text bursts sooner on the original schedule.
With a callback on each chunk, both writers queued the output and VT.js answered sooner on all
four workloads. [Compare the same schedule with and without callbacks](../../docs/benchmarks/1.18.0.md#change-only-the-completion-signal).

[Compare cursor replies](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#cursor-replies) ·
[Explore rendering](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html#paired-canvas) ·
[Results, limitations and reproduction](../../docs/benchmarks/1.18.0.md)

### Added

- `EventEmitter.fireOwned(value, copy)` delivers a mutable value to independent listeners.
  The emitter takes ownership and copies only for additional recipients. Use `fire` to share
  immutable data. Each `onReply` listener can continue to keep, change or transfer its own bytes.

### Fixed

- A write uses the actual extent of a byte view. Shadowing `length` or `buffer` cannot make the
  parser consume stale bytes. Resizing a buffer during a clipboard decision cannot append
  output to that write. See [input and reply ownership](../../docs/adr/048-input-views-and-reply-delivery.md).
- Preserving a selection can grow the engine's memory. A write from that same memory now
  reaches the parser even when the growth detaches the source view.
- The optional `/react` entry resolves its props and return types in TypeScript projects that
  limit global type packages. No global `React` namespace is required.
- After a program switches between 80 and 132 columns, a completed write leaves the engine, host and
  rendered grid at the host width. A query within the write can still describe the temporary grid.
  Synchronized updates survive silent mode resets and width corrections. Text before the first
  hold in a chunk can appear while the following update is still in progress.
- An explicit background stays opaque on both Canvas and WebGL, including in history, when its RGB
  matches a translucent theme. The new `CellFlags.EXPLICIT_BACKGROUND` bit preserves this distinction.
  Check individual flag bits when reading low-level cells.

### Changed

- The [browser queue](../../docs/adr/047-queued-output-and-canvas.md) reuses bounded storage while
  preserving byte ownership, ordered completion and a 12 ms cooperative time slice. It can schedule
  a paint before a host overlay requested after `write`. The write callback still signals parsing.
- Both renderers resolve styles in batches and check ligature text before paint. Canvas shares one
  geometry snapshot per paint and merges adjacent equal background fills.
- Headless screen reads build immutable spans and text together. They skip only empty trailing
  cells on hard lines, preserving styled blanks, soft wraps and wide characters.
- Standalone `textOf` and `cellsOf` imports can drop the line builder's default style. Full terminal
  bundles grew modestly. The [size tables](../../docs/benchmarks/1.18.0.md#tree-shaking) include
  the raw and compressed costs.

## [1.17.0] - 2026-12-26

A smaller terminal for agents and browsers, with a shared API for reading a running session.
The signed [libghostty-vt 1.1.0](wasm/release.json) module and all public entry points stay the same.

[Explore the benchmarks](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html) ·
[Results, raw samples and reproduction](../../docs/benchmarks/1.17.0.md) ·
[How ownership works](../../docs/adr/045-terminal-working-memory.md)

### Added

- Pass a headless terminal or a session host as a [`TerminalReader`](../../docs/getting-started.md#read-an-existing-session).
  The host reads the existing session, including trailing output after exit. No viewer needs to attach.
- `textOf(screen)` joins soft wraps in saved screen data. `formatBytes()` returns owned UTF-8 for
  text, ANSI or HTML. `replayBytes()` preserves a split UTF-8 character for byte transports.
- `memoryUsage()` reports Ghostty page and image counts on the headless terminal, browser and
  session host. [Set a byte budget](../../docs/getting-started.md#limit-scrollback-memory) for history separately.

### Changed

- In the Bun browser build, importing `createHeadlessTerminal` takes 108,278 minified JavaScript bytes,
  down from 145,956. The separately cached engine still costs 875,305 bytes before compression.
  Pure screen readers, the URL setter and the session client omit the engine.
- WebAssembly input staging uses a lazy 4 KiB buffer or a temporary window up to 64 KiB.
  Inspecting 2,000 history rows at 200×40 leaves 16,000 decoded cells cached, down from 400,000.
  Both versions retained the same native history on this workload.
- The formatter and snapshot encoder stream output. Large restores use a native reader.
  [Command capture](../../docs/benchmarks/1.17.0.md#command-output) checks a suffix first and expands
  the read for sparse output. Full prompt marks still require Ghostty's semantic selection.
- A browser allocates key and mouse encoders on first use. Canvas reuses one row of paint data
  and keeps combining marks, selection and the block cursor in the same frame.

### Fixed

- A restored terminal can immediately export another snapshot in the middle of an escape
  sequence or UTF-8 character. Failed setup leaves the old terminal usable.
- A queued browser write or attachment survives the caller transferring or reusing its buffer.
  A failed command clock no longer discards later bytes or replies.
- Search preserves the current match when a new needle is refused. Failed native setup, throwing
  observers, add-ons and PTY resume errors no longer strand terminal resources.
- Scrolled synchronized output cannot splice an old viewport onto newer history.
  A stationary cursor that becomes hidden repaints its old cell.

### Upgrading from 1.16.0

- Use integer cell coordinates and valid scrollback limits. Invalid cells no longer wrap into
  other rows or columns. A `NaN` history depth raises `RangeError`.
- Use the public screen and formatter methods for headless reads. The internal `.vt` handle
  no longer includes browser drawing and history readers. npm includes JavaScript and type
  declarations without source maps for unpublished sources.
- Use `replayBytes()` when PTY writes can split a character. `replay()` stays a string.
  A same-engine snapshot remains the most complete handoff.

## [1.16.0] - 2026-12-26

[Wait for a program](../../docs/getting-started.md#wait-for-a-program) and retain a bounded tail of
rendered command output, even when the next command clears the screen. This release also fixes mouse
gestures across panes and isolates observers and viewers. It uses the same signed libghostty-vt 1.1.0
module as 1.15.0.

### Upgrading from 1.15.0

- Add `program-status` and `notification` to exhaustive TypeScript switches over `TerminalEvent`.
  Existing listeners can receive both events. The application controls whether to show notifications.
- Command output capture stays off by default. Direct reads of `output.reason` still work. Its type now
  includes other reasons and `undefined` for text. Check `output.kind` before reading `text` or `complete`.
- Treat shared screen lines and terminal events as immutable. Copy values before editing them.

### Added

- Headless `TerminalEvent` includes `program-status` (OSC 7501) and `notification` (OSC 9 and 777).
  Browser terminals expose `onProgramStatus` and `onNotification`.
- `trackCommands` accepts `maxOutputLength` to retain rendered OSC 133 output at command end.
  Capture defaults to off. Check `output.kind` and `complete` before relying on the text.
- Session hosts accept `onClientError(client, error)` to report a synchronous transport failure after delivery.
- Headless `until` and `TerminalSessionHost.until` wait for shell and program reports, prompt state,
  visible text or silence. Session hosts can track commands locally and read current program records.
- Browser `searchRanges(needle)` and session host `search(needle)` return distinct ranges without
  changing the selection or moving the live search.

### Fixed

- Browser mouse drags keep their original destination across Shift changes and pane boundaries.
  Releasing over another pane ends the drag in the first. An application right-click suppresses
  the browser menu. Read-only viewers can select text even when the program tracks the mouse.
- Isolate reply bytes per subscriber, freeze shared screen lines and terminal events, and deliver
  to remaining listeners before propagating a listener failure.
- Keep an erased continuation's hard break during primary-screen reflow even with no observers.
- Drop references on blank cells and hidden screens before resizing so a reader cannot retain an empty
  row or change the cursor position. Preserve the command ID when its output location expires.
- Reject stale rows at command start, including shells that send only OSC 133 C and D. Preserve leading
  blank lines and rendered text beyond a carriage return or a cursor move.
- Isolate failed viewers and prevent duplicate delivery to clients joining during a broadcast.
  Apply session exit after queued output and before the viewer's exit callback. Keep trailing output
  readable without sending input, replies, signals, flow control or resizes to an exited PTY.
- Include wrapped matches from the engine's viewport scan and correct duplicate and misordered search results.

## [1.15.0] - 2026-12-26

Small scrollback targets now allow room for a whole page to be evicted. If you run many
terminals, you can also [limit scrollback memory](../../docs/getting-started.md#limit-scrollback-memory)
with `scrollbackBytes`. The byte budget can evict rows before the row target is reached.
A positive budget must still accommodate the screen and whole pages.

### Added

- Browser `search(needle)` highlights visible matches on Canvas and WebGL2 while it scans history over
  successive frames. `onSearchResults` reports `complete`. Call `findNext()` or `findPrevious()` to navigate
  without changing the selection. Passing a needle keeps the existing synchronous behavior.
- Headless `search(needle)` returns distinct screen ranges, newest first. The [engine's page-boundary
  limitations](../../docs/upstream/libghostty-vt-1.1.0/README.md#search) still apply.
- `scrollbackBytes` sets an optional native page budget alongside the browser and headless row target.
  Change it live with `terminal.options.scrollbackBytes` or `headless.setScrollbackBytes(bytes)`.
  Session hosts have `mirrorScrollbackBytes` and `setMirrorScrollbackBytes(bytes)`. The screen emulator
  accepts `maxScrollbackBytes`. Zero discards history. Existing defaults stay the same.
- Headless `encode({ type: "wheel", x, y, rows, columns })` follows the program's mouse and alternate-scroll
  modes. Include `wheel` in exhaustive switches over `TerminalInput`.
- Sessions preserve legacy mouse bytes with the optional `PtyHandle.writeBytes`. Text-only hosts report an
  error if a legacy coordinate cannot be sent as ASCII.

### Changed

- Browser wheel input sends all reports from one event together, vertical before horizontal. Consumers
  of `onPtyData`, `onData` and `onBinary` should forward the whole payload, which may contain multiple reports.

### Fixed

- Small scrollback targets now leave room for Ghostty to evict a whole page during sustained output.
  The reserve follows the terminal width. Zero still disables history.
- Canvas and WebGL2 now show completed frames when a program ends one synchronized update and starts the
  next before the browser paints. Continuous redraws could previously freeze the display until output stopped.

## [1.14.0] - 2026-12-23

### Changed defaults

Shared sessions behave differently after this update. Each row has the option that brings the old behavior back. All three
are options of `TerminalSessionHost.create()`.

| Now | Before | To get it back |
|---|---|---|
| A session has the size of the viewer in use: the one that typed, attached or changed its size last | With two or more viewers, the smallest size | `policy: "smallest"` |
| A viewer that joins gets the last 1,000 rows of history | No history | `mirrorScrollback: 0` |
| A viewer that is too slow skips to the current screen, and misses what was printed in between | It got everything, however late | `maxLagMs: Infinity` |

Also check these:

- **A `pty` that has `pause` and `resume`,** such as node-pty's passed as it is, now makes the program wait while every viewer
  has enough to do. Pass an object without the two if you don't want that.
- **Pages still on 1.13** keep working with a 1.14 host, and the other way around. Typing and output stay whole. But a 1.13
  page smaller than the session's grid shows a part of it and doesn't follow the cursor. Update the pages first, or pass
  `policy: "smallest"` until they are.
- **`arbitrateGeometry` from `/protocol`** follows the same rule: `latest` is the last proposal, also with several.

### Added

- `/client`: `attachTerminal(terminal, { sessionId, url })` does for any page what `<GhosttyTerminal>` does for React:
  connections and reconnects, size, typing and output. `transport` takes your own in place of a WebSocket
  ([the guide](../../docs/getting-started.md#without-react)).
- A viewer that falls behind skips to the current screen, on the same connection. The session host stops sending to one that
  is more than 2 seconds or about 1 MB behind (`maxLagMs`), so its memory has a limit, and Ctrl+C at a flood shows its effect
  after 45 ms where it took over a second. A `pty` with `pause` and `resume` makes the program wait first, while every viewer
  has enough to do ([ADR-041](../../docs/adr/041-a-session-keeps-its-viewers-pace-and-size.md)).
- `ViewerConnection.applied(frame)` for clients built on `SessionViewer`: call it once the terminal has taken a frame, and that
  viewer can skip ahead too. Without the call it gets all output, as before.
- `policy` takes a function of the size proposals, in order of use, and `TerminalSessionHost.setSizePolicy` changes it later.
- A terminal whose box is smaller than the session's grid follows the cursor.
- The theme can change while a terminal runs: `terminal.options.theme`, `HeadlessTerminal.setTheme` and
  `TerminalSessionHost.setTheme`. A program that asked (mode 2031) hears when dark turns to light
  ([ADR-042](../../docs/adr/042-appearance-is-a-value.md)).
- A background with an alpha lets the page show through, in both renderers.
- A web font that loads after the terminal opened is measured and drawn.
- `<GhosttyTerminal>` gives changed `options` to the open terminal, without attaching again.

### Changed

- Drawing, reading and hidden tabs cost less ([ADR-040](../../docs/adr/040-pay-for-what-changed.md)). The WebGL2 renderer
  rebuilds the rows that changed, so six streaming panes keep the page's thread 5% busy, not 40%. `screen()` reads the rows
  that changed, and a line that says the same is the same object. A hidden tab keeps up with its output.

### Fixed

- A viewer that joined in the middle of an escape sequence, on another engine version, showed the rest of it as text. A
  replay now ends with the start of the sequence.
- If the answer to an attach got lost, the viewer took later output for the whole screen. It now attaches again.

## [1.13.0] - 2026-12-22

### Added

- `SessionViewer` from `/protocol`, for session clients without `<GhosttyTerminal>`. It is the part of the component that
  keeps typing and output whole across reconnects, with no React, DOM or socket in it. Make one for a session, and call
  `connect(send)` for each socket. The connection it returns has `attach`, `receive` and `detach`. An old socket's late events
  can't disturb the new one, and `receive` returns false when output was lost. The guide has
  [a complete client](../../docs/getting-started.md#without-react), which CI runs in Chromium. With it come the types
  `SessionViewerOptions`, `ViewerConnection`, `AttachRequest` and `ViewerInputSource`
  ([ADR-039's amendment](../../docs/adr/039-nothing-goes-missing-unnoticed.md#amendment-2026-12-22-the-viewer-is-public)).

### Changed

- The READMEs show how to move from xterm.js or ghostty-web with the `/xterm` adapter.

## [1.12.1] - 2026-12-22

### Fixed

- `<GhosttyTerminal>` dropped keys typed while its connection was down and then sent the ones after them, so a program
  could get a command nobody typed: `rm draft-old.txt` could arrive as `rm old.txt`. The same happened to keys sent into a
  connection that was dead but still looked open. Typing now reaches the program whole and once, across reconnects. When it
  can't, after 30 seconds or because the session is a new one, none of it is sent and `onError` says so.
  Mouse and focus reports are still dropped without a connection, since they would land on another screen
  ([ADR-039](../../docs/adr/039-nothing-goes-missing-unnoticed.md)).
- Output that a server dropped on its way to a viewer left a wrong screen that nobody noticed. The component now notices at
  the next output and reconnects. `onClose` reports it with code 1006.
- After a reconnect the lost connection still counted as a second viewer until the server noticed, and held the session at
  the smaller of the two sizes. The new connection now replaces it.
- A size measured while the component was attaching could get lost if the server was still looking up the session.

The protocol gained optional fields for this: `viewer`, `seq`, `position` and `inputApplied`. Older clients and hosts work as
they did, without the protection. A server that merges or leaves out frames must remove `position` and `inputApplied`
([how](../../docs/getting-started.md#react-and-pty-sessions)).

### Changed

- The READMEs describe the package as it is since 1.12.0 and correct the comparison with ghostty-web, the speed table and the
  limits.

## [1.12.0] - 2026-12-22

### Added

- `/headless`: a terminal without a screen to draw on (ADR-033). `screen()` returns what the program shows as plain
  data: lines, styled spans, links, the cursor with its shape, the title and the modes that matter to input.
  `onEvent` reports titles, directories, bells, progress and commands, and `onReply` the answers to the program's
  questions. `encode` and `paste` turn keys, the mouse, focus and text into bytes for the program. A bundle of it has no
  DOM or drawing code. [Guide](../../docs/getting-started.md#headless-terminal)
- `loadEngine()` compiles the engine once, and `engine.createTerminal()` then needs no `await`. `new Engine(bytes)`
  compiles at once for programs that cannot wait.
- `replay({ scrollback, maxBytes })` limits the history a replay carries. The screen is never cut.
- `TerminalSessionHost.create({ engine })` takes a loaded engine, for a server bundled without this package's files.

### Changed

- The browser terminal, the session host and `/terminal-screen-emulator` now run on the headless terminal. Their APIs
  are the same. The native browser bundle grows by 15 kB (6 kB gzipped).
- Events and replies reach listeners once the engine has parsed a chunk, in order and before the next one, instead of
  during parsing. An exception from a listener no longer passes through the engine.
- One paste is one `onPtyData` and `onData` call.
- `onPwdChange` also fires when a restored snapshot has another working directory.
- The session host resizes its mirror before the PTY, so output a program writes at once is parsed at the new size.
- `resize` of a headless screen throws a `RangeError` for every size no terminal can have. It used to accept fractions,
  and counts over 65,535, which the engine wrapped around. The browser terminal logs the error, as before, and now keeps
  the size it had instead of reporting the impossible one.

### Deprecated

- `RgbColor`, `UnderlineStyle`, `TextAttributes`, `StyledTextSpan` and `StyledTextLine` of `/terminal-screen-emulator`.
  No function has ever returned one. Use the types of `/headless`.

### Fixed

- A replay lost the cursor's shape, origin mode, the title, and a cursor waiting to wrap at the last column. Lines the
  terminal had broken stayed broken for good, and a mostly blank screen under history came out shifted. A test now compares
  whole screens after replaying random output.
- One session client that proposed an impossible grid, such as 0 columns, could break the session for the others. Such a
  proposal no longer counts.
- `reset()` of a headless screen kept a sequence the last write had left unfinished, which swallowed the first output
  after it.
- The documentation of `render()` and `replay()` said they leave out scrollback. They include it.

## [1.11.1] - 2026-12-12

### Fixed

- Removing an event listener during delivery could skip the next listener and lose a terminal reply.
  Each event now reaches the subscriptions present when delivery began.
- `reset()` now runs in order with pending writes. Switching log streams clears both screens, history
  and search state after the old output finishes. A reset from an event handler waits for the parser
  to return. When idle, reset still takes effect immediately.

## [1.11.0] - 2026-12-12

### Added

- Read-only panes support Page Up and Page Down with or without Shift. Tab and Shift+Tab leave the pane.
  The host retains its accessible name and exposes the read-only state. Screen-reader access to the text
  still requires a separate view.
- Applications that always render with Canvas 2D can import the native `/canvas` entry to omit WebGL2 code.
- Native buffer lines expose `isWrapContinuation` when a row continues text from its predecessor.
- The optional `/xterm` entry supports line-oriented output, input, protected paste, selection, scrolling,
  frame events, mutable input and newline settings, and public addon lifecycle. Its `FitAddon` uses the terminal's measured proposal.
- Browser terminals expose `onWriteParsed` for frame-coalesced notifications and report painted rows via `onRender`.
- Native `onPtyData` marks fixed-width mouse reports with `binary: true`. The adapter routes them to `onBinary`.

### Changed

- Stream browser WASM compilation when the server supplies `application/wasm`. Concurrent sessions
  share cold reads and compilation while keeping independent engine instances.
- Hidden and disposed terminals release decoded history rows. Reading a suspended pane can recreate
  those rows from the retained engine state. Bundlers can drop unused entry point exports.
- Hidden documents and zero-area panes release the paint surface. PTY replies, history and write callbacks
  stay live. `onWriteParsed` coalesces per hidden drain and the renderer is recreated on reveal.
- An idle browser terminal wakes for visual changes. WebGL2 skips redundant zero uploads and shares a bounded
  clearing buffer for reused glyph layers. Object readers decode only the rows they request in each snapshot.

### Fixed

- A failed ABI check can be retried at the same URL. Rejected loads cannot clear newer cache entries.
- Soft wraps survive buffer reads across the history boundary. Native `isWrapped` describes a wrap to
  the next row. The optional `/xterm` entry follows xterm.js and reports a wrap from the previous row.
- A collapsed host keeps its last fit or the assigned grid until first layout.
- Direct scroll jumps cancel pending animation. Short smooth scrolls stay inside the available history.
- `convertEol` now uses the engine's ANSI new line mode for both UTF-8 bytes and strings, including full resets.

## [1.10.0] - 2026-12-12

### Added

- The package root exposes the native browser terminal. Existing `/browser-terminal` imports share the same
  constructor and engine. Concurrent calls to `init()` share one load and can retry after failure.
- Opt into a bounded index of shell-reported command outcomes with `terminal.trackCommands()`. Command identity
  survives scrolling and reflow within one observation. Reset, replay and restore end the observation.
- `onPtyData` distinguishes engine replies from keyboard, paste, mouse and focus events. Forward this stream or
  `onData` once per PTY to avoid duplicate writes.
- The optional `/xterm` adapter supports [simple standalone embeds](../../docs/getting-started.md#migrating-a-standalone-xtermjs-embed).
  It has asynchronous readiness, a bounded startup queue and explicit fit. It does not support arbitrary xterm addons.

### Fixed

- Bursts of small writes no longer shift the pending browser queue every 51 chunks. Browser and headless
  terminals reuse a bounded WebAssembly buffer for short writes, preserving each write and callback in order.
- Random history reads reuse memory across columns and preserve erased backgrounds and the number of
  Unicode code points in a grapheme. Links resolve their target only on request.
- Reuse keyboard events, mouse and mode buffers, and read the search count and selected result together.
  Omitted keyboard fields reset on each event. A repeated search still sees new output.

## [1.9.1] - 2026-12-11

### Fixed

- Reading scrollback now stays on the same text when new output evicts a page or a resize reflows the rows.
  If the first visible cell expires, the viewport moves to the oldest remaining row.
- `buffer.active.baseY` reports the actual number of history rows. `buffer.active.viewportY` reports the first
  visible row counted from the oldest retained row. Both previously returned zero. The renderer's
  `terminal.viewportY` still measures distance up from live output.
- `clear()` runs in order with pending writes and keeps existing scrollback. Reset returns to the live screen.

### Performance

- WebGL2 skips drawing an unchanged scrollback view once the scrollbar fades. See the
  [scrolling and rendering notes](../../docs/performance.md) for the checks and history limits.

## [1.9.0] - 2026-12-11

A session can answer an interactive program with zero viewers. Keep the host and PTY alive in your application,
then reconnect to the current screen. [Try the session demo](https://gkoreli.github.io/ghostty-vt-js/)
or [run a real PTY locally](../../docs/getting-started.md#run-a-terminal-without-a-browser).

### Changed

- Updated to Ghostty's signed [libghostty-vt 1.1.0](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/release-notes.md).
  The engine now answers modifyOtherKeys and more device status queries. Triple-click preserves indentation.
  The HTML formatter neutralizes unsafe link targets and percent-encodes non-ASCII bytes in links.
- Shift continues to select text locally unless a program enables mouse tracking and requests shifted events with
  XTSHIFTESCAPE (`CSI > 1 s`). `CSI > 0 s` restores local Shift selection.

### Added

- The React adapter negotiates query handling automatically. Custom clients can advertise `canDeferQueries` and
  send cell dimensions for size reports. The host confirms ownership with `deferQueries`.
- Set `limitLegacyInteractiveClients: true` on the host to reject a second older interactive client during a
  rolling upgrade. The default keeps accepting older clients. Watchers never count toward the limit.
- `VtTerminal.mouseShiftCapture()` and `VtTerminal.modifyOtherKeysState2()` read the engine's input settings.
  `VtModes.WIN32_INPUT` reports mode 9001. Hosts that need Windows key records can set `KeyEncoderOption.WIN32_INPUT`
  after `setoptFromTerminal()` and before `encode()`. The browser keeps normal VT input by default.

### Fixed

- A session host answers terminal queries even with no viewers. Updated clients negotiate a single responder.
  See [the client compatibility notes](../../docs/getting-started.md#react-and-pty-sessions) for older clients.
- Manual session geometry stays fixed even when exactly one interactive client is attached.
- Resizes keep their place in the output queue. React's `onAttach` sees the restored screen and skips stale connections.
- Browser buffer reads preserve empty columns, wide-cell spacing and combining marks across frames and scrollback.
- The demo loads its regular and bold fonts from the pinned Ghostty checkout.

### Performance

[Six paired parser runs per runtime](../../docs/benchmarks/compare-181.md) found no consistent overall speedup
or slowdown against 1.8.1. The signed WASM module increased from 839,034 to 875,305 bytes.

## [1.8.1] - 2026-12-08

`scrollToLine` counts rows as its documentation, xterm.js and the rest of the selection API do. The change breaks a
caller that counted from the bottom, and it ships in a patch version by the owner's choice, as 1.1.0's breaking
changes shipped in a minor one.

### Fixed

- **Breaking:** `Terminal.scrollToLine(line)` scrolls so that buffer row `line` is at the top of the viewport, as its
  documentation said and as xterm.js's `scrollToLine` does: 0 is the oldest row of the scrollback. It counted rows
  back from the bottom instead, 0 being the live screen. To scroll `n` rows back from the bottom, call
  `scrollToBottom()` and then `scrollLines(-n)`. The scrollbar is unchanged.

## [1.8.0] - 2026-12-08


What a page needs to offer something for a selection, such as a bar with Quote or Copy beside it: when a person
has finished selecting, where a cell is on screen, and the React component's terminal. Nothing changes for code that
doesn't use them.

### Added

- `Terminal.onSelectionEnd` fires once when a person finishes a selection: the button is released or the finger
  lifted, and a selection is there. `onSelectionChange` fires at every step of a drag. Selections the page makes
  (`select`, `selectLines`, `selectAll`) don't fire it ([ADR-031](../../docs/adr/031-selection-search-paste-from-the-engine.md), amendment 2026-12-08).
- `Terminal.cellClientRect(column, row)` says where a cell is on screen, in client CSS pixels, under any CSS scale
  above the terminal. Rows are buffer rows, as `getSelectionPosition` counts them; a row the viewport doesn't show
  has none. `TerminalGeometry.cellClientRect` and the `CellRect` type underneath ([ADR-027](../../docs/adr/027-terminal-geometry-session-authority.md), amendment
  2026-12-08).
- React: `<GhosttyTerminal onTerminal>` hands over the terminal the component made once it is open, and `undefined`
  before it is disposed, so a page can use what the props don't carry.

## [1.7.1] - 2026-12-07


The README npm shows says what makes the library different. No code changes.

### Changed

- The package README leads with why it is different, lists what you get in one line each, and links the
  long-standing xterm.js issues it solves.

## [1.7.0] - 2026-12-07

Ligatures in both renderers ([ADR-036](../../docs/adr/036-ligatures-by-joined-runs.md)), on by default.
Nothing in the public API breaks. The engine stays libghostty-vt 1.0.2.

### Added

- Ligatures, in both renderers ([ADR-036](../../docs/adr/036-ligatures-by-joined-runs.md)). With a font that has
  programming ligatures (Fira Code, JetBrains Mono, Cascadia Code, Iosevka), `->`, `=>`, `!=`, `===`, `<!--` and
  the rest of the 60 sequences VS Code and xterm.js join are drawn together, and the browser forms the font's
  ligature. None forms across a change of color or style, a selection edge, or the cursor. The `ligatures` option
  is `true` by default, takes a list of sequences instead, or `false` for one glyph per cell.
  `PROGRAMMING_LIGATURES` is exported, to extend the list.

## [1.6.0] - 2026-12-07

A pinch and any font change after `open()` resize the grid, a `pinch` option leaves the pinch to the page, and
`open()` leaves the keyboard focus to the page. That last change breaks a page that relied on `open()` focusing
the terminal: call `focus()` or set `autoFocus: true`. It ships in a minor version by the owner's choice, as
1.1.0's breaking changes did. `blur()` now gives up the focus, and the GitHub release notes link to the files they
name. The engine stays libghostty-vt 1.0.2.

### Added

- `pinch` option: what a two-finger pinch does. `'font-size'` (the default) changes the font size; `'page'` leaves
  the pinch to the page: the terminal does nothing with it and takes `touch-action: pinch-zoom`, so the browser may
  zoom the page while one finger still scrolls the terminal
  ([ADR-034 amendment](../../docs/adr/034-touch-by-the-platforms-gestures.md)).
- `measureCellWithCanvas` also takes a function that returns the font, called at each measurement.
- `autoFocus` option: `true` makes `open()` take the keyboard focus, as it always did before this release.
  `attachCustomKeyEventHandler`'s documentation shows how a page names a key that leaves the terminal, since Tab and
  Escape belong to the program.

### Changed

- **Breaking:** `open()` no longer takes the keyboard focus. A terminal that opened while a person typed elsewhere took
  the rest of their keys, and a page could not stop it. The page now decides: call `focus()` when the terminal is to be
  used, or set `autoFocus: true`. xterm.js's `open()` does not focus either, HTML's `autofocus` is opt-in, and MDN
  warns that focusing a control unasked confuses screen-reader users and can open an on-screen keyboard
  ([ADR-026 amendment](../../docs/adr/026-browser-terminal-architecture.md)).

### Fixed

- The GitHub release notes link to the ADRs and docs they name. Their relative links resolved against the
  repository root and led to 404 pages; each is now the file at the release's tag.
- A font change after `open()` resizes the grid. A pinch, or `fontSize`, `fontFamily` or `lineHeight` set on
  `options`, measured the first font again, so no proposal was sent and the larger glyphs were drawn on the old cell
  pitch, each over its neighbour. The cell is now measured in the font as it is, and the grid that fits is proposed
  (`onProposal`), which a hosted terminal sends to its session host.
- `blur()` gives up the focus. It blurred the host element, but after a press the input textarea had the focus, which
  kept it; and `blur()` right after `focus()` was undone by `focus()`'s delayed half. It now blurs whatever inside the
  terminal has the focus and cancels a pending `focus()`.

## [1.5.0] - 2026-12-05

Shell integration from the engine's prompt marks
([ADR-035](../../docs/adr/035-shell-integration-from-the-engines-prompt-marks.md)): commands and their exit codes as
events, prompt jumps on Ghostty's keys, and a command's output as a selection. One behavior changes: on the primary
screen the prompt-jump keys no longer reach the program. The engine stays libghostty-vt 1.0.2.

### Added

- Shell integration from the engine's prompt marks
  ([ADR-035](../../docs/adr/035-shell-integration-from-the-engines-prompt-marks.md)). With a shell that sends OSC 133,
  as Ghostty's and kitty's shell scripts make bash, zsh and fish do:
  - `onShellStep` reports each step as the engine parses it: a prompt (primary, right, continuation or secondary),
    input, output with the command line when the shell sends one, and the end with its exit code.
  - `onCommandEnd` reports each command that ran and ended: its command line, exit code, error and start and end
    times. An end without a command (Ctrl+C at the prompt) reports nothing.
  - `isAtPrompt()` says whether the shell is waiting for input.
  - `scrollToPrompt(delta)` and Ghostty's keys for `jump_to_prompt` move the viewport by prompts: Ctrl+Shift+Up
    and Down, and on macOS Cmd+Shift+Up and Down and Cmd+Up and Down.
  - `selectOutput(row)` selects the output of the command at a buffer row.
  - The types `ShellStep`, `PromptKind` and `Command` are exported.

### Changed

- On the primary screen, the `jump_to_prompt` keys no longer reach the program; a shell's line editor received
  `CSI 1;6A` and `CSI 1;6B` for Ctrl+Shift+Up and Down before. On the alternate screen they still reach it.

## [1.4.0] - 2026-12-05

Touch by the platforms' gestures ([ADR-034](../../docs/adr/034-touch-by-the-platforms-gestures.md)), an on-screen
keyboard asked for no suggestions, and four fixes: the scrollbar over the last column, the Canvas renderer after a
resize, the geometry warning at every attach, and a scrolled-up viewport after `clear`. Nothing in the public API
breaks. The engine stays libghostty-vt 1.0.2.
### Added

- Touch, by the platforms' gestures on the terminal's rules
  ([ADR-034](../../docs/adr/034-touch-by-the-platforms-gestures.md)). A finger's pan scrolls as a precise wheel does:
  the viewport follows it by the pixel, and on the alternate screen or under a program that tracks the mouse it sends
  cursor keys or wheel reports. A pan lifted while moving flings, decaying at UIKit's rate; on a program's route a
  fling goes at most half the screen's rows. A tap is a click for a program that tracks the mouse and opens the
  on-screen keyboard. A long press selects the word under it, the finger extends the selection by word, and lifting
  copies it, whether or not the program tracks the mouse. A pinch changes the font size, one pixel per 10% of the
  fingers' distance, from 4 to 255. Touch sends a program no drag reports. Thresholds are Android's: 8 px of slop,
  400 ms for a long press, flings from 50 to 8000 px/s.
- `SelectionGesture.press` takes what a single press does (`'cell'`, `'word'`, `'line'` or `'output'`).

### Changed

- The textarea asks an on-screen keyboard for no suggestions: `autocomplete="off"`, which Chromium on Android turns
  into `TYPE_TEXT_FLAG_NO_SUGGESTIONS`, and `writingsuggestions="false"`, beside the autocorrect, autocapitalize and
  spellcheck it already turned off (ADR-034 decision 6).
- The terminal no longer cancels `touchend` on its root. Touch pointers are handled by `touch.ts`, which cancels
  their `pointerdown` (no compatibility mouse events) and sets `touch-action: none` on the root, so the page does
  not scroll or zoom under a finger on the terminal.
- `InputHandler.reportWheel` takes any pointer position with its modifiers, not only a `WheelEvent`, and
  `InputHandler.reportClick` reports a left press and release.
### Fixed

- The scrollbar no longer covers the last column. It overlays the cells only while it shows, as Ghostty's does, and
  the column is whole again once it fades. Before, the right part of the last column was covered: under WebGL as long
  as the terminal had history, under Canvas from the first scroll on.
- The Canvas renderer paints the whole screen after it is resized between frames. A resize just after the first
  output left the screen blank until its rows changed.
- No warning when the decided grid is larger than the terminal's host. That is a normal state under the session's
  geometry authority: another client's size won, the session is watched, or this terminal's own proposal is not yet
  decided. The warning fired on every frame at every attach.
- A viewport scrolled up into history follows the history when a program erases it. After `clear` (`CSI 3 J`) or a
  reset, it stayed as many rows up as before, in a history that no longer had them, and a press to select there threw
  `GHOSTTY_INVALID_VALUE`. Now it goes to the top of what is left, or to the live screen when nothing is, as Ghostty's
  viewport does.

## [1.3.0] - 2026-12-04

Keys, the wheel, IME composition, reattach, many terminals and grapheme widths by Ghostty's rules ([ADR-032](../../docs/adr/032-input-widths-reattach-by-ghosttys-rules.md)).
This minor version breaks the public API, the changes marked **Breaking** below, as 1.1.0 did: the owner keeps the
1.x line rather than take a major version. The engine stays libghostty-vt 1.0.2.

### Added

- `macOptionIsMeta` (`ITerminalOptions`): which macOS Option keys are Alt, as Ghostty's `macos-option-as-alt`
  (`true`, `'left'`, `'right'`; xterm.js takes the boolean under the same name). By default Option types the
  characters macOS gives it, as in Ghostty and Terminal.app.
- `graphemeWidthMethod` (`ITerminalOptions`, `TerminalScreenConfig`, `TerminalSessionHostOptions`): `'unicode'`, the
  default, as Ghostty's `grapheme-width-method`, or `'legacy'`, the widths of 1.2.0.
- `KeyEncoder.encodeFor(terminal, event)`: sync the encoder from the terminal's modes and kitty flags, then encode.
- Reattach by engine snapshot. `TerminalScreen.snapshot()` encodes the terminal's complete state, and
  `TerminalScreen.engineVersion` and `Terminal.engineVersion` name the libghostty-vt version that restores it.
  `Terminal.restore(snapshot)` shows it, in order with `write`, keeping the terminal's own size, scrollback limit,
  theme and options. The session host sends it to a client whose `attach` frame names the same `engine`, and
  `<GhosttyTerminal>` asks for it. `snapshotToWire` and `snapshotFromWire` carry it as base64.

### Fixed

- Every key goes through Ghostty's key encoder, synced from the terminal right before it encodes. Alt+letter sends ESC
  and the letter, so readline's Alt+B and Alt+F work; under the kitty keyboard protocol Escape sends `CSI 27 u`, flag 8
  reports every key, flag 2 reports repeats and releases, and Ctrl+Shift+1 sends `CSI 49;6 u`. The engine gets the
  unshifted codepoint (from the Keyboard Map API where the browser has it) and the modifiers that made the text.
- The wheel follows Ghostty's `scrollCallback`: with mouse tracking, one button 4 or 5 report per row (6 or 7 per
  column) at the pointer, where none reached the program before; on the alternate screen without tracking, cursor keys
  only while the program keeps mode 1007, in its cursor-key mode (DECCKM). Pixels accumulate across events, so a
  trackpad's small deltas scroll a program as far as a mouse's. The wheel to the program clears the selection.
- Reattaching to a session keeps what a replay loses: origin mode, a pending wrap, the saved cursor and an escape
  sequence the program left unfinished, for a client of the host's engine version ([xterm.js#6232](https://github.com/xtermjs/xterm.js/issues/6232)
  and [xterm.js#6233](https://github.com/xtermjs/xterm.js/issues/6233) report the same losses).
- Every option given to `new Terminal()` is kept. The constructor copied a list of keys, which dropped `padding`,
  `lineHeight` and `macOptionIsMeta`, so a page's padding and line height were never applied.
- Emoji stay whole in a program that measures by grapheme cluster without asking for mode 2027, as some TUI
  frameworks do in a terminal they don't recognise by `TERM_PROGRAM`: `ab👨‍👩‍👧‍👦🇸🇪👋🏽❤️cd` typed into such a prompt
  showed as `ab👨‍🇸👋❤️ cd` on 1.2.0 and now shows as typed (ADR-032 judgment call 7).
- Many terminals on one page: under `renderer: 'auto'` (the default), a terminal whose WebGL context the browser takes
  goes on with the Canvas renderer at once, where it stayed blank for ten seconds and then asked to be remounted
  through `onRendererFailure`. With `renderer: 'gpu'` it still waits and asks.
- IME composition happens at the cursor. The textarea that receives it follows the cursor's cell, so the candidate
  window opens there instead of at the terminal's top-left corner, and the text being composed is drawn over the
  cursor as Ghostty draws it: each codepoint in the cells the engine gives it, underlined, shifted left at the last
  column, following the cursor when output moves it. Starting, changing or ending a composition clears the selection.

### Changed

- **Breaking:** text is measured by grapheme cluster (mode 2027 as the reset default), as in Ghostty: an emoji ZWJ
  sequence, a flag or a skin-tone emoji takes two cells, where it took four or six. As Ghostty's documentation says of
  this default, a program that measures with `wcswidth` can put its cursor elsewhere after such text;
  `graphemeWidthMethod: 'legacy'` keeps 1.2.0's widths.
- **Breaking:** `attached` carries either `replay` or `snapshot` (`TerminalServerFrame` is a union of the two), and
  `ServerFrameTarget` needs `restore(snapshot)`. A client that sends no `engine` still gets `replay` alone.
- **Breaking:** `InputHandler` takes `(ghostty, container, options)`, one `InputHandlerOptions` object in place of ten
  positional parameters; it no longer takes `onBell` or `getMode`.
- **Breaking:** on macOS, Cmd shortcuts stay with the browser (Cmd+A sent `a` before) and Ctrl+V reaches the program,
  as in Ghostty; Cmd+V pastes. Elsewhere Ctrl+V and Ctrl+Shift+V still paste.
- **Breaking:** on the alternate screen the wheel sends one cursor key per row it moved, where it sent one per 33 px,
  at most five an event.

## [1.2.0] - 2026-12-04

A page can keep the terminal from reporting focus, as it can for title reports, clipboard writes and unsafe pastes.

### Added

- `ITerminalOptions.focusReport`: false keeps the terminal from reporting focus to a program that set mode 1004.
  Default true, as before and as in Ghostty and xterm.js. A page whose rules say a terminal reports nothing beyond
  its screen can now say so, as it can for title reports, clipboard writes and unsafe pastes.

## [1.1.1] - 2026-12-04

A terminal drawn under a CSS transform, such as a pane on a zoomed canvas, now measures and maps the pointer as
it is laid out. One member of `InputHandler`'s mouse configuration is renamed, below; it ships in a patch version,
as 1.1.0's changes shipped in a minor one.

### Fixed

- A terminal drawn under a CSS transform (a board's zoom) measures and maps the pointer as it is laid out. Its first
  proposal used the host's size as drawn, so a 720x480 host at zoom 0.59 proposed 49x17 until its first frame, and a
  session host that heard it then resized the pty to it. Selection, links, the scrollbar and mouse reports were off
  by the same factor: a click on cell (6, 3) was reported as (4, 2). `readHostContentBox` reads the laid-out box, and
  `TerminalGeometry.surfacePoint` converts a point on screen to the surface's pixels (docs/adr/027, amendment
  2026-12-04).

### Changed

- `InputHandler`'s mouse configuration gives `gridPoint(clientX, clientY)`, a point on the grid in layout pixels,
  instead of `getCanvasOffset()`, a screen offset that could not account for a transform.

## [1.1.0] - 2026-12-04

Selection, search and paste are libghostty-vt's own (docs/adr/031). This minor version breaks the public API, the
changes marked **Breaking** below: the selection API counts buffer rows, `SelectionManager` is gone, and a paste that
could run commands is refused by default. The package has one consumer so far, and its owner chose to keep the 1.x
line rather than take a major version. The engine stays libghostty-vt 1.0.2.

### Added

- The browser terminal answers size queries: XTWINOPS `CSI 14 t`, `16 t`, `18 t` and `19 t` report the grid and
  one cell in device pixels, and a program that sets in-band size reports (mode 2048) hears every resize and every
  change of cell size. It answers the color scheme query `CSI ? 996 n` with dark or light, from the theme's
  background. Device attributes, XTVERSION and the other queries libghostty-vt answers itself are pinned by a test.
- `Terminal.resize(cols, rows, cellPixels)` in `browser-terminal/ghostty` takes one cell in device pixels, which the
  engine keeps for size reports. Without it the pixels are 0, as before.
- Focus reporting: a program that sets mode 1004 (vim, tmux) hears `CSI I` through `onData` when the
  terminal gains focus and `CSI O` when it loses it, including to another window or tab. Focus moving between the
  host element and the terminal's hidden textarea is not a change. `Terminal.focusReport(focused)` in
  `browser-terminal/ghostty` returns those bytes, or an empty string while the mode is off.
- Progress reports: `Terminal.onProgress` fires when the progress to show changes, from OSC 9;4 as cargo, winget and
  agent CLIs send it. Each event has a `state` (`set`, `error`, `indeterminate`, `pause`, or `remove` for none) and a
  `value` from 0 through 100 or null. As in the Ghostty app, progress with no new report for 15 seconds is removed,
  and `reset()` removes it. The React `GhosttyTerminal` takes an `onProgress` prop.
- Clipboard writes from programs (OSC 52, iTerm2's OSC 1337 Copy, kitty's OSC 5522) behind the page's consent:
  `ITerminalOptions.allowClipboardWrite(request)` returns true to write now, false to refuse, or a promise to ask the
  person first. Without it nothing is written, as before. While it is set and the page has `navigator.clipboard`, DA1
  reports the clipboard feature (`CSI ? 62 ; 22 ; 52 c`). Writes to the X11 selection or primary clipboard are
  unsupported; text/plain, text/html and image/png are written, together.
- Search with libghostty-vt's own search, over the screen and the scrollback: `Terminal.findNext(needle)` steps up into
  history, `findPrevious(needle)` back down, and `clearSearch()` ends it. The selected match becomes the selection and
  is scrolled into view; `onSearchResults` reports `{ index, total }`. ASCII letters match either case.
- Copy puts plain text and HTML, with the theme's palette, on the clipboard: through the browser's copy event (Cmd+C on
  macOS, the context menu), on select, and from `copySelection()`. The text is Ghostty's: soft-wrapped rows joined,
  trailing blanks dropped, wide characters and graphemes whole.
- `ITerminalOptions.allowUnsafePaste(text)` decides a paste that could run commands: true pastes it, false drops it, a
  promise asks the person first.
- Types `ScreenRange`, `ScreenCell`, `SearchResults` and `InputSource` are exported.

### Changed

- **Breaking:** the selection is libghostty-vt's (docs/adr/031). Ghostty's rules decide what a pointer selects: click
  counts by time and distance, words and lines, a cell once a drag passes 60% of it, Alt for a block, and scrolling
  while a drag is past the top or bottom edge. The selection stays on its text as output scrolls and as scrollback is
  pruned.
- **Breaking:** `select(column, row, length)`, `selectLines(start, end)` and `getSelectionPosition()` use buffer rows
  (0 is the oldest scrollback row), as xterm.js documents, instead of rows of the viewport. Both ends of
  `getSelectionPosition()` are included. `selectAll()` selects the scrollback too.
- **Breaking:** a paste that could run commands (a newline without bracketed paste, `ESC[201~` with it) is refused and
  a console warning says why, unless `allowUnsafePaste` allows it. `Terminal.paste()` used to send it with newlines
  turned into carriage returns.
- **Breaking:** `InputHandler`'s eighth parameter is `onPaste(text)` instead of `onCopy()`, and its `onData` callback
  receives where the input came from.
- While a program reports the mouse, a press is the program's and selects nothing; Shift selects. It used to do both.
- `OutputFormat` and `UnderlineStyle` (`terminal-screen-emulator`) and `CellFlags` (`browser-terminal`) are const
  objects instead of TypeScript enums, as the other `browser-terminal` enums became in 1.0.0. The names and values are
  the same, and `OutputFormat` is still the type of a format; a numeric enum's reverse lookup (`OutputFormat[0]`) is
  gone.
- Built with TypeScript 7.0.2. The sources run as written: Node 24 and Bun execute `src/` with no build step
  (docs/adr/030).

### Removed

- **Breaking:** `SelectionManager` and `SelectionCoordinates` are no longer exported; the selection lives in the
  engine.

### Fixed

- Canvas 2D no longer leaves faint lines where cleared rows were, after `ESC[2J` or any redraw, at device pixel ratios
  where a row is a fractional number of pixels (1x and 1.25x with the default line height). Every fill now lands on
  device pixels, as the WebGL2 renderer's do. In Chromium, a cleared screen of truecolor rows kept 4,754 visible pixels
  at 1x and keeps none.
- Text the engine writes for the pty reaches `onData` as text: a paste of non-ASCII text and a title report with
  non-ASCII characters used to arrive one char per UTF-8 byte, which a host writing the string as UTF-8 mangled.
- A mouse report no longer clears the selection; only typing does, as in Ghostty.

### Security

- A paste through the browser's paste event (Ctrl+V, Cmd+V, the context menu, a mobile keyboard) was bracketed without
  sanitizing, so clipboard text holding `ESC[201~` ended the bracket and the rest ran as typed input. Every paste now
  goes through `ghostty_terminal_paste()`, which refuses it.

## [1.0.0] - 2026-12-03

The first stable release, on the first stable libghostty-vt. From here a breaking change to this package's public API
takes a major version.

### Changed

- **The engine is libghostty-vt 1.0.2**, the latest release of its first stable line, and the WebAssembly module is
  the release's own `ghostty-vt-1.0.2-small.wasm`, byte for byte: built, signed and published by Ghostty, checked here
  against its minisign signature and `SHA256SUMS`. `wasm/release.json`, shipped in the package, records the release,
  its tag and commit and the module's SHA-256. Until now the module was built here with Zig from a commit on Ghostty's
  `main` (`09557e91d`, 2026-08-10). Decision record: docs/adr/029.
- The C ABI layer is generated from the release (`src/wasm/abi.ts`, `scripts/generate-abi.ts`): every exported
  function typed for WebAssembly, every enum, the integer `#define`s, every struct layout and size and every callback
  signature, from the module's own manifest (`ghostty_type_json()`) and the headers at its tag. The loader checks
  each export's parameter count and refuses a module of another major version. Run-time layout discovery and the
  hand-copied enums are removed; `test/release.test.mts` checks the module against its record and the ABI against
  the module.
- `Ghostty.fromInstance({ exports })` and `new RenderState({ exports })` no longer take `typeLayouts`, and a loaded
  instance carries the module's `version` instead.
- The enums `browser-terminal` exports (`GhosttyResult`, `KeyEncoderOption`, `Key`, `CellWide`, `Mods`, …) are frozen
  objects of the engine's own values instead of TypeScript enums. Every name is kept. Two sets of values moved in 1.0:
  `GhosttyResult`'s errors are negative, and `KeyEncoderOption` starts at 1. Code that uses the names is unaffected;
  code that used the numbers, or an enum's reverse mapping, is not.
- `replay()` carries tab stops too: the formatter's tab-stop fix (`e523cf810`) is in 1.0.
- Rendering and replay get the formatter's fixes since the old pin: a pending wrap, the cursor in origin mode, blank
  cells and erased backgrounds, and each cell's hyperlink (docs/adr/027, amendment of 2026-12-03).
- Kitty inline graphics is documented as out of reach: no wasm32-freestanding build of libghostty-vt includes it,
  ours before included ("Kitty graphics need a clock", libghostty-vt `features.md`).
- `mise run wasm:update` moves to a release (the latest stable, or `-- X.Y.Z`): it verifies the module, moves
  `vendor/ghostty` to the release's tag and regenerates the ABI. `mise run wasm:build` and the Zig toolchain are gone.

- **Frames are read from the engine a row at a time** (`ROW_DATA_CELLS_RAW`, new in 1.0) instead of a cell at a time,
  by one reader the GPU frame and the Canvas rows share (`vt/row-cells.ts`). A full 200×50 frame of plain text reads in
  13.3 ns per cell against 144.8 in 0.9.0, a style per word in 70.1 against 196.7, an agent's UI in 44.2 against 151.6
  (`scripts/bench-render-state.ts`, `docs/performance.md`). The packed cells' bit positions come from the loaded
  module's manifest, as `render.h` asks.

### Fixed

- The Canvas renderer, copying a selection, link detection and `buffer.active.getLine()` no longer lose the last cells
  of a row on the screen that holds wide characters. The Canvas rows were read cell by cell and counted a wide
  character's column twice, so `漢字abcdef` in 10 columns lost `ef` (in 0.9.0 too). Rows are now read by column.
- Scrollback keeps the lines asked for. libghostty-vt's byte limit, 10,000 bytes by default and a single page in
  practice, applied first, so a browser terminal with the default `scrollback: 10000` kept about 800 lines at 80
  columns (in 0.9.0 too). A line count now lifts the byte limit and the lines decide; 0 keeps none, as
  `maxScrollbackLines` and `mirrorScrollback` always said. One rule for both surfaces: `src/wasm/terminal.ts`.

## [0.9.0] - 2026-12-03

### Added

- `TerminalScreen.replay()`: a self-contained VT sequence that reconstructs the terminal, its modes and cursor as well
  as its cells. Written to any terminal of the same size, it leaves that terminal where this one is.

### Fixed

- A client that attaches to an idle full-screen program no longer shows a second cursor. The session host's replay
  (`TerminalSessionHost.serialize()`, now `screen.replay()`) carried only the cells after RIS, which shows the cursor
  again, so the cursor the program hid was drawn after the last cell. It now carries the modes that differ from their
  defaults (cursor visibility, the alternate screen, mouse tracking, bracketed paste, application cursor keys), the
  scrolling region and the cursor's position, so a reattached client also encodes keys and mouse as the program asked.

## [0.8.0] - 2026-11-28

### Added

- `onAttach` on `<GhosttyTerminal>`: the host attached this client and its screen is drawn, after the first connect
  and after each reconnect. A caller that says the terminal is away, after a close that reconnects, can say it is back
  here. The frames are applied by `applyServerFrame` (`src/react/server-frame.ts`), as before.

## [0.7.1] - 2026-11-26

### Fixed

- Copying a selection no longer adds a space after each wide character (an emoji, a CJK character). A cell of width
  0, a wide character's second half (Ghostty's spacer tail), adds nothing. `selectedLineText` is the rule.

## [0.7.0] - 2026-11-26

### Added

- **Watchers** (the protocol's rule 5): `attach` takes `watch: true`. A watcher receives the decided grid, the replay
  and every frame after them, and nothing it sends reaches the pty: `TerminalSessionHost` drops its `input` and
  `kill`, and never counts its proposals, even when it is the only client attached. With no other client attached the
  grid stays as it was, so only clients that may type decide the size. A client's first attach fixes it. This is
  Zellij's `zellij watch` (0.44.0). tmux's `attach -r` differs: a client with `ignore-size` sizes the window when
  every attached client has the flag.
- **`<GhosttyTerminal watch />`**: attaches as a watcher, takes no input (`disableStdin`), and sends nothing after its
  attach.
- **`<GhosttyTerminal onClose shouldReconnect />`**: `onClose` hears each close of the session's socket, its code and
  reason, before any reconnect; `shouldReconnect` returning false stops reconnecting after that close, as
  react-use-websocket's option of the same name. Without it the component reconnects after every close, as before.
  `reconnectsAfter(close, delay, shouldReconnect)` is the rule.
- **`linkSchemes`** terminal option: a link opens only when the WHATWG URL parser reads one of the listed schemes
  (`['https']`), at the one place a click opens a link. `linkOpens(uri, schemes)` is the rule. Default unchanged:
  every link opens.

### Changed

- `<GhosttyTerminal>` reconnects with backoff and jitter by default. The first reconnect comes within 100 ms, each
  later one waits a random time below a ceiling that doubles up to 5 s (`reconnectDelay`, AWS's "full jitter"), the
  count starts again once a session attaches, and a waiting reconnect goes at once when the browser comes back online.
  It waited a fixed 1500 ms. `reconnectDelayMs` still sets a fixed wait, and 0 still turns reconnecting off.
- `TerminalSessionHost` drops `input` and `kill` from a client that has not attached; it used to forward them.

### Fixed

- The protocol's frames call `input` and `output` text, as the engine treats them (a string it encodes as UTF-8),
  not "byte-exact (latin1 string)".

## [0.6.0] - 2026-11-06

### Added

- **Snapshot restore**: `Ghostty.restoreTerminal(bytes)` returns
  `{ terminal, consumed }`. It decodes a Ghostty snapshot (`GHOSTSNP`) through
  its FINISH record (`ghostty_snapshot_decoder_new_buf` + `_decode` +
  `_get(SOURCE_OFFSET)`, `snapshot.h`). `consumed` marks where the snapshot
  ends, so the rest of a stream, such as Rex's `rex.data.terminal.v1`, can be
  passed to `terminal.write()`. Tested against a recorded Rex stream.
- **Window title reports are opt-in**: `ITerminalOptions.titleReport` (default
  `false`) and `Terminal.setTitleReport()` wrap
  `GHOSTTY_TERMINAL_OPT_TITLE_REPORT`. The option is reapplied after `reset()`.

### Changed

- **WASM rebuilt from the pinned Ghostty** (`vendor/ghostty@09557e9`). The
  previously shipped binary predated the pin. A clean rebuild is reproducible
  (sha256 `7cf0d42c…`). It adds the snapshot and continuation C API.
- **`CSI 21 t` is no longer answered by default** (vendor/ghostty@38e891e6c).
  A program could set a window title and read it back into the pty as input,
  which allowed command injection. Set `titleReport: true` only for programs
  you trust.
- **`getMode`/`setMode`** now use `terminal_get(DATA_MODE)` /
  `terminal_set(OPT_MODE)` with `GhosttyTerminalModeConfig`. Upstream removed
  `ghostty_terminal_mode_get`/`_mode_set` (vendor/ghostty@cfc19e805). The
  public methods keep their signatures. Code that called the removed WASM
  exports directly must switch to them.

## [0.5.0] - 2026-09-19

### Changed

- **Trusted Publishing retry**: the repository remains pinned to Bun 1.4.2 and
  this package continues to require Bun `>=1.4.2`. The release retries the
  complete version-driven npm OIDC path after configuring publisher trust.
- No public API or WASM changes from 0.3.2.

## [0.4.0] - 2026-09-19 (unpublished)

### Changed

- **Automated public distribution**: stable manifest version changes on `main`
  now publish through npm Trusted Publishing, bind an immutable package tag to
  the release source, and wait for public registry visibility before dependent
  packages continue.
- No runtime API or WASM changes from 0.3.2; this minor release validates the
  repository's version-driven distribution path.

## [0.3.2] - 2026-07-30

### Changed

- **Structural fix for the resize feedback class ([architecture](../../docs/architecture.md#geometry-ownership))**:
  the terminal now builds its own subtree — a library-owned root `div`
  (borderless, padding-free, `100%×100%`, `overflow:hidden`) inside the
  consumer's host, with the canvas **absolutely positioned** inside it, out of
  the measured layout flow. The `ResizeObserver` observes the root and consumes
  `contentBoxSize` straight from the observer entry (no
  `getBoundingClientRect`/`getComputedStyle` re-derivation), reacts one
  `requestAnimationFrame` later (no layout writes during observer delivery),
  and carries a divergence breaker that suspends reactions and logs loudly if
  monotonic growth is ever observed again. The consumer's element is never
  styled and is left exactly as found on dispose.
- **The consumer sizes the host.** The React host no longer sets inline
  `width/height: 100%` — inline styles beat classes, so the default was
  silently overriding consumer sizing (e.g. Tailwind `h-64`), masked until the
  canvas left the layout flow, then surfacing as a blank 0-height terminal.
  `Terminal.open()` now warns loudly when the host measures 0×0 instead of
  rendering nothing silently.
- **Nerd Font default stack**: new exported `DEFAULT_FONT_FAMILY` (local Nerd
  Fonts → `ui-monospace`/Menlo/Consolas → `monospace`) replaces bare
  `monospace` as the default. eza/lsd/p10k emit Private Use Area glyphs that
  generic `monospace` renders as tofu; canvas `fillText` falls back per glyph,
  so the stack costs nothing when no Nerd Font is installed. Cell metrics are
  measured with the same stack, so measurement and paint cannot disagree.
  Overridable via `fontFamily` as before.

### Fixed

- **Runaway canvas growth on bordered hosts** ("ResizeObserver loop completed
  with undelivered notifications"): `readHostContentBox()` subtracted padding
  but not borders from `getBoundingClientRect()` — which returns the BORDER
  box — so on a bordered host the canvas surface was painted 2px taller than
  the space inside the border, growing the host, re-firing the host
  `ResizeObserver`, and diverging indefinitely. Borders are now subtracted
  alongside padding — and the structural change above makes the whole class
  unrepresentable regardless of measurement correctness.
  Entirely client-side — the server-decided grid (the geometry-authority design) was never involved.
  Regression test in `test/geometry.test.mts`.

## [0.3.1] - 2026-07-29

### Changed

- **vendor/ghostty bumped to `6ad1fe7d8`** and adapted to an upstream **breaking
  C ABI change**: `GhosttyTerminalOptions` was deleted, so
  `ghostty_terminal_new` is now `(allocator, &handle, cols, rows)` and scrollback
  moved to `ghostty_terminal_set(OPT_SCROLLBACK_MAX_LINES)` (upstream commit
  `03d5fa268`). No change to this package's public API. WASM ~696 KB, exports
  still 187, zig still 0.16.0.
- New upstream options surfaced in `vt/enums.ts`: `SCROLLBACK_MAX_BYTES` (27),
  `SCROLLBACK_MAX_LINES` (28), `DESKTOP_NOTIFICATION` (29), `PROGRESS_REPORT`
  (30). The last two are unwired effects — see `NEXT.md`.

### Fixed

- Submodule tooling: `wasm:update` now uses the submodule CLI (`submodule sync` +
  `update --remote`) instead of plumbing inside the submodule, `.gitmodules`
  declares `branch = main`, and the section name finally matches its path. The
  vendor tree keeps full history on purpose, and every bump prints the C-API
  commit list for the pin range so an ABI removal is read rather than debugged.

## [0.3.0] - 2026-07-27

Terminal geometry and session state get a single authority (the geometry-authority design). The
symptom was a cursor rendering mid-prompt; the cause was four channels
converging on one stateful VT engine with no owner.

### Added

- **`./protocol`** — the session wire contract, shipped so consumers never
  re-derive it: `attach` carries the client's viewport PROPOSAL, the host
  answers with a `geometry` DECISION, and decisions travel in-band with output
  so a resize orders against the bytes around it. `arbitrateGeometry()`
  implements tmux's `window-size` vocabulary once (`latest` degrades to
  `smallest` above one attacher — every client must be able to show the grid).
- **`./server`** — `TerminalSessionHost`: sole writer of the pty `winsize`,
  mirror VT engine per session, and RIS-prefixed **serialized screen replay**
  instead of a raw byte slice. Takes an injected `PtyHandle`, so it is
  runtime-agnostic and carries no session policy.
- **`./react`** — `<GhosttyTerminal />`, the batteries-included browser
  endpoint (engine lifecycle, socket, reconnect, proposal/decision loop). React
  is an optional `peerDependency`; only this entry point needs it.
- **`./geometry`** — `TerminalGeometry`, one owner per terminal for cell
  metrics, the grid, and the canvas box. `Terminal.applyGeometry(decision)` and
  `Terminal.onProposal` are the new authority-aware surface.

### Changed

- The renderer no longer measures the font or computes the canvas box; it reads
  both from `TerminalGeometry`. `Terminal.resize()` no longer writes
  `canvas.width` (it used to overwrite the renderer's DPR-correct box *without*
  DPR and reset the 2D transform).
- Cell advance is measured fractionally over a 32-char run instead of
  `ceil(measureText('M'))` (~11% narrower cells, more columns), and row height
  uses an explicit `lineHeight` option (default 1.2) instead of a bare `+2px`.
- Backing store is rounded to integer device pixels.

### Removed

- **`FitAddon` (breaking, no shim)** — it was a second geometry authority that
  measured the host and called `resize()` itself, and it reserved 15px for a
  DOM scrollbar that was never built (the scrollbar is an on-canvas overlay),
  permanently costing ~2 columns. Standalone use is now one line:
  `term.onProposal(p => term.applyGeometry(p))`.

## [0.2.0] - 2026-07-24

### Added

- **VT effect callbacks from JS — no `WebAssembly.Function` needed**
  (`src/wasm/fn-table.ts`, `src/browser-terminal/vt/effects.ts`): a ~50-byte
  synthetic wasm module wraps a JS function as a typed wasm function and
  installs it into the exported `__indirect_function_table`; the index is
  passed to `ghostty_terminal_set()` as the C function pointer. Wires
  `WRITE_PTY` / `BELL` / `TITLE_CHANGED` / `PWD_CHANGED`. Shells and TUIs
  that probe via DSR (`ESC[6n`) no longer hang — responses flow
  `WRITE_PTY → onData → PTY`.
- **WriteBuffer** (`src/browser-terminal/write-buffer.ts`): port of
  xterm.js's inbound write queue (FIFO, 12 ms time-sliced async drain,
  per-chunk callbacks). Makes re-entering `write()` from event handlers
  structurally safe; `write(data, cb)` now honors xterm.js async semantics.
- **Engine paste safety** (`src/browser-terminal/vt/paste.ts`):
  `Terminal.paste()` is encoded via `ghostty_paste_encode` (strips unsafe
  control bytes incl. embedded `ESC[201~` bracket-escape injection, wraps
  under mode 2004, `\n`→`\r` otherwise). New `Terminal.isPasteSafe()`
  pre-check for UI confirmation prompts.
- **Engine mouse encoding** (`src/browser-terminal/vt/mouse.ts`):
  `MouseEncoder` wraps `ghostty_mouse_encoder_*`, synced from live terminal
  state per event. Adds UTF-8 (1005) / URxvt (1015) / SGR-Pixels (1016)
  support, viewport clamping, same-cell motion dedup, and the Alt modifier
  (all missing from the deleted hand-rolled SGR/X10 encoder).
- **Module docs**: `src/browser-terminal/AGENTS.md` — the five module
  invariants plus a capability map (header → official example → external
  spec → status) for every libghostty-vt surface.
- Tests: `test/browser-terminal-effects.test.mts` (7 suites; runs under
  Node and Bun) — DSR/bell/title/pwd effects end-to-end, paste safety
  matrix, mouse wire formats, WriteBuffer semantics, fn-table recycling.

### Changed

- **Extracted into `@gkoreli/ghostty-vt-js`** (same day, post-0.2.0 features):
  the VT engine + both TS surfaces moved out of `ghostty-mcp` into this
  dedicated package. Import paths: `@gkoreli/ghostty-vt-js/browser-terminal`,
  `@gkoreli/ghostty-vt-js/terminal-screen-emulator`, `@gkoreli/ghostty-vt-js/wasm`.
- **vendor/ghostty bumped** `15264856f` → `4c725242b` (2026-07-24, 397
  commits); Zig toolchain 0.15.2 → 0.16.0; `ghostty-vt.wasm` rebuilt
  (143 → 187 exports, ~555 KB → ~688 KB). All existing enum values
  unchanged (upstream appends only).
- **terminal.ts split**: viewport scrolling extracted to
  `viewport-scroller.ts` (position, smooth-scroll animation, post-write
  anchoring) and scrollbar visibility/fade/drag-suppression to
  `scrollbar-overlay.ts`. `Terminal.viewportY` is now a readonly accessor.
- Title, pwd, and bell are now effect-driven; per-write polling and the
  bell byte-sniff (which false-positived on OSC-terminating BEL) are gone.

### Fixed

- `InputHandler` never disposed its `KeyEncoder` — a WASM handle leak on
  every terminal close. Both encoders are now freed on dispose.
- Wheel scrolling accumulates against the in-flight animation target
  instead of the raw position, so successive ticks compound smoothly.

### Removed

- Dead resize-era `writeQueue`/`flushWriteQueue` (zero push sites).
- Hand-rolled SGR/X10 mouse encoding and JS-side mouse-mode queries.

## [0.1.0] - 2026-05-17

Initial package: AppleScript bridge CLI + MCP server (`list`/`read`/`send`/
`spawn`/`action`/`serve`), `terminal-screen-emulator/` headless VT screen,
and `browser-terminal/` — the interactive canvas terminal bootstrapped from
coder/ghostty-web and re-shaped onto Ghostty's C ABI with our own
`ghostty-vt.wasm` build (the original MCP design, the effect-callback design).
