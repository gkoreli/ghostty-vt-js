# ADR-053 · Reconstruct a terminal and map matches to its cells

**Implemented in 1.21.0 · 2026-12-29**

Extends [the headless terminal](033-headless-terminal-primitives.md),
[observation independence](044-observation-independence.md) and
[terminal working memory](045-terminal-working-memory.md).

## Context

A reconnecting viewer needs a stream it can keep writing to. A link provider needs the
cells behind a match in a JavaScript string. In both cases, an application starting with
rendered text alone has already lost information. A soft wrap can look like a hard break.
An emoji can occupy several string positions and only two columns. A control sequence
can start before a viewer attaches and finish on the next write without changing a cell.

The old byte limit formatted the full selection before discovering it was too large.
It then formatted the visible screen and repeatedly tried smaller selections. A second
viewer of the same state paid for the same work. Avoiding the extra reads by sending
a clipped byte suffix would lose terminal state. Asking the native formatter to unwrap
everything loses the wrap when an application erases the beginning of a continuation.

## Decisions

### One complete reconstruction

Keep `replay()` and `replayBytes()` as the public operations. [ReplayOptions and
the history search](../../packages/ghostty-vt-js/src/domain/replay.ts) express the
tradeoff in rows and UTF-8 bytes. The newest contiguous history that fits travels with
the whole visible screen. A screen that exceeds the allowance travels alone. A host
with a hard transport ceiling must check the completed message before sending it.

The [engine reader](../../packages/ghostty-vt-js/src/engine/vt/replay.ts) reserves any
unfinished UTF-8 bytes before choosing history. It asks Ghostty for physical rows.
A soft wrap can remove at most two bytes per row boundary. Postponed insert and wrap
modes are restored after the cells. Allow for every possible join before stopping the
native writer. An intentional refusal paired with Ghostty's I/O error discards the
attempt. All other native errors propagate.

A partial stream can suggest a history depth from its line breaks and bytes. Its
content never reaches the viewer. Try that depth, widen the search until a fit and
a refusal bound it, then bisect. Check the final reconstruction including the reset,
title, cursor shape, repaired wraps, modes and continuation. The length of a JavaScript
string gives lower and upper bounds on its UTF-8 size. Encode it when those bounds
straddle the limit. A hint changes the probes, never the acceptance rule.

Walk only selections whose formatter completed. Read wrap flags through the row API.
Confirm each join against the last cell and, for a wide character moved to the next
row, its leading cell. Erasing text can leave a stale flag. Copy the spans between
confirmed joins unchanged. Reacquire the scratch view after WebAssembly memory growth.
No rows, pointers or native layouts cross the public boundary.

### Own a formatter for one terminal and a selection for one call

The [formatter contract](https://github.com/ghostty-org/ghostty/blob/58deb5fb92503433c9da25047f9e7932b0ef1a2c/include/ghostty/vt/formatter.h) permits
reuse across writes. A selection borrows grid references, so clear it before returning
even on failure. If clearing fails, discard the formatter. Reset, restore and disposal
free it before the old native terminal. Readers of ordinary selections and clipboard
content still use a formatter scoped to their operation.

Keep at most one small result for consecutive readers asking for the same encoding,
history and byte allowance. Retain at most 131,072 UTF-16 units of text plus the engine's
bounded continuation. Each byte recipient gets independent storage it can transfer.
The headless owner invalidates this result on entry to another engine operation.
Exposing the raw terminal disables reuse for its lifetime. Render damage alone cannot
tell whether the parser, title or input modes changed. The browser core acquires no
replay reader.

### Read text and positions together

[`Terminal.lineText(row)`](../getting-started.md#map-a-text-match-to-terminal-cells)
returns one physical row with its own mapping. `range(start, end)` accepts the half-open
UTF-16 interval used by a regular expression and returns an inclusive `ScreenRange`.
A match that touches part of a grapheme includes the whole cell and its wide continuation.
Ordinary one-unit, one-column text needs no offset table. The first divergence starts a
suffix index. Both the text and offsets are copied from one read, so an asynchronous
match cannot silently acquire the coordinates of a different row.

The built-in URL detector uses the same value as a custom provider. Applications
choose which file names or issue references to recognize, how to resolve them and
when to discard stale matches. The runtime has no knowledge of a workspace, link
destination policy, message envelope, delivery sequence or retry schedule.

## Consequences and evidence

The display contract still omits the palette, saved cursor, shell marks and the
inactive primary screen. Use a compatible snapshot when those must survive.
A text stream cannot carry half a UTF-8 character. Use byte replay and byte writes
when transport chunks can divide a character.

- [Paired replay measurements](../benchmarks/1.21.0.md) distinguish the first read,
  a write between requests and two consecutive viewers. They record matching output
  with and without reuse and the cost of a first read on a short prompt.
- [Budget tests](../../packages/ghostty-vt-js/test/replay-budgets.test.ts) enumerate
  history choices, interrupt the writer, grow memory and fail selection cleanup.
- [Lifetime tests](../../packages/ghostty-vt-js/test/replay-lifetime.test.ts) exercise
  transfer, direct access, replacement and changes invisible on screen.
- [Observation tests](../../packages/ghostty-vt-js/test/observation-contract.test.ts)
  compare the next write, reflow, cursor and PTY replies with an unread control.
- [Line tests](../../packages/ghostty-vt-js/test/line-text.test.ts) cover both link
  detection and custom matches, including combining marks, wide cells and right margins.
