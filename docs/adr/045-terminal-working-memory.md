# ADR-045 · Bound temporary work at the terminal boundary

**Implemented in [1.17.0](../../packages/ghostty-vt-js/CHANGELOG.md#1170---2026-12-26) · 2026-12-26**
Extends [headless primitives](033-headless-terminal-primitives.md), [incremental work](040-pay-for-what-changed.md)
and [observation independence](044-observation-independence.md). Replaces the scratch pool and frame arena
in [ADR-026, decision 3](026-browser-terminal-architecture.md).

## Why

One large log could expand a terminal's WebAssembly memory for the rest of its life. Walking
2,000 history rows at 200 columns left another 400,000 decoded cells in JavaScript. Retaining a
disposed wrapper could even keep its private WebAssembly memory reachable. The scrollback byte
limit covers native pages. All three costs fall outside that limit.

The same boundary matters at build time. Headless programs need the native screen and its damage
flags. Drawing a cursor, uploading a WebGL frame and decoding a history line for a pointing device
are separate tasks. A program that reads text from a saved screen needs none of them.

## Decisions

### Keep the owner and specialize the reader

[NativeEngine](../../packages/ghostty-vt-js/src/engine/instance.ts) creates and restores the same
kind of terminal throughout a stream. [ScreenState](../../packages/ghostty-vt-js/src/engine/vt/screen-state.ts)
owns one native render state. It reads dimensions, damage and a sized cursor together through
`ghostty_render_state_get_multi`. Only a paint asks for resolved frame colors. A headless reader
walks the dirty iterator once. A display adds [RenderState](../../packages/ghostty-vt-js/src/engine/vt/render-state.ts)
and a bounded history cache. This follows Ghostty's [rendering guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/rendering.md)
and [render example](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/example/c-vt-render/src/main.c).

[HeadlessTerminalCore](../../packages/ghostty-vt-js/src/headless/core.ts) owns mutation, callbacks,
observer lifetimes and delivery. Configure a replacement, install its effects and resize it before
releasing the old stream. If any step fails, undo the new registrations and free the candidate.
Successful disposal drops the instance as well as the handle. An application can retain the
compiled [WebAssembly.Module](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Module)
and create independent terminals. Cache only immutable layout data and callback code across
instances. Function table slots, closures, addresses and memory stay local.

Create keyboard and mouse encoders independently on first use. During setup each native handle
belongs to the constructor until it can hand over a usable object. If a later event or option fails,
free the earlier handles. Commit search position changes only after Ghostty accepts the new text.
Finish releasing native resources even when a viewer, add-on or observer fails. The
[resource lifetime tests](../../packages/ghostty-vt-js/test/resource-lifetime.test.ts) inject
failures at each of these boundaries. An exception in an effect callback would unwind the native
parser and lose the rest of the write. Defer the error to the outbox, preserve later replies and
interrupt a command whose timing source failed. A shell mark alone supplies no timestamp.

For an agent, `TerminalReader` describes the common read surface of a headless terminal and a
session host. Reading a supervised process needs no second parser or viewer. Use `textOf(screen)`
for logical lines from an existing value, `format()` for a string or `formatBytes()` for a transferable
UTF-8 result. Reading, formatting or searching does not confer input rights. The host still owns
access policy. Shared lines, spans and styles are immutable. The array, cursor and modes returned
to one caller can change without affecting the next. A low-level handle can mutate the screen
outside this contract, so exposing one disables view reuse until replacement.

### Bound the input and copy at the ownership boundary

The [input buffer](../../packages/ghostty-vt-js/src/wasm/terminal.ts) keeps a lazy 4 KiB allocation.
A larger call uses one temporary window up to 64 KiB. Ghostty continues partial sequences between
windows. [TextEncoder.encodeInto](https://developer.mozilla.org/en-US/docs/Web/API/TextEncoder/encodeInto)
reports both UTF-16 units consumed and bytes written. Bound each source slice too, and leave a high
surrogate at the cut for the next slice. Application observers still see a single completed write.

Copy queued browser bytes and snapshot views before returning to the caller. A large synchronous
byte write can also need an owned JavaScript copy when a clipboard callback may transfer the
source before the next window. The cap applies to WebAssembly input staging. It does not cap the
caller’s buffer, the queue, a result the application keeps or the native terminal itself.

Use the [native allocator](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/wasm.h)
with checked wasm32 sizes. Free a block with its original size, reacquire views after
[possible memory growth](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Memory/grow)
and reject failed allocation before writing. A checked coordinate conversion prevents negatives,
fractions and overflowing columns or rows from silently selecting other cells.

### Use Ghostty's streaming interfaces

Ghostty's [I/O contract](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/io.h),
[formatter example](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/example/c-vt-formatter/src/main.c)
and [snapshot guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/snapshots.md)
define synchronous borrowing. `GhosttyWriter` lets us encode a snapshot once and decode formatter
chunks across UTF-8 boundaries. The clipboard and byte formatter can keep those bytes directly.
A callback failure rejects the operation, and no caller receives a partial snapshot.

At command end, preserve the same attribution checks and native
[semantic selection](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/Screen.zig#L3528-L3580).
The last 4,096 UTF-16 units of a dense log may fit in a few rows. Start near the end of the
attributed range, always including anything that a cursor move could have left below the cursor.
For [unwrapped plain text](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/formatter.zig#L946-L997),
earlier rows can prepend text or pending whitespace. They cannot change the last units once
the suffix alone exceeds the budget. Require strict overflow. An exact fit can still be
complete. For sparse output widen the read fourfold until it proves truncation or reaches the
original start. The [differential test](../../packages/ghostty-vt-js/test/command-tail.test.ts)
compares the result with formatting that entire range, including trailing line feeds and
surrogate boundaries. The retained value stays bounded even when attribution needs a long scan.

A size probe and a second encode repeat work. Allocating the whole output inside WebAssembly
also raises its capacity. The writer trades those costs for copying each borrowed chunk into
JavaScript and sometimes joining the chunks. On restore, use a single copy up to 64 KiB and
`GhosttyReader` above it. Small inputs avoid dozens of callbacks. Large ones avoid staging a second
complete snapshot. Release the callback only after freeing the decoder. Its `SOURCE_OFFSET` is the
boundary between a snapshot and any live output that follows.

A restored cursor query could finish normally while a second snapshot failed before the next
write. Ghostty restores parser state by default. A terminal that exports snapshots must also
[request the original prefix during decode](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/snapshot.h).
Keep Ghostty's input limit, then apply the same 64 KiB export budget as a new terminal. Release
an oversized native tracker before re-enabling it. A display only resumes parsing. A text replay
cannot end in a partial UTF-8 character. `replayBytes()` reserves room for those bytes when
trimming history and appends them unchanged. Compare the next write, cursor and replies after
two successive handoffs with the same stream fed directly.

### Keep history and paint coherent

Use Ghostty as the single history. Retain at most two viewports of decoded history per terminal,
with ceilings of 256 rows and 32,768 cells. Touch a row on access and evict the least recently
used. A caller can keep a returned line after eviction. A buffer read uses current colors without
moving the viewport or consuming paint damage. A suspended display can release decoded rows.

Canvas reuses one paint row and preserves the block cursor's cell before moving to the next row.
The base character, its combining marks and colors belong to the same frame. An empty cell can
still carry a background, link decoration or underline. A captured live viewport cannot be spliced
onto history that has advanced since capture. [ADR-028.2](028.2-synchronized-output-frame-hold.md)
describes the scheduler rule. The browser and WebGL packages keep the same native owner.

`memoryUsage()` explicitly samples [Ghostty's page and image counters](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/scrollback.md#memory-use-guide-scrollback-memory).
Add resident and image bytes for each screen. Compressed bytes are already counted. Scanning
every page on every write would be expensive. Keep this an on-demand measurement, separate
from JavaScript heap, WebAssembly capacity, native reservations and process memory.

### Make unused code removable and measure what actually ships

The generator emits named layouts from the signed module. A field read references an individual
ES module declaration. Full ABI descriptions remain available to the release tests. At load time verify all 216
function exports and their parameter counts. Packed bit positions come from the loaded
module, as [render.h](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/render.h)
requires. Keep the signed engine intact. Maintain separate imports for the adapter, Canvas,
client and programmatic readers. The package includes JavaScript and declarations without
maps pointing at absent TypeScript source.

[Bun](https://bun.com/docs/bundler), [esbuild](https://esbuild.github.io/api/#tree-shaking)
and [Rollup](https://rollupjs.org/configuration-options/#treeshake) can eliminate unused ES module
declarations, with different rules for property reads and initialization. A source graph check
alone cannot establish the result. Build actual consumers of the unpacked artifact. Count separate
WebAssembly and CSS once and count embedded WebAssembly inside its JavaScript.

## Evidence

The [release measurements](../benchmarks/1.17.0.md) include raw samples, matching output checks,
artifact fingerprints and costs that did not improve. The [bundle tests](../../packages/ghostty-vt-js/test/headless-bundle.test.ts),
[observer matrix](../../packages/ghostty-vt-js/test/observation-contract.test.ts),
[native reader](../../packages/ghostty-vt-js/test/native-reader.test.ts),
[writer and restore tests](../../packages/ghostty-vt-js/test/native-writer.test.ts)
and [Canvas tests](../../packages/ghostty-vt-js/test/canvas-frame.test.ts) enforce the boundaries.
A benchmark of an internal parser without effect callbacks cannot establish the cost of a public
write. Verify identical inputs and visible columns for every timed run. Timings and garbage
collection remain runtime observations, even when the bytes and counts are repeatable.
