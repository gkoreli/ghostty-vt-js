---
title: Terminal geometry and session-state authority
date: 2026-07-27
status: accepted
author: Goga Koreli
parent: 026-browser-terminal-architecture.md
tags: [ghostty-vt, terminal, geometry, architecture, single-source-of-truth]
---

# ADR-027: Terminal Geometry and Session-State Authority

## Context

A user-visible symptom exposed a structural gap: with a powerlevel10k prompt
(`➜  project  mainline$ ✗24 ?63`) the terminal cursor rendered
*on top of* the fourth character instead of at the end of the line.

Investigation showed this is not a rendering bug, a font bug, or a VT engine
bug. It is a **coordinate-system disagreement**: the shell computed its prompt
layout and absolute cursor moves (`CSI n G`) for one terminal width while our
engine applied them at a different width. Chasing the symptom would have
produced a patch; the cause is that **terminal geometry and session state have
no single authority.**

This ADR records the fault-line analysis, the precedents we follow (native
terminals and tmux), and the target architecture.

### The concrete bug that surfaced it

An original host integration had this ordering (pre-fix):

```ts
terminal = new Terminal({ fontSize: 12, cursorBlink: true })   // defaults 80×24
terminal.onResize(({cols, rows}) => sendFrame({kind:'resize', cols, rows}))
fit.fit()      // fires onResize with the real fitted size
connect()      // socket created AFTER
```

`sendFrame` is guarded by `socket?.readyState === WebSocket.OPEN`. At
`fit.fit()` time the socket is `null`, so the frame is **silently dropped**.
`connect()` then sends `{kind:'attach', sessionId}` with no dimensions, and the
server spawned the PTY with `request.cols ?? 120, rows ?? 32`
(in the original host session registry).

Net effect for *every session*: the engine and canvas run at the fitted size
while the PTY stays at 120×32, permanently, unless a later `ResizeObserver`
happens to fire. Fire-and-forget geometry over a socket that may not exist yet
is not a typo — it is what "no authority" looks like in code.

### Fault lines (all evidence-confirmed)

Four channels converge on one stateful VT engine with no owner and no ordering:

1. **Spawn geometry** — server invents `120×32` when the client doesn't say.
2. **Live output** — server → client, ordered.
3. **Replay snapshot** — server → client on attach.
4. **Resize control** — client → server, out-of-band, unacknowledged.

Consequences observed:

- **Replay is a blind character slice.** `terminalSession.service.ts:199`:
  `record.scrollback = (record.scrollback + data).slice(-512 * 1024)` — a
  UTF-16 slice at an arbitrary offset, replayed into the engine on attach.
  Past 512 KB (fast: agent TUIs redraw constantly) the replay almost certainly
  **begins mid escape sequence** and carries none of the state (modes, SGR,
  alt-screen, cursor) the discarded prefix established. It can also split a
  surrogate pair. Every remount is a chance to corrupt terminal state.
- **Control ops bypass the data FIFO.** All bytes flow through `WriteBuffer`
  (async, time-sliced); `Terminal.resize()` mutates the engine synchronously.
  Bytes produced under the old geometry, still queued, get parsed under the new
  one.
- **Replay/live interleaving.** `attach()` sets `record.sink = sink` and *then*
  returns the snapshot for the route to send; output arriving in that window can
  reach the client ahead of the replay it precedes.
- **Pixel-box geometry is equally unowned.** `addons/fit.ts:28` reserves
  `DEFAULT_SCROLLBAR_WIDTH = 15` for a DOM scrollbar that was never built (the
  scrollbar is drawn on-canvas, `renderer.ts:940`) — ~2 columns lost forever.
  `renderer.resize()` sizes the canvas DPR-correctly, then `Terminal.resize()`
  overwrites `canvas.width` *without* DPR (also resetting the 2D transform),
  self-healing a frame later via the renderer's `needsResize` check. Two owners
  of one box. Cell metrics inflate the remainder: `Math.ceil(measureText('M'))`
  (~11% too wide at 12px) and `+2` px per row of anti-aliasing padding.

