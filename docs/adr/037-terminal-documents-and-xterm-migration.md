# ADR-037 · A terminal document that survives a changing screen

**Proposed · 2026-12-11**
**Decision requested** — Give commands an identity independent of the viewport. Use that identity in an optional document API, an accessible review view and a narrow xterm.js adapter. Validate each against real applications before making a compatibility promise.

## The experience we want

An agent runs `bun test` in one of six panes. One test fails. The agent prints another 20,000 lines while a teammate reconnects on a narrower display. Either person can jump to **the last failed command**, hear its outcome, select the diagnostic and copy the same evidence. An agent can ask for the same result without scraping pixels. If the output has expired, everyone sees “Exit 1 · output expired.” Nobody copies the next command by mistake.

This is the first product test. It gives us a reason to solve identity, retention, keyboard access and reconnect together. It also gives a useful result before the remote protocol changes.

[ADR-033](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/033-headless-terminal-primitives.md) proposed reusable headless values. [ADR-033.1](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/033.1-terminal-as-a-value-north-star.md) proposed a portable session, including state synchronization, accessible HTML and web distribution. [ADR-035](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/035-shell-integration-from-the-engines-prompt-marks.md) already made shell events and navigation real. This record supplies the missing contract between a **command that happened** and **content that can still be read**. It leaves the earlier accepted decisions in force.

## Tenets

