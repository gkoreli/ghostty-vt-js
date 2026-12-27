# ADR-044 · Observing a terminal must never change its behavior

**Implemented in [1.16.0](../../packages/ghostty-vt-js/CHANGELOG.md#1160---2026-12-26).** Extends [ADR-037](037-terminal-documents-and-xterm-migration.md#tenets)
and [ADR-043](043-observing-programs-and-commands.md). The [platform tenets](../architecture.md#observation-independence)
apply to every reader, including a renderer, an agent, a search, a recorder and a session viewer.

## The counterexample

On a 4 × 4 terminal, write `abcde`, an OSC 133 C mark, then `ESC [ 2 K`, CRLF and `Z`. Resize
to 6 × 4 and ask for the cursor position with `ESC [ 6 n`. Both terminals had identical snapshots
before resize. On libghostty-vt 1.1.0, the terminal without an observer merged two hard lines
into `abcdZ` and replied `ESC [ 1 ; 6 R`. A tracked output start preserved the line break and
the terminal replied `ESC [ 2 ; 2 R`. Dropping the reader alone would leave both terminals wrong.

## Native contracts and prior art

- Ghostty's [selection guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/selection.md)
  and [tracked reference example](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/example/c-vt-grid-ref-tracked/src/main.c)
  distinguish borrowed coordinates from an owned, fallible reference. [PageList](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L1777-L1811)
  accounts for pins while reflowing a row and [deciding whether to trim a blank row](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L3537-L3559). Even a reference created only for reading can give
  a blank cell significance. The [xterm.js marker](https://xtermjs.org/docs/api/terminal/interfaces/imarker/)
  also expires when its line disappears. The SDK keeps that lifetime separate from command identity.
- Ghostty's [semantic output selection](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/Screen.zig#L3528-L3580)
  can skip leading blank lines. The [formatter](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/formatter.h)
  can measure a selection with a zero-capacity buffer. These two native operations avoid a shadow screen.
- [Node's process exit event](https://nodejs.org/api/child_process.html#event-exit) can precede the
  close of the output streams. A final write to the mirror must never reopen a path to the process.

## Decisions and their limits

1. **Preserve the hard break independent of readers.** For a width change with wrapping enabled on
   the primary screen, read the old row wrap flags in screen coordinates. If a wrap ends on a
   continuation with an empty first cell, hold column zero on that row until reflow returns.
   Ghostty owns the reflow. The guard spans one resize and releases its handles even on failure.
   The scan costs one pass over retained rows on width changes. Ordinary writes and pixel-only
   resizes skip it. No snapshot, scroll movement or render-state read is needed.
2. **Give references an owner.** The headless terminal coordinates the command tracker and the
   browser's selection. During writes Ghostty tracks selected endpoints with individually releasable
   references. A write can hide the primary screen. Its selection is then inaccessible through the
   active selection API. Before a change in either dimension, `TerminalAnchors` checks command,
   selection and reading positions against the same grid. Drop hidden or unsupported references.
   A blank row can otherwise survive a height reduction and move the cursor. If optional scratch
   allocation fails, release uncertain locations and continue the mutation. Restoring a visible
   primary without a resize can restore the selection. Shell command IDs survive either way.
3. **Use evidence at the source.** Read at OSC 133 D before later bytes can overwrite output.
   A progress rewrite can end with CR and a cursor can move left over text. Prefer the engine's
   own semantic extent, preserving leading blank lines from the start. At C, probe from that cell
   to the bottom of the live screen. If any text is present, decline capture even when the shell
   sent only C and D. The probe never copies that text into JS. Without a semantic extent, read
   through the live area at D with a bounded lookback into history. The limit bounds retained
   UTF-16 units. Formatting can temporarily use more memory. Treat ambiguous emptiness as
   unavailable. No screen read can establish the original PTY bytes or authenticate a shell mark.
4. **Separate process, terminal and connection lifetimes.** A PTY exit ends active program records,
   interrupts a running command without inventing a status, and ends waits. The browser puts that
   transition after earlier writes and before the exit callback. A late attachment receives the final
   screen and exit. A transport disconnect alone makes no such transition. A new observation epoch
   starts after stream replacement. Retained command records stay local. `SessionLifecycle` gates
   client actions, geometry, signals and backpressure. Exit cancels queued replies and seals the
   command index against already queued marks. This also covers exit inside a listener. Late output
   remains readable. An attachment starts after the position in its replay. Deliver nested frames
   in order and detach only the connection whose synchronous send failed. Report that failure in
   a microtask so cleanup cannot interrupt delivery to peers.
5. **Search returns values.** Ghostty's full and viewport scans can disagree where two pages meet.
   Read both buffers while their selections are valid, convert to inclusive screen ranges, sort by
   physical position newest first and remove identical ranges. A scrolled reader's position is restored
   in a finally block. Each result describes one read of one buffer. Only the find bar selects or scrolls.
   The browser's live search keeps its frame budget for native ticks. Its counts are provisional
   until completion. One final synchronous conversion reconciles the results. Sorting m ranges
   takes O(m log m) time in the worst case. Adjacent single-cell hits share a run. The browser
   discards the index on changes. A read-only query returns a frozen array and retains no handles.
   See the [measurements](../performance.md#search-while-typing) and the
   [incremental search amendment](031.1-incremental-search.md#amendment-in-adr-044).

## Sharing a read

Cached lines, spans, styles and event payloads are immutable. An unchanged line can safely keep its
identity across reads. Each reply subscriber owns a separate byte array so a recorder can transfer
its copy to a worker without detaching the PTY writer's copy. Delivery uses the subscriber list at
the start of the event. If a listener throws, its peers still hear the event and the headless outbox
drains before reporting the first error to the caller. Explicit calls made by listeners, such as
writing input or disposing a terminal, remain application decisions.

## Passive observation

**Unreleased amendment.** A read-only session viewer can still slow a process. On a pause-capable
PTY, a sole viewer that stops confirming delivery eventually causes a pause. A local monitor has
no viewport, socket or delivery acknowledgements. Requiring it to join would make the pace of a
dashboard part of the program's behavior.

1. **Separate reading from following.** The [read contracts](../../packages/ghostty-vt-js/src/domain/reader.ts)
   depend only on domain types. `TerminalReader` still describes a single read. `ObservableTerminal`
   adds `observe()` and `until()`. A hosted session delegates both to its existing headless mirror.
   Neither operation assigns a viewer, changes size, sends input or claims query replies.
2. **One mutation, two ways to observe it.** The core reports a nonempty accepted write once,
   regardless of staging windows or shell marks. A resize, scroll, theme change or history budget
   update also advances the view. An ordered wait can check individual reports and the view after
   a write. A passive cursor only needs the latest revision. A carriage return can change the cursor
   while preserving every row. A repeated write can preserve the entire screen. Comparing rows or
   parsing a second copy of the bytes would answer a different question.
3. **Let each reader set its own pace.** The [revision source](../../packages/ghostty-vt-js/src/headless/observe.ts)
   retains only outstanding pulls. The first pull reads the current revision. Later pulls compare
   the last delivered revision with the current one before parking. A writer only wakes pending
   promises. Each reader resumes outside the writer, checks its lifetime again and decides what
   to read. A stopped consumer accumulates no frames. Its exception belongs to its own loop.
4. **End the right lifetime.** Program exit ends ordered waits and advances the view with
   `programEnded` set. Pending output still belongs to the same stream. Reset, a successful
   restore and disposal retire that stream, including cursors between pulls. Failed restoration
   leaves it intact. A revision is local to this stream. It identifies a reason to refresh and
   carries no claim about which command, viewer or PTY write caused it.

The [guide](../getting-started.md#follow-a-terminal-without-joining-it) shows the common loop.
Use [ordered waits](043-observing-programs-and-commands.md) for a command or permission request
that may be superseded before a reader runs.

## Verification

Run `mise run check`. These fixtures run with the signed engine and need no display.

- [Passive observation](../../packages/ghostty-vt-js/test/passive-observation.test.ts) runs the
  same contract against a headless terminal and a session host. It exercises cancellation while
  waiting, coalescing, ordered events, replacement and exit with trailing output.
- [Differential contract](../../packages/ghostty-vt-js/test/observation-contract.test.ts) runs 270
  combinations of initial text, edits and widths with nine reader configurations against a reader-free control.
  Compare replies before and after the next write, the grid, history and formatted text. Separate
  tests cover height changes, viewer failure, reconnect, reentrant delivery and trailing output.
- [Observation independence](../../packages/ghostty-vt-js/test/observation-independence.test.ts) compares
  terminal continuations across readers, checks byte splits and verifies ordered exit on a browser terminal.
- [Command output](../../packages/ghostty-vt-js/test/command-output.test.ts) replays Bash and zsh,
  carriage returns, clears, interruptions, eviction, formatter failure and Unicode boundaries.
- [Search](../../packages/ghostty-vt-js/test/search-conformance.test.ts) exercises page crossings, history,
  duplicates, alternate screens and the browser, headless and server entry points.

Measure the opt-in costs with [the observation benchmark](../performance.md#cost-of-observation).

Keep the [raw engine diagnostics](../upstream/libghostty-vt-1.1.0/README.md) independent.
They bypass the SDK. The signed binary still has its original behavior. In particular the SDK
does not normalize the engine's spare capacity when growing a grid with wrapping disabled.
This can affect subsequent reflow on restore. The active-screen API also cannot inspect a hidden
primary grid to repair its erased continuations. Dropping reader references prevents them from
determining that outcome. The two native search scans cannot recover a match that both omit.
Rerun both levels of tests before removing a guard on any future engine upgrade.
