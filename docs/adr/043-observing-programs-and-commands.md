# ADR-043 Observing programs and commands

**Implemented in [1.16.0](../../packages/ghostty-vt-js/CHANGELOG.md#1160---2026-12-26).** This implements the first two proposals in
[ADR-038.1](038.1-what-people-build-around-it.md) and keeps the identity and retention rules of
[ADR-037](037-terminal-documents-and-xterm-migration.md).

## The problem

A command can fail and a second command can clear the screen in one PTY read. Waiting for silence can
miss the failure. Looking for a word can match the command someone just typed. A program may explicitly
report that it needs permission while no viewer is present. Every observer needs the same answer.

## Decisions

1. **One parser and one owner.** Ghostty supplies the shell steps, program reports and notification requests.
   The bindings copy borrowed fields during each callback. The headless terminal delivers events in order
   after the write. Browser terminals and a session host use that owner. No second byte scanner, PTY writer,
   compatibility dependency or change to the signed module is needed.
2. **Separate a report from current state.** The event preserves the fields that arrived. The domain model
   replaces each OSC 7501 record in full and resolves the nearest ancestor's application name on read.
   A clear removes a subtree. A new prompt or process exit retires active work. A full reset clears all
   records. Keep at most 256 IDs in update order, following `GhosttyTerminalProgramStatusFn` in `terminal.h`.
   Notification requests have no retained state. Trust, consent and display belong to the host.
3. **A command has an identity even when its output is unavailable.** The existing shell reducer pairs OSC 133
   starts and ends. `CommandIndex` owns ordinals, interruption, retention and eviction. The domain computes
   a range from the tracked boundary, semantic extent and the initially empty area described in
   [ADR-044](044-observation-independence.md). The engine owns the tracked cell, validates surviving
   shell marks and formats the range. Neither a handle nor a mutable row number escapes in the result.
4. **Capture before the next byte, publish after parsing.** With a positive `maxOutputLength`, use
   `ghostty_terminal_vt_write_until` at OSC ends. Pin at C and read at D while the engine is idle. Queue the
   immutable result with its shell step. Advance the index in delivery order so two ends in one write cannot
   see each other's result. A failed read releases the pin and parsing continues. Metadata alone uses the
   ordinary write path. Every pin ends with its command, interruption or observation.
5. **Distinguish events, state and timing.** The domain defines condition values and matching over screen
   text. The headless wait owns the subscription, deadline, abort listener and quiet timer. A command or
   blocked report must arrive after subscription. View predicates also check the initial screen. Silence
   only measures write inactivity. Session waits use the authoritative mirror without a client or polling.

## Following a known command

**Unreleased amendment.** Two callers waiting for the next shell end can both receive
the same command. A replacement start can also interrupt command 1 and finish command 2
in one write. With room for a single past record, the next shell end belongs to 2 and
the record for 1 has already been evicted by the time an asynchronous reader runs.

Keep `commandEnded()` as an event condition. [`commandEnded(id)`](../getting-started.md#follow-a-known-command)
asks for the outcome of one observed command. Its result is the frozen indexed record, subject
to the same text and output limits as a history lookup. An interrupted record has neither an
end time nor an exit code. A shell end without a status has an end time and an unknown outcome.
The exit of the surrounding PTY process cannot supply a missing command status.

The [index](../../packages/ghostty-vt-js/src/domain/command-index.ts) assigns contiguous
ordinals within a session and observation epoch. Only its running ID can still acquire an
outcome. A missing earlier ordinal has been evicted. A future ordinal was never observed.
An ID from another session or epoch cannot select any record here. A wait copies its target,
including after a condition has crossed a worker boundary.

The [command tracker](../../packages/ghostty-vt-js/src/engine/vt/command-tracker.ts) wakes
interested callers when an ordered step updates the index, before another step can reuse the
slot. The [wait](../../packages/ghostty-vt-js/src/headless/until.ts) subscribes before
checking the initial state of any alternative. It releases both subscriptions, its timers
and its abort listener on every path. A wait for an ID alone needs no per-write observation.

Process exit interrupts any command still running and leaves history available. Discarding
the index ends a pending ID wait with `not-tracked`. A later tracking epoch cannot satisfy
that wait. The application still owns the association between an input submission and a
shell command. A viewer sequence or successful write cannot establish that association.

## Limits

- The result describes rendered text. Progress rewrites replace earlier text. Full-screen output, a lost shell
  mark or an ambiguous empty result can yield `unavailable`. Arbitrary cursor movement can overwrite cells
  between marks. The SDK cannot reconstruct a transcript or authenticate the source of shell marks.
- A positive output limit keeps a tail in UTF-16 units per command. Losing the start or truncating sets
  `complete` to false. A command line and error have their own opt-in limit. The application owns redaction
  and any copies retained after index eviction. Terminal snapshots can contain visible secrets but carry
  no index, status history, notification queue or outstanding wait.
- Session storage and transmission of command records, browser automation, operating system notifications
  and tool-specific approval workflows remain outside this change.

## Verification

[Command tests](../../packages/ghostty-vt-js/test/command-output.test.ts) replay interactive Bash and zsh
sessions. They also exercise every split of a two-command stream with BEL and ST, redraws, loss, pin ownership
and formatter failure.
[Observation tests](../../packages/ghostty-vt-js/test/observation.test.ts) cover inheritance, clears, event
order, cancellation, browser delivery and a host with zero viewers.
[Command ID waits](../../packages/ghostty-vt-js/test/command-wait.test.ts) exercise both surfaces,
including a one-record history, interruption, eviction, mixed waits and observation gaps.
The [guide](../getting-started.md#wait-for-a-program) shows how to wait before sending input.
