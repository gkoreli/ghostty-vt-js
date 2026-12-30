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

## Amendment · Edited margins and incomplete graphemes · 1.22.0

A replay can look right at attach and put the cursor in a different row on
the next resize. A wide glyph that did not fit left a spacer at the right
margin. Overwriting the glyph, erasing it and inserting a line can all leave
different cells there. A blank can retain a background, an underline or a
link. A hard break in the formatted text alone cannot distinguish them.

The [row reconstruction](../../packages/ghostty-vt-js/src/engine/vt/replay-rows.ts)
belongs to the engine reader. Ghostty's formatter still supplies the text,
modes and ordinary styling. The application continues to ask for a complete
replay with a row and byte budget.

- One `ghostty_terminal_get_multi` read supplies the title, history depth,
  wrap and insert modes, and parser ground state for all budget attempts.
  [VT_GROUND](https://github.com/ghostty-org/ghostty/blob/58deb5fb92503433c9da25047f9e7932b0ef1a2c/include/ghostty/vt/terminal.h#L3033-L3046)
  covers incomplete UTF-8 and control sequences. Copy the continuation only
  when Ghostty says parsing is unfinished.
- [Grid reads](../../packages/ghostty-vt-js/src/engine/vt/grid.ts) ask for
  wrap, style and hyperlink flags together. Ordinary hard lines need no
  further read. Positive style and link flags are hints, so check the actual
  cell using the same reference. Reacquire the scratch view after native
  calls that can grow memory.
- The receiver must reach the margin before it can wrap. A temporary wide
  space can create the spacer. Erasing the new row keeps it, while writing
  over the wide cell first leaves a regular empty column. When the formatter
  omitted its style or link, restore that cell's pen for this operation and
  put back the formatter's link. A wrap that scrolls must leave no accidental
  background on the next row.
- With autowrap disabled, the engine can attach a combining character to the
  last cell or its neighbour depending on whether that last cell holds text.
  At the bottom right, use an erase for a background-only blank under the
  cursor. Preserve the active pen. An erase cannot reproduce a link or an
  underline, so leave those attributes in place.
- Erasing a display can separate the wrap on the last history row from the
  continuation on the live screen. Rebuild the selected history first.
  Only then can an erase reproduce that boundary without dropping history.
  This happens on the receiving terminal. Reading the source never paints,
  erases or scrolls it.
- A write can stop between a zero-width joiner and the rest of an emoji.
  An older emoji at the cursor must keep its own cell. Use Ghostty's plain
  text through the preceding cell to locate the unfinished joiner among the
  formatted row's text, skipping embedded OSC strings. Emit the joiner after
  the formatter restores the cursor, ahead of the unfinished input bytes.
- The budget search relies on longer histories costing at least as much as
  shorter ones. An earlier row can open the same OSC 8 link as an omitted
  margin. Keep the link transition even in that case. Check each candidate
  against the byte limit after all repairs.

The [receiver tests](../../packages/ghostty-vt-js/test/replay-rows.test.ts)
compare cells, attributes, wraps, cursor, history and replies before and
after more output, reflow and height changes. [Budget tests](../../packages/ghostty-vt-js/test/replay-budgets.test.ts)
enumerate all depths around a shared hyperlink and force a failed native
read before reusing the terminal.

VT text still cannot describe every internal distinction. A one-column
grid cannot use the wide-space repair. Editing a styled blank into the
middle of a line or the final row can leave attributes the formatter omits.
Some erases and line moves can leave inconsistent continuation flags that
affect later reflow. When both ends support the same engine snapshot, use
it to carry the underlying engine state. For a transport that carries VT text, check a real
receiver after the next write and resize.

[ADR-054](054-link-activation.md) extends the browser decision above. The
runtime retires obsolete provider answers. Applications still own the
meaning and authorization of a file path.

## Amendment · Erased continuations at the history boundary · 1.22.1

A viewer can receive the right text, colors and cursor, then report a
different cursor row after a resize. In the engine a row can end in a wrap
while the following row has lost its continuation flag. Scrolling a wide
character into history and clearing the screen leaves exactly that state.

In 1.22.0 the replay reader restored the end of a full line and the
continuation boundary together. Restoring a spacer took another path.
It reconstructed the right margin but left the live screen attached to it.
The receiver could then retain one extra row of history after reflow.

Treat these as two decisions. First reach the next row, using the original
margin attributes. A wide character on the newly cleared screen cannot
create the history row's spacer. Then advance the selected history out of
reach and reproduce the erase. This last step works the same way whether
the margin held text, an erased cell or a spacer. The [receiver tests](../../packages/ghostty-vt-js/test/replay-rows.test.ts)
exercise plain, styled, linked and overwritten spacers.

Compare the program's replies independently of differences in the visible
rows. In a seeded comparison, two streams with existing reflow differences
also acquired a wrong cursor reply in 1.22.0. Counting only newly failing
streams missed both. A receiver check should show how every outcome changed
and include a source that made no replay request for the next write and resize.
The [receiver comparison](../../scripts/check-receivers.mjs) does both.
[Recorded results](../benchmarks/1.22.1.md) separate the remaining differences,
new failure counts and the cost of reconstruction.