Six files in `browser-terminal/` derive geometry independently today
(`terminal.ts` 20 references, `selection-manager.ts` 11, `renderer.ts` 8,
`ghostty.ts` 6, `addons/fit.ts` 6, `buffer.ts` 1), plus the client and host integration layers.

## Decision 1: The server is the geometry authority; clients propose

**Precedent — native terminals delegate the authoritative record to the kernel.**
iTerm2 and Ghostty have no realm split, and they do *not* keep geometry in an
app variable: the view computes the grid, one writer pushes it into the tty,
the kernel stores it and notifies the child via `SIGWINCH`. Confirmed in our own
vendor tree: `vendor/ghostty/src/pty.zig` `setSize()` → `ioctl(TIOCSWINSZ)`
(line 221) with a matching `getSize()` → `ioctl(TIOCGWINSZ)` (line 210). The
pattern is one writer, one authoritative store, readable by anyone who needs
truth — no acknowledgement protocol, because the store *is* the answer.

**Precedent — tmux has our exact topology and is server-authoritative.** Client/
server over a socket, sessions outliving clients. Clients *report* their
terminal size as an input; the server *decides* the window size and writes it
to the pane's pty, with an explicit arbitration policy when several clients are
attached (`window-size`: `smallest` default, or `largest`/`manual`/`latest`).

**Why the client cannot own it:** sessions outlive sockets; a browser refresh
re-attaches and replays. Two tabs on one session means two proposers
and no coherent answer. Arbitration is unavoidable, and arbitration requires a
single arbiter, which must be the shared realm.

**Decision:**

- **Authority: the server** (`TerminalSessionHost`), with the
  kernel's `winsize` as the physical store. It holds the decided size per
  session, arbitrates across attached clients under a named policy, and is the
  **only writer** of PTY size.
- Arbitration policy: `latest` for effectively single-owner sessions,
  falling back to `smallest` when more than one client is attached — tmux's
  default, and the only choice that guarantees every attached client can
  display the whole grid.
- **Client: proposer, never decider.** It sends a `viewport` proposal (in the
  attach frame and on re-measure) and applies whatever geometry the server
  returns. It never sets engine `cols`/`rows` from its own measurement.
- No `?? 120` default anywhere: a session with no proposal has no decided
  geometry yet, which is a state, not a number to invent.

**Consequence we get for free — ordering.** Because the decision now travels
from the server *in the same frame stream as output*, geometry changes land in
FIFO order with the bytes they apply to. The "control ops bypass the data FIFO"
fault dissolves without special-casing: geometry stops being an out-of-band
channel.

**Drift detection needs no bespoke ack.** The terminal protocol already has the
query: XTWINOPS `CSI 18 t` asks the terminal to report its size, delivered
through the `GHOSTTY_TERMINAL_OPT_SIZE` value-producing effect (unwired today —
item 1 in [`NEXT.md`](../../packages/ghostty-vt-js/NEXT.md)). Wiring it makes geometry verifiable end-to-end through
the standard channel, the way `TIOCGWINSZ` serves natively. Caveat: Bun's
`proc.terminal` exposes `resize()` but no size getter, so the kernel read-back
Ghostty enjoys is unavailable to us; the size report is the substitute.

## Decision 2: One geometry owner per terminal, not a global singleton

Geometry is **per terminal instance** — a tab can host several panes at
different sizes — so it must not be a tab-wide singleton. What is legitimately
tab-wide is the registry and sync owner.

- `TerminalGeometry` — one per terminal. Sole owner of: measured cell metrics →
  cols/rows proposal → canvas box (CSS px *and* device px). The only code that
  calls `measureText`, the only code that divides available space by cell size,
  the only code that assigns `canvas.width`. Everything else **reads** it:
  renderer, selection-manager, hit-testing, `FitAddon`.
