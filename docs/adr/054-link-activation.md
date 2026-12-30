# ADR-054 · Resolve links against the displayed terminal

**Implemented in 1.22.0 · 2026-12-30**

Extends [terminal effects](033-headless-terminal-primitives.md),
[observation independence](044-observation-independence.md) and
[cell coordinates](053-terminal-replay-and-line-text.md).

## Context

A compiler prints `src/main.ts`. The pointer reaches it and a provider asks a
remote filesystem whether it exists. A click can arrive before the answer.
The program can also replace that row, report another directory, or change
the destination behind the same label. A cache keyed only by coordinates
can drop a valid click or open a file the user never clicked.

The browser has two relevant moments. The program's directory and the depth of
history change when bytes are parsed. Visible cells come from a painted frame.
A write callback can therefore observe the new directory and the previous
row. Synchronized output can keep that frame visible for several display ticks.

## Decisions

### Keep the program's report in the terminal core

The [shared core](../../packages/ghostty-vt-js/src/headless/core.ts) already
copies each directory report for change notifications. Expose the same value
as `workingDirectory` on browser and headless terminals. This allows a provider
registered after startup to read it without a subscription or a screen capture.

Preserve the report verbatim. OSC 7 commonly carries a file URI. OSC 9;9 and
OSC 1337 can carry a path. An empty value means the terminal has no report.
Only the application can decide which host a path belongs to, whether to
decode it, which fallback to ask for and whether the user may open it.

[Ghostty's reset callback](https://github.com/ghostty-org/ghostty/blob/58deb5fb92503433c9da25047f9e7932b0ef1a2c/include/ghostty/vt/terminal.h#L1637-L1658)
reports a full reset without the usual title and directory callbacks. Clear
both cached values there and deliver changes through the existing outbox.
A soft reset retains both. A host's `reset()` starts a new stream with empty
values and a restore adopts the snapshot's values.

### Share requests, keep interaction lifetimes separate

The [link detector](../../packages/ghostty-vt-js/src/browser-terminal/link-detector.ts)
keeps one scan per absolute row. Readers share each provider request and check
their own column. Cache each answer and retire its pending request in one
step so a new reader cannot take it for the next provider's answer. A match from an earlier provider can answer immediately.
A terminal hyperlink therefore opens without waiting for a filesystem.
Only providers that return ranges spanning rows need a lookup outside the row.

The browser tracks the view separately from incoming output. Reflow, scrolling,
stream replacement, suspension and disposal end a pending click. Output
invalidates cached answers immediately. New lookups wait for the next live
paint. A late answer cannot refill a replacement row.

A click awaiting an answer can survive unrelated output. Before activation,
confirm the same screen, row under the pointer, directory and row text against
the displayed cells. Decline an ambiguous multiline or explicit hyperlink
after a change. Never run the click again against a new directory. Pointer
movement or departure separately invalidates a pending hover.

### Underline exactly the provider's range

The engine's packed hyperlink field is a presence bit. Two adjacent links to
different addresses both have the value one. The OSC 8 provider groups cells
by URI, once per row. Canvas and WebGL2 underline the same inclusive range
used for activation. The existing scheme policy still applies at activation.

## Evidence and limits

- [Directory tests](../../packages/ghostty-vt-js/test/working-directory.test.ts)
  exercise split resets, repeated reports, clearing and snapshot replacement.
- [Provider tests](../../packages/ghostty-vt-js/test/link-lookup.test.ts) cover
  simultaneous readers, priority, reentrancy, invalidation and teardown after
  a provider throws.
- [Chromium checks](../../scripts/check-links.mjs) hold a provider answer across
  an update, change the directory behind identical text, and sample the actual
  underline pixels of adjacent destinations on both renderers.

VT.js can retire an answer. The provider still owns its external request and
cleanup. The package cannot infer a filesystem change, workspace identity or
access policy from the cells on screen.
