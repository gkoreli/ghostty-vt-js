# ADR-038: From a fast engine to a terminal in use

**Status:** Proposed, 2026-12-22. A starting record: it holds evidence, candidate gaps and open questions. **It decides
nothing yet.** Each decision gets added here, or gets its own record, once it is made.

**Continued** in [ADR-038.1](038.1-what-people-build-around-it.md), 2026-12-23: newer evidence and proposals.

## Intent

An engine on a stand can be excellent and still take nobody anywhere. This record asks what stands between this
library's measured performance and a terminal that someone relies on to get a job done, and how that should steer what
we work on next.

In this repository's terms:

| | What it is | Who owns it |
|---|---|---|
| **Engine** | libghostty-vt: parsing, terminal state, widths, encoding | Ghostty; we run its signed release (ADR-029) |
| **Drivetrain** | Bindings, write queue, renderers, session host, protocol, React component | This package |
| **Car** | An application a person or an agent uses for a job, with login, a list of sessions, processes that stay alive, notifications | Applications, by our own boundary ([architecture](../architecture.md#package-boundaries)) |

The distinction is wider than performance. A component can be fast, correct and well tested while the whole that
someone needs doesn't exist, or fails between two components.

## How to read the evidence

- **Verified**: read in the source at `6bc8d52` (1.11.1), or observed by running it. Runs say so. For another project it
  means read in its public source at the linked commit. None of those projects was built or run.
- **Derived**: calculated from published numbers, not measured.
- **Hypothesis**: plausible, and not reproduced or measured. Don't cite these as findings.

## Context: the engine without the car

**Verified**

- The boundary is deliberate. `docs/architecture.md` leaves process selection, authentication, authorization and
  retention to applications. ADR-033.1 says "primitives, not products", and judges a primitive by "how many
  compositions it makes short".
- The repository holds no application that uses the session host, protocol and browser terminal together for daily work.
  `ghostty-mcp` uses the package, but only its headless screen (`packages/ghostty-mcp/src/core/terminals.ts`).
- The demos show parts. The local [demo server](../../packages/ghostty-vt-js/demo/server.ts) starts a new process per
  WebSocket and kills it on disconnect. The [session demo](https://gkoreli.github.io/ghostty-vt-js/#sessions) replays
  recorded output through a live terminal. `demo/no-viewers.ts` runs a real PTY with no viewer.
- Use has found design gaps before. ADR-027 began with a misplaced cursor in a real prompt, whose cause was that nothing
  owned the terminal's geometry. ADR-037's pilot in another application showed that a terminal's reply must be told
  apart from a keystroke, which became `onPtyData`.
- Recent `perf` commits changed the drivetrain (loading, queueing, rendering, memory), not the engine. The open question
  is therefore whether the drivetrain is being measured and tried as a whole, not whether it gets attention.

**Hypotheses**

- One complete application in daily use would show which work matters sooner than more component work would.
- Without one, we can't tell whether our primitives make compositions short, which is ADR-033.1's own test.

## Context: who uses it today

**Verified** (2026-12-22, from public sources only)

| Project | What it builds | How it uses this package | Version |
|---|---|---|---|
| [pika](https://github.com/minhuw/pika/tree/546189643fd09c90a42164f6e752fa8825eda355) | A control plane for a coding agent: browser, desktop app and a daemon | In the application: the browser terminal, and a headless one in the daemon | 1.11.1 |
| An unreleased open-source workspace, not named here | Shells shared by a command line, a browser and a notes application | In the application: the engine only, headless. It draws its own canvas | 1.11.1 |
| [terminus](https://github.com/foliageSea/terminus/tree/6b510c1f18512e89ee79e51ce901ca6e84001ecf) | A desktop terminal with SSH | In the application: the browser terminal | 0.6.0, [patched](https://github.com/foliageSea/terminus/blob/6b510c1f18512e89ee79e51ce901ca6e84001ecf/patches/%40gkoreli__ghostty-vt-js%400.6.0.patch) |
| [xiaok-cli](https://github.com/kaisersong/xiaok-cli/tree/8ab371ba6471c57fcae75728761b491688d62643) | An AI assistant, CLI and desktop | In tests only: it reads the screen its CLI drew | 0.5.0 |
| [webtty](https://github.com/jesse23/webtty/blob/1c945ca9981e8668e220bb7bd3efaa8d9bdd5d75/docs/adrs/041.client.libghostty-vt.md) | A terminal in a browser tab | Declined the package and copied `src/wasm/fn-table.ts`, with attribution | Before 1.0 |

- Two more evaluated it and chose something else: [yaa](https://github.com/tebben/yaa/blob/aa90576f12df2ecb33a13bf53a5d03847c83fcb0/docs/decisions/0017-terminal-xterm-first.md)
  ("a one-maintainer project on a pre-1.0 build") and
  [rweb](https://github.com/lexlapax/rweb/blob/20988bbfcda7bf810ab61422a731e2fd927ef8fc/docs/PLAN.md) (a fallback it
  didn't need).
- None was found using `/server`, `/protocol` or `/react`.
- None had opened an issue or a pull request here. Their workarounds were found by reading their code.
- The search sees public, indexed repositories only. npm's download counts can't be attributed to any of these projects.

**Hypothesis**

- The person we serve best today builds a workspace around long-lived terminals, often for coding agents. They already
  own login, processes and UI, and need terminal state they can trust on the server and on the screen. Three
  applications are too few to settle it.

## Candidate gap 1: we measure the parts, not the path

**Update, 2026-12-23.** `scripts/bench-path.mjs` now measures a key press through a real session host and back to the
screen, streaming panes, a flood and a terminal's first frame ([ADR-040](040-pay-for-what-changed.md)). It ends when the
frame is submitted: GPU completion, the display and a real network are still not measured. The rest of this section
describes 1.12.0.

**Verified**

- [performance.md](../performance.md) measures parsing, session ingest and reattach, engine start-up, frame reads and
  memory, each on its own, and says what each leaves out: drawing, PTY, network or GPU completion.
- It publishes no time from a key press to the changed screen. `docs/comparison.md` says the renderer metrics don't
  establish input-to-pixel latency.
- ADR-033.1 sets five targets, "each measured end to end". `docs/` has no published result for any of them.
- The hooks for most stages exist: `onPtyData` when input leaves the terminal, the `write` callback and `onWriteParsed`
  after parsing, `onRender` after a draw. None of them reports GPU completion or when the display shows the frame.
- `scripts/check-scrollback.mjs` and `scripts/bench-startup.mjs` already drive Chromium, so there is a precedent for a
  browser harness.

**Derived**

- Scaling the 8 MiB styled workload (Node 24, 64 KiB chunks), a 4 KiB update parses in about 0.04 ms, against about
  0.09 ms in xterm.js. A 60 Hz display shows a frame every 16.7 ms. At that size the parser's lead is too small to
  notice. The estimate ignores the fixed cost of small writes. Large output, and many sessions on one host, are
  different cases.

**Hypotheses**

- For someone typing, the network, the wait for a frame and drawing cost more than parsing. No stage has been measured
  in one run.

## Candidate gap 2: nothing slows a producer when a viewer falls behind

**Update, 2026-12-23.** Closed. A viewer notices lost output ([ADR-039](039-nothing-goes-missing-unnoticed.md)), and one that
falls behind skips to the current screen, or the program waits for it if the pty can pause
([ADR-041](041-a-session-keeps-its-viewers-pace-and-size.md)). The rest of this section describes 1.12.0.

**Verified in the source**

- `TerminalSessionHost.ingest()` returns nothing and hands every chunk to every client. `TerminalClient.send()` returns
  `void`, so a client can't report that it is behind or that a frame was lost.
- `PtyHandle` has `write`, `resize` and `kill`, and no way to pause. The protocol has no acknowledgement frame. The
  React component writes output frames without a completion callback.
- `write-buffer.ts` leaves out xterm.js's flow control because "our transport (WebSocket → the host application)
  applies backpressure upstream". A browser's `WebSocket` doesn't: it ["doesn't support
  backpressure"](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API) (MDN).
- The queue has no limit. xterm.js discards data past a
  [50 MB limit](https://xtermjs.org/docs/guides/flowcontrol/), and our own `/xterm` adapter bounds its queue before the
  terminal is ready (8,192 operations or 4 MiB).
- `docs/getting-started.md` doesn't tell embedders what to do when a send fails or a client falls behind.

**Verified by running it** (2026-12-22, Bun 1.4.5, macOS arm64, loopback)

The real session host, with the demo server's wiring: `ws.send(JSON.stringify(frame))`, result ignored. One client
attached, stopped reading (Bun's `ws.pause()`), and resumed after the burst. The burst was numbered 77-byte lines in
64 KiB chunks, yielding to the event loop after each.

| Burst | Most data waiting in the socket | Output frames dropped | Lines missing at the client | Screens agree |
|---:|---:|---:|---:|---|
| 8 MiB | 7.7 MiB | 0 of 128 | 0 of 109,056 | Yes |
| 64 MiB | 16.0 MiB | 765 of 1,023 | 651,780 of 871,596 | No |

- Bun [drops a message](https://bun.com/docs/runtime/http/websockets#backpressure) and returns `0` once a connection has
  more than `backpressureLimit` waiting, 16 MB by default. The demo server ignores that result.
- The connection stayed open and later output arrived as usual. Nothing told the client that output was missing.
- The host's own screen was correct throughout.
- Separately, `WriteBuffer` accepted 4,096 writes of 64 KiB before its first drain, with no error or signal.

So this is a correctness problem as well as a speed problem: a viewer can show a wrong screen and not know it.

**What the run doesn't show**

- It used a client that stopped completely. A slow phone or network was not tested.
- The loss comes from Bun's limit and the demo's handling of it. Another server may buffer without limit or close the
  connection instead. No other server was tested.
- A chunk lost in the middle of an escape sequence should do more damage than missing lines. Not tested.

**Hypotheses**

- On a slow link the backlog forms in the server's socket, since parsing is fast. In the page, it would form on a slow
  device with a fast link, or in a hidden tab whose timers the browser slows.
- After Ctrl+C, a viewer with a backlog would keep showing old output until it catches up, so the key would seem
  ignored.

## Candidate gap 3: the headless terminal that applications need isn't public

**Update, 2026-12-22.** `./headless` now covers every need in the table below, and our own session host and browser
terminal run on it ([ADR-033's amendment](033-headless-terminal-primitives.md#amendment-2026-12-22-the-terminal-as-built)).
It ships in 1.12.0. None of the projects has tried it yet, so whether it is enough for them is still open. The rest of
this section describes 1.11.1.

**Verified in the source**

- `./terminal-screen-emulator` writes, resizes, renders, replays and snapshots. It exposes no query replies, events,
  cells, modes or input encoding.
- All three projects above that run a terminal headless went below it:
  - pika [builds its own callback bridge](https://github.com/minhuw/pika/blob/546189643fd09c90a42164f6e752fa8825eda355/packages/pika-node/src/ghostty.ts#L95)
    and copies ABI constants and struct offsets.
  - The unreleased workspace imports `installEffects` and `pasteText` from `dist/` by file path, because the package's
    `exports` block them.
  - xiaok-cli [imports the private WASM loader](https://github.com/kaisersong/xiaok-cli/blob/8ab371ba6471c57fcae75728761b491688d62643/tests/support/ghostty-vt.mjs#L9)
    the same way.
- We go below it too. `TerminalSessionHost` uses an internal `createScreen` with an `install` hook, and imports its
  effects and theme from `browser-terminal/` (`server/queries.ts`). Twelve of our test files use
  `test/headless-terminal.ts`, which builds a browser terminal and fakes the parts that need a page.

ADR-033 already sketched the module that would replace these. Set against what the projects built:

| Need | Who built it | In ADR-033's sketch |
|---|---|---|
| The engine's replies to queries, as bytes for the PTY | pika, the workspace | Yes, `onReply` |
| Paste by the engine's rules | The workspace | Yes, `paste` |
| Title changes | pika | Yes, an event |
| Cells with their colors, to draw or to check | The workspace, xiaok-cli | In part. It doesn't say that a span carries its column and width, or that a row with only a background color is kept |
| Create a terminal without waiting, once the module is compiled | pika, the workspace | No. `createHeadlessTerminal` is asynchronous |
| A replay with history that fits a size limit | [pika](https://github.com/minhuw/pika/blob/546189643fd09c90a42164f6e752fa8825eda355/packages/pika-node/src/snapshot.ts#L209) | No. `replay()` takes no limit. It carries the history the terminal keeps, though its documentation said otherwise |
| The cursor's shape in a replay | [pika](https://github.com/minhuw/pika/blob/546189643fd09c90a42164f6e752fa8825eda355/packages/pika-node/src/snapshot.ts#L103) | No, and today's `replay()` loses it |
| Focus reports, and whether the program tracks the mouse | The workspace | No |

**Verified by running it** (2026-12-22, Bun 1.4.5, macOS arm64)

- After `CSI 5 SP q` (a blinking bar), `replay()` written to a new terminal shows a blinking block. A client on another
  engine version gets the wrong cursor when it attaches.
- `render(OutputFormat.Html)` drops the color of a row that has a background and no text. ANSI output and `replay()`
  keep it.

**Smaller gaps in the same projects** (both closed on 2026-12-23, by
[ADR-041](041-a-session-keeps-its-viewers-pace-and-size.md) and [ADR-042](042-appearance-is-a-value.md))

- **Who owns the size.** In pika [typing claims it](https://github.com/minhuw/pika/blob/546189643fd09c90a42164f6e752fa8825eda355/docs/specs/NODE.md#L248)
  and other viewers follow. We have no such policy: `latest` becomes `smallest` with two interactive clients. pika tells
  typing from focus and mouse reports with a regular expression, although `onPtyData` labels them.
- **Appearance after `open()`.** pika reaches into the renderer to change a theme and to redraw when a font loads late.
  terminus patches in a transparent background. 1.11.1 supports none of these.

## Relation to ADR-037

ADR-037 already proposes some of this: a "bounded queue, backpressure" for live interactive viewers (section 5), and
publishing "input-to-paint" and "time to stable output" (section 8). This record adds evidence that the second gap loses
output today, and asks where both belong in the order of work. Whether they stay here or move there is question 7.

ADR-037 would try skipping ahead on read-only previews first. pika already does it for interactive viewers: it numbers
its output, and a viewer that fell behind continues from a snapshot that carries the number it was taken at.

## Options at the time of writing

**For the path.** Measure one key press through every stage (input, host, process echo, delivery, parse, draw), locally
and with added network delay, and publish the time of each stage.

**For a viewer that falls behind**

| Option | For | Against or unknown |
|---|---|---|
| **Treat a failed send as a lost connection.** The application closes the socket; the client reattaches and gets the current screen. | Needs no protocol change. The React component already reconnects. | Relies on each application. Doesn't bound the page's queue. Skips output. |
| **Acknowledge and pause.** The client acknowledges parsed output and the host pauses the process, as [xterm.js's guide](https://xtermjs.org/docs/guides/flowcontrol/) describes. | Loses nothing. | One slow viewer slows the program for everyone. Bun 1.4.5's PTY has no `pause`; node-pty's does. |
| **Skip to the latest screen.** Stop sending to a viewer that is behind, then send it a snapshot. | Never blocks the process. Fits ADR-033.1, direction C. | The viewer loses the scrollback between. ADR-037 would try it on read-only previews first. |

These can be combined, for example by kind of viewer. Applications already use each of them (verified in their source):

- **Pause.** terminus [pauses the PTY](https://github.com/foliageSea/terminus/blob/6b510c1f18512e89ee79e51ce901ca6e84001ecf/src/main/terminal/terminalService.ts#L151)
  above 500 KiB of unacknowledged output. It has one viewer per terminal.
- **Pause, then disconnect.** webtty, on its own engine binding,
  [pauses only when every viewer is behind](https://github.com/jesse23/webtty/blob/1c945ca9981e8668e220bb7bd3efaa8d9bdd5d75/docs/adrs/048.webtty.output-flow-control.md),
  and closes a viewer more than 16 Mi characters behind, which reconnects. It also measured gaps and reordering past
  the same 16 MB limit in Bun's `ws` replacement.
- **Skip.** pika [never pauses](https://github.com/minhuw/pika/blob/546189643fd09c90a42164f6e752fa8825eda355/docs/specs/NODE.md#L250).
  Past 1 MiB queued it drops that viewer's queue, and sends a snapshot once the backlog drains. The unreleased workspace
  keeps one frame in flight and only the newest screen waiting.

**Hypothesis:** the right policy follows from how many viewers a session has, so the library should supply the mechanism
(numbered output, acknowledgement of what was applied, a bounded queue, continuing from a snapshot) and the application
should choose the policy.

**For the car.** Pick one job and build the smallest complete version that someone uses every day, then let its problems
order the work here. Two candidate jobs from existing records:

- Resume a session on another device and approve an agent's command from a phone (ADR-033.1's table).
- Find the last failed command in one of six panes after a reconnect (ADR-037's "first product test").

## Questions to decide

1. Which job comes first, and who uses it daily?
2. Where does that application live: an example here, a separate repository, or an existing application that adopts the
   package? This package must not absorb login, process policy or product UI.
3. Should work on a component need a measured problem in the whole path first? What is exempt: correctness, security,
   following upstream?
4. Which moment ends "key press to screen", given that a page can't see when the display shows a frame?
5. When a viewer falls behind, what must it never lose, and may it ever slow the process? Does the answer differ for the
   person typing, a watcher and an agent? **Answered by ADR-041:** its typing and the current screen, and only while every
   viewer is behind. It is the same for all of them.
6. Which part of gap 2 is the library's job, and which is the application's to handle with our documentation?
   **Answered by ADR-041:** all of it, with one option for how late is too late.
7. Do gaps 1 and 2 stay in this record, become amendments to ADR-037, or get their own? Gap 3 belongs to ADR-033.

## Evidence still needed

- Gap 2 with a slow link instead of a stopped client, in a real browser, and on a second WebSocket server.
- The delay between Ctrl+C and a quiet screen during a flood.
- One key press measured through every stage, on a desktop and on a phone.
- The needs of gap 3 confirmed by the projects' authors. So far they are read from code.

## References

- ADR-027 (session authority), ADR-029 (the engine's releases), ADR-033 (headless primitives), ADR-033.1 (north star),
  ADR-037 (terminal documents); `docs/architecture.md`; `docs/performance.md`; `docs/comparison.md`.
- Source: `src/server/index.ts`, `src/server/queries.ts`, `src/protocol/index.ts`, `src/react/index.tsx`,
  `src/react/server-frame.ts` (now `src/client/frames.ts`), `src/terminal-screen-emulator/emulator.ts`, `src/browser-terminal/write-buffer.ts` and
  `demo/server.ts` in `packages/ghostty-vt-js`.
- MDN, [WebSocket API](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API). xterm.js,
  [Flow control](https://xtermjs.org/docs/guides/flowcontrol/). Bun,
  [WebSocket backpressure](https://bun.com/docs/runtime/http/websockets#backpressure).