- The former `FitAddon` is removed. The terminal observes its host and asks
  the geometry owner to re-measure; no addon calls `terminal.resize()`.
- `Terminal.resize()` stops touching `canvas.width`/`style`; the renderer owns
  the canvas box exclusively (kills the DPR double-write).
- Application registry: `sessionId → TerminalGeometry`,
  owns the proposal/apply protocol.

## Decision 3: the VT package stays dependency-injection-container-free

We considered promoting the original host dependency-injection container (~100 lines, zero dependencies,
class-as-token, `inject()`/`provide()`/`resetInjector()`) into a shared package
so the library could use the same idiom, and we considered copy-pasting it.

**Both rejected.** A DI container's value *is* its single registry — nearly all
of those 100 lines are mutable state (`singletonCache`, `factoryOverrides`,
`instantiating`). Copying it yields two registries: `inject(X)` in the library
resolves from a different `Map` than `inject(X)` in the app, and tests get two
`resetInjector()`s each clearing half the world. That is the very failure mode
this ADR exists to remove, reintroduced one layer down. (Copy-paste remains
right for *stateless* code — we did exactly that for the xterm.js `WriteBuffer`
port and `decodeLatin1`.)

Promotion was rejected as unnecessary rather than wrong: per Decision 2 the
library's geometry owner is per-instance, so it needs constructor injection, not
a container. The tab-wide registry and the server authority are application
concerns and remain in the application. Zero new
packages, zero duplication, library stays app-agnostic.

**Standing caveat:** `browser-terminal/index.ts` already keeps a module-level
singleton for the WASM instance (`ghosttyInstance` + `init()`/`getGhostty()`).
ESM module state is one-per-realm, so this works — but it fails the same way a
copied container would if `@gkoreli/ghostty-vt-js` is ever duplicated in a bundle
graph (two copies → two WASM instances, terminals silently talking to different
engines). Keep the library's singleton count at exactly one, and prefer
per-instance ownership for everything else.

## Decision 4: Replay serialized screen state, not a byte slice

Raw-byte replay cannot be made correct by trimming more carefully: a stream
truncated at a *safe* boundary still lacks the state established before the cut.

- Run a headless engine per session server-side — we already ship
  `terminal-screen-emulator` for Node, and the WASM exposes
  `ghostty_formatter_*` with ANSI output.
- On attach, emit a **valid, self-contained sequence** reconstructing the
  current screen (this is what tmux does, and what xterm.js's SerializeAddon
  does client-side).
- Fix the interleaving window: capture the snapshot and register the sink
  atomically, so no live byte can precede the replay it follows.
- Interim mitigation while this lands: trim scrollback only at
  codepoint/sequence-safe boundaries and prefix replays with a hard reset.

This also makes the server's engine a second consumer of the *decided*
geometry, which is only coherent because of Decision 1.

## Decision 5: Fix the pixel-box arithmetic while ownership is being moved

- Delete the phantom `DEFAULT_SCROLLBAR_WIDTH = 15` reservation (the scrollbar
  is an on-canvas overlay with its own `clearRect`).
- Measure the cell advance as a fraction (average a run) instead of
  `Math.ceil(measureText('M'))`; snap the grid to integer **device** pixels.
- Replace the magic `+2` row padding with an explicit `lineHeight` option.
- Keep the sub-cell remainder as a right/bottom gap (xterm.js behavior) — it
  keeps glyph geometry honest; revisit centering only as a cosmetic choice.

## Decision 6: Ship the consumer surface, not a toolkit

The geometry protocol from Decision 1 only works if *both* halves implement it
correctly. If each consumer hand-rolls the proposal/apply/arbitration logic, we
have re-created the original problem one level up: N implementations of "who
decides the size", each with its own dropped-frame bug. Before this package boundary, consumers hand-rolled engine lifecycle, socket,
fit, reconnect, and resize mirroring. That duplicated integration is where the
dropped-resize defect originated.

