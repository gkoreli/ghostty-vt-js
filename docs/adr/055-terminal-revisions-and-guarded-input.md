# ADR-055 · Bind delayed input to an observed terminal

**Implemented in 1.23.0 · 2026-12-30**

Extends [shell reports](035-shell-integration-from-the-engines-prompt-marks.md),
[control handoff](039-nothing-goes-missing-unnoticed.md#control-handoff) and
[observation independence](044-observation-independence.md).

## What can change while someone decides?

A shell asks `Continue?` twice. A person approves the first question just
after the program moves to the second. The process, the writer, the grant,
the text and even the cursor position can all match. The second question
can concern a different file. Checking the grant alone lets the first
answer reach the second question.

The inverse happens too. In a detachable Linux guest we left `vi` with
a modified buffer and `:wq` waiting for Enter. A same-size reattach produced
a redraw that erased the pending command. Enter still saved the file. The
[guest helper](https://github.com/pithings/unkernel/blob/8c60aa603a3e57e385b2abc7217702faf9a6cf81/guest/src/kwtty.c#L1241-L1293)
temporarily changed the height of the alternate screen. Disabling that
extra resize kept the command visible. A real resize could still hide it.
A terminal can report that the display changed. Only the program knows
whether it is still preparing to save.

We repeated that experiment without a resize and changed the mounted file
outside the editor. The screen stayed current. The editor had loaded
`limit=90`, the external writer put `limit=70` on disk and the pending
save wrote `limit=80`. Comparing the original file with the mounted file
caught this particular change. Closing the race with a concurrent writer
requires isolation or a conditional write at the resource itself.

## Decision

Keep each question with the component that can answer it.

| Question                                     | Evidence                                    | Where it ends                                                              |
| -------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------- |
| May this writer act?                         | The owner's `SessionControl` grant          | Revocation. Reconnecting alone preserves the grant.                        |
| Has this terminal changed since I read it?   | `terminal.captureRevision()`                | The next committed mutation or end of the stream.                          |
| Has the owner also sent anything since then? | `host.guardInput(grant)`                    | A change in the mirror or an attempt to write to, resize or kill the PTY.  |
| Which command did the shell report?          | `CommandId` with session, epoch and ordinal | The ID remains distinct after eviction. Details require a retained record. |
| Did the intended operation take effect?      | Evidence from the program or resource owner | The scope and consistency of that evidence.                                |

### Capture at the source

A headless terminal shares one [live flag](../../packages/ghostty-vt-js/src/headless/observe.ts)
between captures at the same point. The first capture allocates the flag.
Reading, discarding or retaining it needs no listener or copy of the screen.
The next nonempty write retires it, including a partial character, a mode
change and a byte-for-byte redraw. A committed change to the view, a reset,
restore, program end, output end or disposal also retires it. The original
object's `current` can go from true to false only. A failed restore that
leaves the stream intact preserves the flag.

A numeric `TerminalChange.revision` orders notifications inside one stream.
A replacement stream can reuse a number. A cloned boolean cannot follow
future changes either. Keep the original flag next to the terminal. Internal
access to a mutable raw engine ends the guarantee until replacement.

### Check again at the writer

The [host](../../packages/ghostty-vt-js/src/server/index.ts) binds a sender
to a revision, the current group of outstanding senders and, when requested,
one grant. Capture before reading the evidence. Decide asynchronously.
At submission the host checks authority and freshness before encoding and
again at the PTY boundary after resolving the writer. The adapter can run
application code even during property lookup.

The first PTY write attempt retires every sender for that observation,
including the sender used. Viewer input, binary reports, an ordinary local
key and a terminal reply all count. A program need never echo a password.
The host also retires senders created while the adapter is handling that
operation. A throw can follow actual acceptance. `uncertain` therefore
cannot be retried with the original approval. A rejected paste or a key
that produced no bytes made no attempt. The same sender may confirm the
paste while its evidence is still current.

A stale submission sends nothing. Discard the decision and inspect again.
Repeated progress or a blinking status line can invalidate many decisions.
Use immediate input for live typing. The existing viewer protocol, typing
acknowledgements and replay stay unchanged. See the
[delayed approval example](../getting-started.md#guard-a-delayed-decision).

If a worker owns the PTY, bind each presented frame to a local revision
and input state in that worker. An approval refers to the original frame.
Check again there, before enqueuing the write. A page can be behind even
after its latest callback. Canceling a dialog on the next delivered frame
alone leaves the interval before delivery unprotected.

### Read command evidence without guessing identifiers

A session monitor often needs the last few command outcomes. Scanning
backward from the latest ordinal forces every consumer to account for a
running command, ring wrap, interruption and gaps in observation.
[The command index](../../packages/ghostty-vt-js/src/domain/command-index.ts)
already owns that order. `recentStatuses(limit)` copies at most the
requested number of retained entries, oldest first, with a running command
in the last slot when present. Each carries the original frozen ID, times,
outcome and exit code. No command lines, error strings or captured output
cross that boundary. Application-supplied IDs can themselves be sensitive.

This list helps a reader select a command. For its fate use
[exact lookup or a wait](../getting-started.md#follow-a-known-command).
[Command output](043-observing-programs-and-commands.md) and a successful
exit code cannot establish which external writes actually committed.

## Boundaries and rejected alternatives

- Comparing screen contents misses identical redraws, parser changes and
  silent input. Comparing a viewer's latest frame misses output in transit.
- Revoking the writer after every change would also discard ordinary typing
  and break reconnects. A guarded sender lives for a shorter time.
- The guard covers one local submission. The application must bind the
  approved action to the presented evidence, authenticate the responder and
  retire the request on cancellation or ownership changes. Never reconstruct
  authorization from a client-provided revision.
- A fresh guard captured **after** an ambiguous redraw cannot rediscover the
  hidden command. Input accepted before capture, output still in the kernel,
  direct writes outside the host, timers and external mutations are invisible.
  Keep an uncertain restore read-only until the application can establish
  what input would mean. Require a resource-specific precondition for a
  consequential external write.

[ADR-056](056-publishing-executable-terminal-experiences.md) applies this limit to
published walkthroughs. Its [editor controls](../experiments/executable-terminal-publications/README.md#pending-editor-command)
reproduce both the hidden command and the external edit.

## Verification

[Input tests](../../packages/ghostty-vt-js/test/input-revision.test.ts)
compare the next command, resize, cursor and replies with capture present,
discarded or absent. They include identical questions, a partial character,
two silent writers, stale and revoked grants, a reconnect, unsafe paste,
reentrant adapters, uncertain writes and disposal.
[Command tests](../../packages/ghostty-vt-js/test/recent-command-status.test.ts)
exercise wraparound, retained IDs, running and interrupted records, invalid
limits and exclusion of text. Run both from the repository root.

```sh
bun test packages/ghostty-vt-js/test/input-revision.test.ts packages/ghostty-vt-js/test/recent-command-status.test.ts
```