**[Keep the native API uncompromised](../architecture.md#keep-the-native-api-uncompromised).** Design `@gkoreli/ghostty-vt-js` around terminal behavior. Use
`/xterm` to make migration inexpensive. Native features can ship without an xterm.js equivalent.

An adapter can present a command as a row while the row exists. Once that row is evicted, a row
number alone cannot tell a person or an agent which command failed. Keeping command identity separate
from screen position lets native clients retain the outcome and report that the output expired.
Making the row the identity would impose one integration's limitation on every consumer.

**Review question** — Would we want this exact behavior if the xterm.js adapter disappeared tomorrow?
If yes, name the native use case and test it independently. Otherwise keep the translation in the
adapter. When translation would break a native guarantee, document the gap and show the native path.
The [migration examples](#3-make-migration-cheap-at-the-boundary) apply that rule to real integrations.

1. **One interpreter.** Ghostty parses, answers terminal questions, tracks cells and determines widths. No second escape parser, synthetic grid or independently maintained array of prompt markers.

2. **Positions expire.** A cell can move, disappear or acquire different text. Each reference declares its lifetime and how it fails.

3. **Evidence has an owner.** The runtime exposes observations. Hosts choose recording, redaction, retention, permissions and sharing. An exit code, a parser diagnostic and an agent requesting approval have distinct sources.

4. **One truth, several views.** A GPU frame, a spoken summary, an agent response and an HTML transcript can share command identity. Each reader requests only the data it needs.

5. **Preserve the common path.** No per-command archive, per-cell copy or tracker on the ordinary follow-output path. Opt into a bounded index or an accessible view. Native imports must stay free of adapter code, types and runtime dependencies.

6. **Measure the user's task.** Bytes parsed, first useful paint, time to find an error and usable screen-reader navigation answer different questions. A claim must name the workload it passed.

7. **Observing a terminal must never change its behavior.** A tracked cell can change how an erased row reflows.
Check the next write, resize and PTY replies with each reader absent and present. [ADR-044](044-observation-independence.md)
defines the review rule and conformance cases.

## 1. Decide what a reference means

The [xterm.js shell integration discussion](https://github.com/xtermjs/xterm.js/issues/5807) exposes two different needs. Applications want command features, and a reconstruction must preserve enough meaning to rebuild them. [VS Code](https://code.visualstudio.com/docs/terminal/shell-integration) supplies navigation, decorations, sticky commands and quick fixes above the emulator. Reuse the lower-level facts across consumers. Leave the UI and interpretation of particular tools to them.

| Value | Identity and lifetime | Owner |
| --- | --- | --- |
| Command | Session ID, stream epoch and increasing command ordinal. A resize or a reconnect to the same continuous stream preserves it. | A single host, or a local document owner for a standalone terminal |
| Live location | Engine instance, originating screen, two tracked cells and the revision last validated. Resolve to inclusive screen cells, oldest row first. | Engine bindings, explicitly released |
| Captured output | Immutable bytes or text with a format, source revision, completeness and retention handle. Text and original PTY bytes are different formats. | Opt-in host store |
| View | Visible interval, folded blocks, decorations, focus, selection and follow state. | Each viewer independently |

**Baseline.** In [1.9.1](https://github.com/gkoreli/ghostty-vt-js/tree/ghostty-vt-js-v1.9.1), [shell.ts](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/packages/ghostty-vt-js/src/domain/shell.ts) assembles OSC 133 steps. `onShellStep`, `onCommandEnd`, `isAtPrompt`, `scrollToPrompt` and `selectOutput(row)` exist in the [browser terminal](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/packages/ghostty-vt-js/src/browser-terminal/terminal.ts). The original completion event carries nullable command text, nullable exit code, error and caller-supplied times. It has no durable ID or saved output. [ADR-031](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/031-selection-search-paste-from-the-engine.md) already gives the engine ownership of selection and search.

**First implementation.** After attach, `terminal.trackCommands({ sessionId, epoch, capacity })` observes future starts and gives each a bounded, local identity. `terminal.commands?.last({ outcome: "failed" })` can resolve metadata after the screen rows are gone. The index keeps no output. A new observation requires a fresh epoch after a reset, restore or replay. Cross-device command identity still depends on the host assigning IDs and retaining evidence.

**Longer-term API sketch** — names are illustrative. Start by indexing completion events and reading output. Defer folding and diagnostics until range validity is measurable.

```ts
const failure = terminal.commands.last({ outcome: "failed" })
if (failure) {
  const output = failure.output.resolve()
  if (output.kind === "live") {
    view.select(output.range, output.revision)
  } else if (output.kind === "captured") {
    review.show(output.text, output.completeness)
  } else {
    review.showStatus(output.reason)
  }
}
```

- Keep the existing `Command` value. Add identity and output references in a separate optional index. Derive duration from the same monotonic clock when available. Unknown exit status stays unknown. Never infer the command from a prompt regex or keystrokes.

- Accept shell-reported command lines as untrusted metadata. Provide an explicit integration for other protocols such as VS Code OSC 633. A TUI or uninstrumented shell still offers row review and ordinary selection.

- On the host, order shell steps with the output that caused them. Assign an ordinal once on a real output-start step. A repeated prompt cannot create a command. A replacement start interrupts an unfinished command. An orphan end cannot complete another command. Distinguish an interrupted run from a reported failure.

- A single write can contain multiple commands. Copy event payloads inside callbacks, then publish after the parser returns. **Do not pin the final cursor for every callback.** Resolve actual marks through native queries. If two identical commands cannot be associated unambiguously, expose metadata only. Prove this case before shipping live command ranges.

- Keep a bounded set of requested live handles. Dispose on eviction, unsubscribe, reset and handle replacement. Keep immutable command facts only for the retention period the host chose. No default capture of secrets, typed input or entire scrollback.

### Movement, deletion and overwrite

[Ghostty 1.1.0](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/terminal.h#L3646-L3678) can track a cell through page mutations. [The tracked-reference contract](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/grid_ref_tracked.h) ties it to its original screen and can return `NO_VALUE`. The reference preserves a location. A carriage return followed by new text can change its contents in place.

| Change | Required result |
| --- | --- |
| Append, scroll or reflow | Resolve again, validate the command association and update the range. Reflow alone keeps the ID. |
| Alternate screen becomes active | The primary location is temporarily hidden. Never interpret its row in the alternate buffer. |
| One endpoint pruned | Report partial only for a provable surviving portion. Otherwise report unavailable. Never silently select a suffix as complete. |
| Text overwritten, stale revision or ambiguous marks | Revalidate the selected region including its interior. Use a verified capture or return changed or unknown. Equal endpoints alone prove nothing. |
| Both endpoints evicted | Keep allowed metadata. Return expired or an explicitly retained capture. |
| Restore, replay, new process | Release old handles. Rebind only with continuous host identity and verified marks. A new process starts a new epoch. A gap is explicit. |

A revision is a committed mutation boundary, including geometry changes. A copy, selection or decoration must check its expected revision at use. A view may fold output in a separate review document. Folding cannot move PTY cells, change mouse coordinates or change what a running application believes fits. Shared annotations reference a command ID and a validated text revision. Each viewer decides whether to display them.

This borrows versioned models and [edge stickiness from Monaco](https://microsoft.github.io/monaco-editor/typedoc/enums/editor_editor_api.editor.TrackedRangeStickiness.html) and [deletion-aware position mapping from CodeMirror](https://codemirror.net/docs/ref/#state.MapMode). A terminal has no general text-edit log. Native references and explicit uncertainty replace assumptions about document edits.

## 2. Make history an explicit contract

**Requested physical rows, retained physical rows and logical records are three different counts.** One record may wrap over several rows. A spinner can overwrite one row a hundred times. TCP chunks and Podman callbacks do not define records.

[The public option](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/terminal.h#L2349-L2373) specifies an estimate. [The page list](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L8064-L8133) removes complete pages. Its [own regression test](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L12460-L12491) illustrates why crossing the target can leave fewer rows than requested. Page size depends on layout. A correction of 52 lines would fit one sample.

**Reproduction.** Write zero-based decimal numbers 0 through 32,767, each followed by CRLF, into 32 rows. The cursor occupies the last blank row. A strict 1,000-row history contains 31,737 through 32,736 inclusive. With the signed 1.1.0 engine and xterm.js 6.0.0, the final depths repeated at one, 64 and 32,768 records per write. The range column samples each of the last 1,024 one-record writes.

| Columns | xterm depth | Ghostty depth at target 1,000 | Observed range | Ghostty depth at target 2,000 | Newest 1,000 rows verified |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 80 | 1,000 | 649 | 428–1,000 | 1,795 | 1,000 |
| 120 | 1,000 | 948 | 618–1,000 | 1,714 | 1,000 |
| 200 | 1,000 | 859 | 770–1,000 | 1,783 | 1,000 |

At 120 columns the first native row was 31,789. Searching for error 31,750 would miss it. The wider budget allowed a read-only projection to match **every** reference row and all 32 screen rows in all nine cases. It costs memory and keeps older content reachable through native operations. Doubling the target provides no general guarantee.

**Shipped in [1.9.1](https://github.com/gkoreli/ghostty-vt-js/pull/73).** Read actual depth from the engine. In the active buffer, `baseY` is the first live row and `viewportY` is the first visible row measured from the oldest survivor. Internally the renderer measures up from live. The conversion is `max(0, baseY - floor(distanceFromLive))`. The alternate screen has no history. While reading history, track the first visible cell around an ordered write or reflow. If evicted, clamp to the oldest survivor. A terminal replacement abandons that position. No pin is needed at the live tail.

**Wrap direction.** Keep both [engine flags](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/screen.h#L276-L288)
on native buffer lines. A single logical line can span history and the live screen, and either neighbor
may be unavailable. Reading the flags from each row preserves this information even at the boundary.
Query them together on inspection. A renderer drawing cells does not need them. Only the adapter maps
the continuation flag to [xterm.js `isWrapped`](https://xtermjs.org/docs/api/terminal/interfaces/ibufferline/#iswrapped).
See [the four-column example](../getting-started.md#read-wrapped-lines).

**Exact log requirement.** Retain framed records at the source, keyed by stream epoch and sequence. Bound both count and record size. Apply the same visible interval to search, copy, export and accessibility. Clear invalidates old IDs and in-flight deliveries. A generic VT clear and a log reset have different semantics. For a strict physical-row API, all operations including native selection, search, wrapping and snapshots must respect the same boundary. Keep the native target honest until that invariant holds. Consider an upstream exact-trim primitive if a consumer needs it. [ADR-029](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/029-track-libghostty-vt-stable-releases.md) keeps the signed release and generated bindings intact.

## 3. Make migration cheap at the boundary

**Make the native API the package root.** The proposed root `@gkoreli/ghostty-vt-js` resolves to the same runtime and declarations as `/browser-terminal`. Existing imports continue to work. Headless, React and session host consumers retain their dedicated entries. New terminal features start in the native model, with no obligation to implement an xterm equivalent.

**Keep `@gkoreli/ghostty-vt-js/xterm` optional.** The adapter may import the native module. The native module must never import the adapter or require xterm packages at runtime. When an application already defines its own terminal interface, implement that interface directly. Use the adapter for an embed that wants to keep its xterm-shaped calling code. Either can ship first. A compatibility module adapts a declared subset of public behavior and exposes unsupported capabilities explicitly. [Restty already does this](https://github.com/wiedymi/restty/blob/8113ff459b736d325a8952a9061d35cf61070d3c/playground/content/docs/xterm-compat.mdx). Our reason to build one is verified behavior in actual integrations.

```diff
-import { Terminal } from "@xterm/xterm"
+import { Terminal } from "@gkoreli/ghostty-vt-js/xterm"
```

That is the target for an embed with engine initialization handled, compatible assets and no unsupported addons. [npm aliases](https://docs.npmjs.com/cli/v11/using-npm/package-spec/#aliases) select a registry package. [Node exports](https://nodejs.org/api/packages.html#subpath-exports) select a path inside it. npm's package-argument parser rejects `npm:@gkoreli/ghostty-vt-js/xterm`. The [1.9.1 manifest](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/packages/ghostty-vt-js/package.json) has no root or compatibility entry. The [new manifest](../../packages/ghostty-vt-js/package.json) adds both. A separately published root shim could support aliases later. That would also require CSS resolution and independent addon compatibility. Defer another package until demand justifies its release contract under [ADR-0001](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/0001-bun-monorepo.md) and [ADR-0002](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/0002-version-driven-releases.md).

| Consumer | What the integration already handles | Smallest credible change |
| --- | --- | --- |
| [VS Code-style IDE](https://code.visualstudio.com/docs/terminal/shell-integration) | OSC 633, command navigation, decorations, links, accessible views | Start with recorded command fixtures. Map trusted shell events and ranges before attempting an IDE renderer swap. |
| [Coder workspace](https://github.com/coder/coder/blob/e4dcd234dafb5e9b1e93648be68798b22e340b43/site/src/modules/terminal/WorkspaceTerminal.tsx) | Fit, fallback rendering, Unicode, links and binary input | Change the terminal factory in one workspace page. Exercise resize and reconnect against its existing transport. |
| [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator/issues/6238) | Retained panes, replay, selection internals, parser hooks, WebGL leases, clipboard, input routing | Implement its existing [AttachableTerminal](https://github.com/OrchestratorInc/agent-orchestrator/blob/5718da3c8c579b0a812200ac9d43215a00b12e56/frontend/src/renderer/hooks/useTerminalSession.ts#L34-L71) behind a flag. Keep the daemon, ring and mobile client untouched. |
| [Electerm SSH](https://github.com/electerm/electerm/blob/9ea97f10a691b29aa4d45255d2b19f21e296395a/src/client/components/terminal/xterm-loader.js) | Dynamic loading of terminal CSS and addons | Adapt the loader for one profile. Test binary mouse input, IME, paste, focus, disconnect and high latency. |
| [Podman Desktop logs](https://github.com/podman-desktop/podman-desktop/blob/3bdff47ac5dba3934f9f32646e6b18361fe09725/packages/renderer/src/lib/container/ContainerDetailsLogs.svelte) | Shared [terminal window](https://github.com/podman-desktop/podman-desktop/blob/3bdff47ac5dba3934f9f32646e6b18361fe09725/packages/renderer/src/lib/ui/TerminalWindow.svelte), CSS, fit, search, clear and a resize on data | Trial one read-only log tab. Preserve the existing shell, Kubernetes terminals and xterm fallback. |

### What to support and what to decline

- **First contract** — Constructor options with documented defaults, open once, readiness or explicit preloading, bounded pre-open writes, ordered strings and byte arrays, `writeln`, parsed callbacks, resize, focus, disposal and the active buffer. Disposal while loading must release resources and suppress stale callbacks. Unsupported options must be detectable.

- **Second contract** — Provide native equivalents for fit, links, search and selection with fixture tests. [xterm's FitAddon](https://github.com/xtermjs/xterm.js/blob/6.0.0/addons/addon-fit/src/FitAddon.ts) calls private renderer services. Reuse proposals and host decisions from [ADR-027](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/027-terminal-geometry-session-authority.md) and [ADR-027.1](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/027.1-terminal-layout-feedback-isolation.md). A stand-alone view can adopt its own proposal. The adapter must never introduce a second grid authority.

- **Hard boundary** — No counterfeit `_core`, silent parser-hook success, pixel-perfect DOM promise or automatic compatibility with arbitrary addons. Declare gaps for events, `onBinary`, inactive buffers, serialization, screen-reader mode, clear semantics and keyboard policies. [xterm markers](https://xtermjs.org/docs/api/terminal/interfaces/imarker/) have a disposal contract. Test it before exposing them.

- **Startup** — The native [browser entry](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/packages/ghostty-vt-js/src/browser-terminal/index.ts) loads WASM asynchronously. Verify the actual packaged asset path, offline start, [production CSP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src#unsafe_webassembly_execution), failure and fallback. Never broaden an application's policy silently.

### Two upstream proposals

**Agent Orchestrator first.** [Issue 6238](https://github.com/OrchestratorInc/agent-orchestrator/issues/6238) explicitly requests a renderer experiment. Coordinate with its assignee. The [current component](https://github.com/OrchestratorInc/agent-orchestrator/blob/5718da3c8c579b0a812200ac9d43215a00b12e56/frontend/src/renderer/components/XtermTerminal.tsx) uses private selection services, CSI handlers, binary input and synchronized-output logic. Use the native browser API directly. Reuse the existing React application and session hook. Explain how the signed artifact plus verified pin satisfies the intent of their build requirement and confirm they accept that tradeoff.

One native requirement surfaced in the pilot. AO treats a terminal reply as distinct from user input even if both contain identical bytes. A reply keeps a hidden pane responsive. A keystroke must respect the pane's visibility and the viewer's role. The native [`onPtyData` event](../getting-started.md#forward-terminal-replies-separately-from-user-input) labels outgoing data at its producer. The older `onData` stream omits that information. Never infer permission from the bytes, subscribe twice to the same stream or trust a remote client's claimed input source.

Prove `hasMeasuredGrid` before the first PTY size, parsed callbacks in replay order and `prepareForActivation()` after the intended viewport has actually painted. The existing render loop does not fire `onRender` for each frame. Measure `seq 1 100000` at their 1600 × 1000 window, full-screen redraw and typing during output. Record last byte, last parse, final stable frame and focus separately. Keep xterm until the existing behavior tests and accessibility checks pass.

**Podman Desktop next.** [The offer to test in xterm.js #5686](https://github.com/xtermjs/xterm.js/issues/5686#issuecomment-6269538992) concerned earlier work with Coder's ghostty-web. Treat it as an invitation to ask. Compare stock xterm, xterm with redundant fit calls removed and Ghostty under the same scheduling. Exercise search, selection, clear during outstanding writes, container switch, theme, resize, long wrapped lines and keyboard review. Include the production build. A result on this tab applies to this tab.

## 4. Use the document to make the terminal accessible

Provide a keyboard-accessible review surface alongside the live terminal. Start with a real DOM representation of visible text and a bounded path into older rows, accessible names for input, explicit focus transfer and a reliable return to the prompt. Keep this available for shells without OSC 133, raw logs and alternate-screen programs. [xterm's accessibility implementation](https://github.com/xtermjs/xterm.js/blob/6.0.0/src/browser/AccessibilityManager.ts) is the baseline to compare against.

When semantics are available, add headings for commands, previous and next failure actions, current command status, expandable output and links to diagnostics supplied by a host. A failed command with missing text can still announce “Command failed, exit 1.” A missing exit code must never become “passed.”

- Use [disclosure controls](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/) with explicit expanded state. Keep the focused item stable during live updates and announce expiry. No focus stealing on attach, replay or background completion.

- Apply [status-message guidance](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html) to short outcomes. Keep reviewable text separate from announcements. A [log](https://www.w3.org/TR/wai-aria-1.2/#log) suits ordered additions. A TUI repaint is a replacement. Never speak every frame, replay old alerts or announce the same event twice.

- Test a quiet prompt, noisy build, progress rewrite, unmarked SSH session, full-screen editor and expired result. Use keyboard alone, VoiceOver and NVDA with supported browser or Electron versions. Measure task success, time to the first failed command, duplicate announcements and focus restoration. Preserve the accessible fallback until these tasks pass.

## 5. Synchronize only what the reader needs

[The session host](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/packages/ghostty-vt-js/src/server/index.ts) already feeds the mirror, broadcasts output and flushes eligible query replies in order. It negotiates deferred replies, watch mode and geometry. Mirror scrollback defaults to zero. [ADR-032](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/032-input-widths-reattach-by-ghosttys-rules.md) permits an engine-version-matched snapshot. [Replay](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/packages/ghostty-vt-js/src/terminal-screen-emulator/emulator.ts) reconstructs the screen with known omissions including history. A snapshot can preserve prompt marks present in the mirror. It cannot recover external IDs, expired text, host policy or a dead process.

[Mosh's paper](https://mosh.org/mosh-paper.pdf) motivates switching to newer display state when a connection falls behind. First ship a **read-only preview**. Skipping arbitrary VT input on an interactive replica would desynchronize modes, queries, cursor state, partial escape sequences and future parsing.

| Reader or condition | Candidate delivery | Must survive |
| --- | --- | --- |
| Live interactive | Ordered output, bounded queue, backpressure | Input order, effects, parser continuation, geometry and history contract |
| Burst with a healthy link | Batch available output, coalesce paints | Every byte and parse acknowledgement, synchronized-output boundaries |
| Slow preview | Latest screen or diff against an acknowledged baseline | Revision, grid, full refresh on mismatch, explicit history availability |
| Background pane | Opt-in progress, status, command references and unread counts | A cursor for resumable events, no input or query replies from observers |
| Reconnect | Compatible checkpoint plus ordered suffix, else self-contained replay | Epoch, sequence, geometry, retained range, gap indication and query ownership |
| Read-only share | Sanitized HTML or a rendered screen under host policy | No implied PTY access, no effect execution or clipboard replay |

**Protocol experiment.** Negotiate capabilities and carry session epoch, ordered sequence, geometry generation and baseline revision. Acknowledge applied state. Reject stale diffs. Request a fresh baseline on a gap or geometry mismatch. Coalesce only replaceable presentation updates. Keep ordered command outcomes and other durable events on a separately resumable path with explicit gap reporting. A snapshot at sequence N resumes at N + 1. Replaying effects must never trigger a second PTY response, clipboard action or notification. An interactive client may transition only with a restorable parser checkpoint and an unbroken suffix.

Inject disconnects inside OSC, split UTF-8, synchronized output, resizes and alternate-screen transitions. Compare the next write and query reply as well as the screen. Bound bytes in flight, track resync frequency and test high latency and bandwidth limits. Defer predicted input until a separate design proves safe echo and correction behavior.

## 6. Make a TUI embeddable on the web

Offer a reference composition over the existing session host. A product may wrap it as `serveTerminal({ command, renderer, reconnect })`. Keep the reusable boundary small.

```ts
// Proposed composition. The application creates and authorizes the process.
const pty = await host.openApprovedProgram(request)
const session = await serveTerminal({ pty, renderer: "auto", reconnect: true })
```

The host owns program choice, isolation, identity, access, quotas, persistence, approval and process lifetime. The runtime handles input translation, geometry, browser rendering, terminal-state negotiation and opt-in review. Preserve the clipboard consent boundary and [platform touch gestures](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/034-touch-by-the-platforms-gestures.md). A detached watcher cannot write to or resize the PTY. A restored view must disclose whether its process is live, restarted or gone.

## 7. What to borrow and what to test

| Source | Lesson for this design |
| --- | --- |
| [xterm.js flow control](https://xtermjs.org/docs/guides/flowcontrol/) and [Ghostty VT](https://ghostty.org/docs/vt) | Keep write completion distinct from presentation. Use native state and effects for correctness, with queue pressure measured at the embedder. |
| Kitty [keyboard](https://sw.kovidgoyal.net/kitty/keyboard-protocol/) and [graphics](https://sw.kovidgoyal.net/kitty/graphics-protocol/) | Test negotiated modifiers, releases and text separately. The pinned freestanding WASM build lacks usable Kitty image support. An exported symbol alone does not justify advertising the capability. Measure idle wakeups and input latency alongside throughput. |
| [Restty](https://github.com/wiedymi/restty) and its [shaping design](https://github.com/wiedymi/restty/blob/8113ff459b736d325a8952a9061d35cf61070d3c/docs/internals/shaping.md) | Its WebGPU/WebGL2 approach and TypeScript shaper map glyph clusters to originating cells. Compare Arabic and Indic text, emoji, fallback fonts, cursor splits, selection, startup, device loss and battery use against our browser-shaped runs. Keep [ADR-036](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/036-ligatures-by-joined-runs.md) until measurements justify the cost. |
| [tmux](https://github.com/tmux/tmux/wiki/Getting-Started), [Zellij](https://zellij.dev/documentation/session-resurrection.html) and [WezTerm](https://wezterm.org/multiplexing.html) | Distinguish attaching to a running process, resurrecting a layout and restoring a terminal view. Model each status explicitly. |
| [Rex](https://www.superlogical.com/rex/docs/what-is-rex), [Herdr](https://herdr.chefgroep.nl/docs/agents/) and [cmux](https://cmux.com/docs/notifications) | Link attention events to a specific pane and command. Tell a reported agent lifecycle event apart from an inference based on screen text. Keep orchestration in the application, consistent with [ADR-025.1](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/025.1-ghostty-mcp-north-star.md). |
| [asciicast v3](https://docs.asciinema.org/manual/asciicast/v3/) and [Chrome DevTools Performance](https://developer.chrome.com/docs/devtools/performance/reference) | Associate output, resize, markers and elapsed time on a trace. Make a command seekable from a checkpoint. Keep payload capture opt-in and offer timing-only diagnostics by default. |

Keep the [ABI and effect boundaries](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/026-browser-terminal-architecture.md), [renderer interface](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/028-gpu-renderer-seam.md), [engine-independent GPU core](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/028.1-hand-roll-with-references-engine-blind-core.md) and [synchronized frame hold](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.9.1/docs/adr/028.2-synchronized-output-frame-hold.md). Feed views typed data after a committed mutation, outside parser callbacks. Compare renderer backends with the same VT trace and font. No backend migration is authorized by this record.

## 8. Test and adoption order

1. **Land history correctness separately.** Prove actual depth, following live, anchoring through a prune, reflow, reset, history erase and screen switch against real WASM. Compare every retained row with the expected content. Reject fabricated rows and fixed padding constants.

2. **Build two fixtures in parallel with the first integration.** A small embed exercises the proposed public subset. An Agent Orchestrator spike exercises a real retained pane. Convert verified common behavior into the adapter. Treat every unimplemented method as a documented gap.

3. **Deliver one complete document task.** Find and copy the last failure by keyboard, screen reader and agent after a resize and reconnect. Repeat with a partial result, missing OSC marks, overwritten output and an expired capture. Require zero incorrect command associations. If a reference cannot be proven, return unavailable.

4. **Try a slow observer and a web-hosted TUI.** Compare against ordered output. Require the same foreground state, exactly one query reply where required, bounded queues and explicit gaps. Keep the existing protocol as the fallback.

5. **Publish measurements only after reproducing them in the target.** Use matched grids, themes, fonts, traces and app versions. Randomize order, report cold and warm runs, median and p95, memory including WASM and GPU, input-to-paint and time to stable output. Publish losses and missing functionality. No claim of universal improvement follows from a parser benchmark.

**Performance evidence so far.** In a separate warm Node 24 arm64 experiment at 120 × 32, 32,768 synthetic log records ran through xterm.js 6.0.0 without a DOM and through Ghostty’s queued VT handle. The median of five process medians from submission through the final parse callback was 22.93 vs 21.33 ms for one plain record per write, 22.16 vs 5.41 ms for 64 at a time, and 31.07 vs 21.40 ms for colored Japanese text in batches of 64. The single-record result varied between runs. These timings exclude fitting, IPC, browser effects, layout and paint. They cannot predict Podman or Agent Orchestrator speed. Never wait for 64 records to show a quiet log.

**Costs and open decisions.** Live validation can be expensive on long output. Captures require storage, redaction and deletion. An accessible DOM consumes memory. Compatibility adds a second API to maintain. Before accepting this record, settle the minimum adapter surface with one consumer, whether host captures are ever needed by default, and which native query can prove the association between multiple command ends and their ranges in one write. Defer each new wire format, public package and renderer to a focused follow-up decision.