**Decision:** the protocol and its two endpoints ship *from this package*.
Consumers get working behavior out of the box; the wire format is an
implementation detail they never re-derive.

Export layering (each independently importable, no export forces a dependency
on the others):

| Export | Contents | Runtime |
|---|---|---|
| `./browser-terminal` | engine + canvas terminal (unchanged, framework-free) | browser/Bun |
| `./geometry` | `TerminalGeometry` — per-terminal owner (Decision 2) | any |
| `./protocol` | canonical frame types + client/server helpers for the geometry handshake and replay | any |
| `./react` | `<GhosttyTerminal sessionId … />` — engine lifecycle, socket, fit, reconnect, geometry proposal/apply | browser |
| `./server` | PTY host: spawn, the geometry arbiter (the only writer of `winsize`), headless engine + serialized replay | Node/Bun |

Constraints that keep this from becoming a framework:

- **React is a `peerDependency`, and only `./react` needs it.** The core stays
  framework-free; a Vue/Svelte/vanilla consumer imports `./browser-terminal` +
  `./geometry` + `./protocol` and writes ~30 lines of glue.
- **`./server` ships the terminal mechanics, not session policy.** PTY spawn,
  geometry arbitration, replay serialization are ours. Session registry, limits,
  titles, cwd resolution, scopes, and authentication remain the application's; it composes
  `TerminalSessionHost` inside its own registry.
- **The React component is thin and replaceable.** It owns no product decisions:
  no chrome, no styling beyond a fill-the-host canvas, `className` passthrough,
  and callbacks (`onExit`, `onTitleChange`) instead of embedded UI.

**Consequence:** a consumer wrapper collapses from roughly 130 lines of
engine/socket/fit/reconnect orchestration to a component usage plus its own
chrome. The dropped-resize bug class becomes unrepresentable in consumer code,
because consumers no longer write that code.

**Cost accepted:** the package grows a framework-adjacent export and a
Node-only export, so `files`/`exports` and the build gain entries; a React
version skew becomes possible (mitigated by a wide peer range). We take this
over N copies of the protocol.

## Consequences

**Positive:**

- One writer for PTY size, one owner per terminal for pixels/cells; "who
  decides?" has an answer at every layer.
- Geometry changes become ordered with respect to the byte stream, removing a
  whole class of parse-time skew.
- Replay becomes state reconstruction instead of stream-fragment luck; remount
  corruption goes away.
- Multi-client attach becomes correct by policy rather than by accident.
- Drift becomes *detectable* via a standard protocol query rather than silent.

**Negative / accepted costs:**

- A headless engine per session costs server memory (bounded by grid size, not
  scrollback length — cheaper than the 512 KB string it replaces).
- A round trip before the first correct geometry: the client measures a
  proposal and renders after the server's decision. Mitigated by carrying the
  proposal in the attach frame (one round trip, not two).
- `smallest` arbitration means a small second attacher shrinks everyone —
  tmux's well-understood tradeoff, and the reason `window-size` is
  configurable.
- Consumers must migrate both protocol endpoints together; partial adoption reintroduces
  competing geometry authorities and must not be released.

## Amendment (2026-11-26): a watcher never decides

