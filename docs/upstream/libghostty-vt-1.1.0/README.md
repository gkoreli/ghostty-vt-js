# libghostty-vt 1.1.0 search and resize failures

Three independent reproductions against the official WASM release, recorded December 12, 2026.
The first can hide a visible error in a log search. The other two can make terminals with
byte-identical snapshots diverge on the next resize. Both resize cases also occur in live
terminals without restoring a snapshot.

| Report | Run separately | Passing checks | Failing checks |
| --- | --- | ---: | ---: |
| [Search misses, repeats or misorders matches across pages](#search) | `search` | 10 | 7 |
| [Reflow joins lines after an erased continuation](#reflow) | `reflow` | 3 | 3 |
| [Growth changes wrapping based on spare capacity](#growth) | `growth` | 9 | 5 |

## Reproduce

From the repository root, run any one of these commands. The [standalone script](repro.mjs)
uses the public [wasm32 C ABI](https://github.com/ghostty-org/ghostty/tree/vt-1.1.0/include/ghostty/vt)
directly. It needs no package install, application, renderer, PTY, transport or network.

```sh
node docs/upstream/libghostty-vt-1.1.0/repro.mjs search
node docs/upstream/libghostty-vt-1.1.0/repro.mjs reflow
node docs/upstream/libghostty-vt-1.1.0/repro.mjs growth
```

To run outside this checkout, download `repro.mjs` and the
[official WASM](https://release.files.ghostty.org/libghostty-vt/1.1.0/ghostty-vt-1.1.0-small.wasm)
into one directory. Replace `all` with any case name to isolate a report.

```sh
node repro.mjs all ./ghostty-vt-1.1.0-small.wasm
```

Each check prints its actual and expected values. On 1.1.0, all three commands exit 1 because
they reproduce failures. Exit 0 means all checks passed. These are opt-in diagnostics, separate
from the package tests. Coordinates are zero-based `(column, row)`. Numbered log records start at 1.

**Shared environment.** macOS 27.2 arm64, Node 24.22.2 and Bun 1.4.5, with identical output.
The [pinned module](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.11.1/packages/ghostty-vt-js/wasm/release.json)
is `ghostty-vt-1.1.0-small.wasm` (ReleaseSmall), SHA-256
`88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b`.
Default `ghostty_terminal_new` options, 8×16 pixel cells on resize, no Ghostty app configuration.

## Search

**libghostty-vt full search misses a wrapped word that viewport search finds**

1. Open a 120×32 terminal. Write `ordinary\r\n` 382 times.
2. Append 118 `x` characters followed by `error\r\n`. The word wraps between `er` and `ror`.
3. Set the search needle to `error`, call `ghostty_search_run` and read both result buffers.

**Expected.** One match from (118, 382) to (2, 383) in both buffers.
**Observed.** `GHOSTTY_SEARCH_DATA_MATCHES` is empty. `GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES`
contains the expected span. With 381 or 383 ordinary lines, full search finds the word.

### Other symptoms at the same boundary

With the same 382-line prefix, change only the suffix. Each run starts a fresh search.

- `error A\r\nerror B\r\n` returns rows 382 then 383. The
  [API specifies newest first](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/search.h#L122-L154).
- `error` followed by 116 `x` characters, CRLF and 30 `other\r\n` records returns the same
  occurrence twice. A denser example returns 766 matches for 383 distinct ranges.

The [Podman Logs controls](https://github.com/podman-desktop/podman-desktop/blob/91ea7884655da69d3957be97753031e3e64bee2b/packages/renderer/src/lib/terminal/ghostty-log-controls.ts)
also showed all three symptoms with a headless Ghostty VT.js 1.11.1 terminal. Moving the records
one row earlier or later cleared them. A fresh search still produced duplicates at the boundary.

For a stream of `log1\r\n`, `log2\r\n`, …, searching for `log` gives the following results.

| Records written | Expected newest record | Returned first |
| ---: | ---: | ---: |
| 383 | 383 | 383 |
| 384 | 384 | 383 |
| 400 | 400 | 383 |
| 413 | 413 | 383 |
| 414 | 414 | 414 |

A separate sweep with a 1,000-row history target checked the newest result after each of
1,200 writes. It was wrong at records 384–413, 767–796 and 1,150–1,179. At 80×24 the first
failure was 574. At 160×32 it was 289. Page boundaries depend on geometry and content.

**Source hypothesis.** [ActiveSearch](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/search/active.zig#L23-L94)
feeds pages from the tail backward into a [forward window](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/search/sliding_window.zig#L69-L77).
[ScreenSearch](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/search/screen.zig#L779-L794)
then reverses results. Active search can also include an earlier page as wrap context.
[History filtering](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/search/screen.zig#L443-L480)
only skips matches starting on the designated boundary page. This could count the extra page twice.

**What to verify.** Feed the forward window in document order and count each occurrence once
across active and historical scans. Check fresh and reused searches through promotion and eviction.
Deduplicating cannot recover a missing match. Viewport search alone omits older history.

## Reflow

**Widening after erasing a wrapped continuation removes a hard line break**

1. Open a 4×4 terminal and write `abcde\x1b[2K\r\nZ`. The `e` wraps onto row 1.
   Erase that row, then CRLF starts a new line for `Z`.
2. Resize to 6×4. Read the first two rows and the cursor.

**Expected.** Rows `["abcd", "Z"]` and cursor (1, 1).
**Observed.** Rows `["abcdZ", ""]` and cursor (5, 0). Leaving out the erase gives
`["abcde", "Z"]` and cursor (1, 1), as expected. This case uses a single live terminal.

### Observing the terminal changes the result

Both pairs below have byte-identical snapshots immediately before resizing from 4×2 to 6×2.

| Input | Difference between terminals | Uninterrupted cursor | Other cursor |
| --- | --- | --- | --- |
| `abcdefghi\x1b[H\x1b[K\n` | Restore the second from the first | (4, 0) | (0, 1) |
| `abcde\x1b[2K\r\n12345` | Scroll the second to absolute row 1 and back to bottom | (3, 1) | (5, 1) |

**Source hypothesis.** [Reflow](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L1789-L1829)
extends row content to include tracked references. An unreferenced empty continuation can return
early and skip the [end-of-line step](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L1996-L2000).
[Initial creation](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L682-L687)
and [snapshot decoding](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L8689-L8708)
place the viewport reference differently. In a separate control, holding a tracked reference
at the active origin made the live result match the restored one. Releasing it before resizing
brought back the divergence.

**What to verify.** Preserve the hard line ending even when there are no cells to copy.
Compare the rows and cursor after the next write in unobserved, scrolled, tracked and restored sessions.

## Growth

**Widening without reflow changes wrap flags depending on the terminal’s original width**

1. Open two terminals with two rows each, one 6 columns wide and one 3 columns wide.
2. In each, disable wrap (`\x1b[?7l`), resize to 2×2, then write `\x1b[?7habc\x1b[?7l`.
   The two snapshots are now byte-identical.
3. Widen both to 4×2. Read `GHOSTTY_ROW_DATA_WRAP` for row 0. Enable wrap (`\x1b[?7h`)
   and resize both to 10×2. Read the cursors.

**Expected.** The two terminals agree on the flag and the final cursor.
**Observed.** Only the initially wider terminal keeps the flag. Its cursor ends at (5, 0),
while the other ends at (1, 1). Neither terminal was restored.

### Controls

Changing only the intermediate width makes the divergence appear and disappear.

| Intermediate width | Inferred allocation path | Row 0 wrap flags | Final cursors |
| ---: | --- | --- | --- |
| 3 | Both fit | Both set | Both (4, 0) |
| 4 | Only the first fits | Set vs clear | (5, 0) vs (1, 1) |
| 7 | Both copy | Both clear | Both (1, 1) |

The difference also appeared starting at widths 120 and 80, shrinking to 60 and growing
to 90. Restoring after shrinking a 6×2 terminal to 2×2 also changes the flag on growth
to 3×2, including on the alternate screen without toggling wrap mode.

**Source hypothesis.** [Growth in place](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L3262-L3279)
keeps row metadata. [Growth by copying](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/PageList.zig#L3416-L3435)
uses a [partial-row copy](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/page.zig#L980-L1003)
that retains the fresh destination’s flags. Snapshots [store logical width](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/snapshot/page.zig#L589-L603)
and [restore capacity](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/snapshot/page.zig#L663-L673)
from that width.

**What to verify.** Apply one rule for wrap and continuation flags in both allocation paths.
Include spacer cells, both screens and a subsequent reflow. A snapshot-only change would leave
the two-live-terminal case unresolved.

## Follow-up

- Keep [Podman Logs](https://github.com/podman-desktop/podman-desktop/pull/20530) opt-in until
  search returns complete, unique, newest-first results. Check both resize cases before promising
  identical session recovery across clients.
- Only the release binary was executed. The `src/terminal` trees of
  [vt-1.1.0](https://github.com/ghostty-org/ghostty/tree/58deb5fb92503433c9da25047f9e7932b0ef1a2c/src/terminal)
  and [the inspected main revision](https://github.com/ghostty-org/ghostty/tree/90c60853de95b1131cb560f443e429b22950bf1f/src/terminal)
  shared Git tree `88c80bb8be8577515b4a17ace32957b66cc62c1a`. On a candidate release,
  verify ABI compatibility and locate the page boundaries again before treating a pass as a fix.
  See [signed releases](../../adr/029-track-libghostty-vt-stable-releases.md),
  [native search](../../adr/031-selection-search-paste-from-the-engine.md) and
  [snapshot attachment](../../adr/032-input-widths-reattach-by-ghosttys-rules.md).
- Before submitting each case, check for an existing report and follow Ghostty’s
  [Issue Triage process](https://github.com/ghostty-org/ghostty/blob/main/CONTRIBUTING.md)
  and [AI policy](https://github.com/ghostty-org/ghostty/blob/main/AI_POLICY.md).
  OpenAI Codex helped isolate the cases, wrote the reproducer and drafted these reports.
  A human contributor must review and edit the submission and disclose that assistance.