A client may attach as a watcher (`attach` with `watch: true`, the protocol's rule 5). The host sends it the decided
grid, the replay and every frame after them, and drops everything it sends: its `input`, its `kill`, and its
proposals, which never count, even when it is the only client attached. With no other client attached the grid stays
as the others left it, initially the spawn size. So the decision depends on the proposals of the clients that may
type, in attach order, and on nothing else. Who attaches as a watcher is the application's to decide; the host keeps
the rule.

Prior art, read 2026-11-26:

- Zellij 0.44.0 added read-only session sharing, "without being able to affect them through keyboard/mouse input or
  window resizes" ([release notes](https://zellij.dev/news/remote-sessions-windows-cli/)). Its server keeps watchers
  apart from the clients that size the screen (`zellij-server/src/lib.rs`, `SessionState.watchers`), and a
  watcher's own size only crops and pads what is sent to it (`zellij-server/src/screen.rs`, `set_watcher_size`).
- tmux keeps a window's size when no client counts (`resize.c`, `recalculate_size`). Its `ignore-size` client
  flag is a different rule: a flagged client yields to clients without the flag, and sizes the window when every
  client has it (`ignore_client_size`; CHANGES: "Do not let read-only clients limit the size, unless all clients
  are read-only"). That suits tmux, where every client is someone at a terminal of their own. It does not suit a
  watcher, whose size would reflow the session's program while the person who types is away.
- Inside tmux the nearest case is a control-mode client, which counts only once it has set a size with
  `refresh-client -C` (`ignore_client_size`, `CLIENT_CONTROL`).
- herdr-core's attach protocol: "The last active viewer sets the size (active: it attached, typed, resized or gained
  focus); `observe` viewers never type or resize" ([schema README](https://github.com/herdrdev/herdr-core/blob/master/schema/README.md)).
- Rex (Superlogical), a multiplexer with live sharing built in: "When the clients attached to a session want
  different things for a block, such as a terminal's size, the block follows its owner. Owning a block gives no other
  rights over it." A client that never claims a block never sizes it, and a block whose owner leaves with no one in
  line is left with no owner ([Server API](https://www.superlogical.com/rex/docs/reference/api.md),
  `session.own_block`, `session.disown_block`).

## Amendment (2026-12-03): the replay carries the terminal's state, not only its cells

**Symptom.** A client that attached to an idle full-screen program (an agent CLI at its prompt) showed two cursors: the
program's own, drawn as an inverse cell, and the engine's block after the last cell. The program had hidden the
terminal's cursor (`CSI ? 25 l`); the replay began with RIS, which shows it again, and carried no modes and no cursor
position. A busy program hides it again with its next frame. An idle one sends none.

**Cause.** `TerminalSessionHost.serialize()` rendered the mirror with `ghostty_formatter_terminal_new` and every
extra left false, so the output held the cells and their styles only. The code said "`libghostty-vt` has no
state-dump API yet". That was not so when it was written (`40f9547`, 2026-09-19): the C formatter had taken
`GhosttyFormatterTerminalExtra` and `GhosttyFormatterScreenExtra` since
[`09d3ebd80`](https://github.com/ghostty-org/ghostty/commit/09d3ebd80) (2026-03-14), and the pin had them. The limitation was ours.

**Decision.** The replay is the mirror's own operation, `TerminalScreen.replay()`, and the host's `serialize()` only
calls it. The screen emulator knows which extras a reconstruction needs and why; the session protocol knows none of
it. The replay is RIS, then the formatter with `modes`, `scrolling_region`, `pwd`, `keyboard`, `style`, `hyperlink`,
`protection`, `kitty_keyboard` and `charsets`, then the cursor's position read with `ghostty_terminal_get`
(`CURSOR_X`, `CURSOR_Y`). Modes come before the cells (`TerminalFormatter.format` in `src/terminal/formatter.zig`), so
the alternate screen is entered before its cells are drawn.

Left out, each caught by the round trip in `test/replay.test.mts` (a replay written into another terminal replays
the same):

- `palette`: the formatter writes all 256 entries, the defaults included, over the viewer's theme.
- `tabstops`: at the pin (`09557e91d`) the formatter sets them by moving the cursor and writes the cells from where
  the last one left it. Fixed upstream two days later, [`e523cf810`](https://github.com/ghostty-org/ghostty/commit/e523cf810) ("move cursor home after
  formatting tabstops"), in `vt-1.0.0` and later.
- `cursor`: the formatter writes the cursor's CUP and then the scrolling region's DECSTBM, which moves the cursor
  home. Still so at `vt-1.0.2` and on `main` (2026-12-02), so the replay places the cursor itself, last.

Not carried: the primary screen while the alternate one is active (the formatter formats the active screen), and
scrollback.

**Upstream since the pin.** libghostty-vt is stable: [`vt-1.0.0`](https://github.com/ghostty-org/ghostty/releases/tag/vt-1.0.0) to `vt-1.0.2`
(2026-11-24). Its formatter takes the extras as one bitmask, `GHOSTTY_FORMATTER_OPT_EXTRAS` with
`GHOSTTY_FORMATTER_EXTRAS_ALL` ([`49fbdafd1`](https://github.com/ghostty-org/ghostty/commit/49fbdafd1)), and fixes what a replay meets: the tab stops
above, a pending wrap ([`997a2aff2`](https://github.com/ghostty-org/ghostty/commit/997a2aff2), [`f761046d6`](https://github.com/ghostty-org/ghostty/commit/f761046d6)), the cursor in
origin mode ([`23c7a3e5a`](https://github.com/ghostty-org/ghostty/commit/23c7a3e5a)), blank cells and erased backgrounds
([`152bdbc68`](https://github.com/ghostty-org/ghostty/commit/152bdbc68)) and each cell's hyperlink ([`510b253db`](https://github.com/ghostty-org/ghostty/commit/510b253db)). Moving to it
was a C ABI migration of the whole package, a change of its own; `replay()` keeps its contract through it, and
`tabstops` joins the extras then.

**Done (2026-12-03, [ADR-029](029-track-libghostty-vt-stable-releases.md)).** The package runs `vt-1.0.2`'s release
module. The replay sets `GHOSTTY_FORMATTER_OPT_EXTRAS` to `GHOSTTY_FORMATTER_EXTRAS_ALL` without `PALETTE` and `CURSOR`,
so tab stops are carried, and still writes the cursor's CUP itself, last. The round trips in `test/replay.test.mts`
pass unchanged on it.

## Amendment (2026-12-04): geometry is measured as laid out, not as drawn

**Symptom.** On a zoomable canvas, a pane is laid out at its own size and drawn under `transform: scale(zoom)`. A
terminal that attached before any frame ran (a tab not in view) told the session host a 47-column grid for a host 78
columns wide, and the host resized the pty to it; the first frame corrected it. Measured in Chromium: a 720x480 host
at zoom 0.59 proposed 49x17 before its first frame and 84x30 after.

**Cause.** The first read of the host, `readHostContentBox`, took `getBoundingClientRect()`, which is the box as
drawn, transforms applied; the `ResizeObserver` that takes over a frame later reports `contentBoxSize`, the box as
laid out. The same mix was in every pointer path: selection, links, the scrollbar and mouse reports subtracted the
canvas's drawn rect from `clientX`/`clientY` and divided by cell sizes in layout pixels. At zoom 0.59 a drag to the
fifth cell selected two, and a click on cell (6, 3) was reported to the program as (4, 2).

**Decision.** Geometry is in layout pixels everywhere, and the screen is converted at one place.
`readHostContentBox` reads the used `width` and `height` from computed style (fractional, transform-free; padding
and border subtracted under `box-sizing: border-box`), which is what the observer reports.
`TerminalGeometry.surfacePoint(surfaceRect, clientX, clientY)` turns a point on screen into the surface's own pixels
by the surface's layout size (`canvasBox()`) over its drawn size, per axis, and every pointer path goes through
`Terminal.surfacePoint`; the input handler's mouse configuration gives `gridPoint(clientX, clientY)` instead of a
screen offset. Translation and scale are covered; a rotated terminal's bounding rect is not its box, and nothing
here handles one.

**Verified** in Chromium on Canvas 2D and WebGL2 at zoom 1 and 0.59: the first proposal, a drag, a double click, a
tracked click's report, link hover and a scrollbar press are the same at both zooms.

## Amendment (2026-12-08): a cell's place on screen comes from the geometry too

**Need.** A page that draws something beside a cell (a bar beside a selection's last cell) had to divide pixels by
cell sizes itself, which this record keeps to the geometry, and the React component kept its `Terminal` in an effect,
out of the page's reach.

**Decision.** The way from a cell to the screen is the inverse of the way in, and it lives beside it.
`TerminalGeometry.cellClientRect(surfaceRect, col, row)` gives a cell's box in client CSS pixels from the canvas's
drawn rect: the grid's origin plus column × cell width, scaled by the drawn size over the layout size, per axis, so a
point inside the box maps back to the cell through `surfacePoint` and `cellAt`. Ghostty's app places its IME the same
way: column × cell width + padding, over the content scale (`src/Surface.zig` `imePoint`, 2217-2262 at vt-1.0.2).
`Terminal.cellClientRect(column, row)` takes buffer rows, as `getSelectionPosition` and `select` count them, and is
undefined for a row the viewport doesn't show. `<GhosttyTerminal onTerminal>` hands over the terminal it made once it
is open, and `undefined` before it is disposed, on unmount and before a new session's terminal. A callback rather
than a ref: the peer range is React 18 and later, where only React 19 passes `ref` to a function component, and the
terminal exists only after the engine has loaded, after the mount.

**Verified** in Chromium, Canvas 2D and WebGL2, a terminal drawn at 60% under a transform: a double click at the
center of the box `cellClientRect` gives selects that cell's word, at the bottom and scrolled 50 rows back; rows
above the viewport have no box. The React component reports one terminal per session, and each goes while it is
still open.

## Re-evaluation triggers

- We host multiple simultaneous attachers routinely → revisit arbitration
  policy (`largest` + per-client viewport cropping, as tmux offers).
- Bun exposes a PTY size getter → prefer kernel read-back over the `CSI 18 t`
  round trip for verification.
- The library grows a second legitimate tab-wide singleton → revisit Decision 3
  (promote the injector, with the shape then known).
- We add a non-browser client (native host, headless CI driver) → the proposer
  role must be specified for it too; the server authority should not need to
  change.

## References

- [`vendor/ghostty/src/pty.zig`](https://github.com/ghostty-org/ghostty/blob/main/src/pty.zig)
  — `setSize()`/`getSize()` (`TIOCSWINSZ`/`TIOCGWINSZ`, lines 210-226): the
  native precedent that the *store* is authoritative and readable, so no
  app-level ack protocol is needed. We can't read back under Bun, which is why
  Decision 1 substitutes the size report.
- [tmux `window-size` option](https://man7.org/linux/man-pages/man1/tmux.1.html)
  — the arbitration policy vocabulary (`smallest`/`largest`/`manual`/`latest`)
  we adopt verbatim; validates server-authoritative geometry for our exact
  client/server topology.
- [Why tmux constrains to the smallest client](https://stackoverflow.com/questions/7814612/is-there-any-way-to-redraw-tmux-window-when-switching-smaller-monitor-to-bigger)
  — "there would be no sensible way to display the whole window area for all
  the attached clients": the reason `smallest` is our multi-client fallback
  rather than `latest`.
- [xterm ctlseqs — XTWINOPS `CSI 18 t`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)
  — the standard size-report query that makes geometry drift detectable through
  the terminal channel; delivered via `GHOSTTY_TERMINAL_OPT_SIZE`
  (`vendor/ghostty/include/ghostty/vt/terminal.h`), currently unwired.
- [xterm.js SerializeAddon](https://github.com/xtermjs/xterm.js/tree/master/addons/addon-serialize)
  — prior art for reconstructing screen state as a self-contained sequence;
  Decision 4 moves the same idea server-side where the state actually lives.
- The original host dependency-injection container informed Decision 3. Its
  mutable registry remains outside this package rather than being shared or
  copied.
- [ADR-026](./026-browser-terminal-architecture.md) — the `WriteBuffer` FIFO
  whose ordering guarantee Decision 1 extends to control operations.
