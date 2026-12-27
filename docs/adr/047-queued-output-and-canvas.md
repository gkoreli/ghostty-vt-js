# ADR-047 · Own queued terminal output and measure Canvas work separately

**Implemented in [1.18.0](../../packages/ghostty-vt-js/CHANGELOG.md#1180---2026-12-27) · 2026-12-27**

Extends [terminal geometry](027-terminal-geometry-session-authority.md),
[synchronized output](028.2-synchronized-output-frame-hold.md),
[ligatures](036-ligatures-by-joined-runs.md) and
[terminal working memory](045-terminal-working-memory.md).

## Why

The [1.17.0 comparison](../benchmarks/1.17.0.md#against-ghostty-web-040-next66gf027daf)
recorded later cursor replies and later Canvas marker reads on plain logs, styled logs and
CJK text than ghostty-web. Both packages shipped the same signed libghostty-vt 1.1.0 module.
The browser decides when to give a page another frame. A writer also decides when it can
release caller memory and when another write may run. We needed a way to distinguish those
costs while preserving the screen and the order of replies.

We traced [Coder's dispatch](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/terminal.ts#L293-L333)
and [native bridge](https://github.com/coder/ghostty-web/blob/f027daf0840c4907efc66495dac9cc87b0ac159e/lib/vt/bridge.ts#L875-L937).
At that revision, a write with no callback, pending timer or parsed-event listener runs
synchronously. The queued path copies bytes. Both use a reusable native window. Coder also
checks for a width change after parsing, which exposed a reproducible mismatch in our grid.

## Decisions

### Keep one ordered, asynchronous browser writer

A host can recycle a network buffer as soon as `write` returns. A reply listener can enqueue
more output while earlier writes, restores or geometry decisions are pending. Each completion
must see the prefix it acknowledges. Keep [the queue](../../packages/ghostty-vt-js/src/browser-terminal/write-buffer.ts)
as the only writer and let each logical write finish delivering effects before parsing the next.
Measure the 12 ms cooperative budget with a [monotonic clock](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now).
A single large write can exceed that budget. Keep message-based wakeups in hidden pages.
Ghostty's [effect rules](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/effects.md?plain=1#L38-L59)
explain why dispatch waits for the engine to return.

The queue snapshots byte views. Reuse spare storage only after parsing that chunk, including
its effects. Check the intrinsic typed-array length because a subclass can override `length`.
Take a single typed-array copy for shared inputs, which another agent can grow concurrently.
The per-queue spare list has a 2 MiB ceiling and a [weak reference](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/WeakRef).
Correctness never depends on reuse, collection timing or a finalizer. Pending work has a strong
owner and is never dropped to meet a spare-storage budget.

In the [controlled comparison](../benchmarks/canvas.md#what-reuse-saves), disabling reuse
more than doubled cumulative new backing capacity. Keeping reuse reduced the time the
producer spent inside `write`. Both configurations still copied each caller's bytes and
delivered the same terminal replies and screens.

[TerminalInput](../../packages/ghostty-vt-js/src/wasm/terminal.ts) recognizes the queue's private
snapshot. The caller cannot transfer its unread tail during a clipboard decision. Synchronous
callers still need protection against transfer and aliases into WebAssembly. Keep the small
persistent window. Larger queued byte chunks share a growing window until a microtask releases
it after the drain. Disposal releases it immediately. Use the original allocation length when
freeing and bind views again after [memory growth](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Memory/grow).

On the signed module, fresh requests for 65,528 and 65,529 bytes grow linear memory by one and
two pages respectively. Leave eight bytes of headroom when sizing a queued window. The
[probe](../../packages/ghostty-vt-js/test/input-window.test.ts) measures the actual allocator.
Recheck this choice on upgrade. The [ABI](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/lib/allocator/wasm.zig#L21-L42)
does not promise an allocation size class. No caller has to align or split their output.

### Reconcile columns at a logical write boundary

When DEC private mode 40 permits [DECCOLM](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html),
Ghostty can change width during parsing. The final mode bits alone cannot establish the width.
Read `COLS` once from the consumed staging area at the end of the write. Only columns can
change this way in [this engine](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/Terminal.zig#L4923-L4959).
Reconcile any difference with the host grid before delivering effects. A query within that
write retains the answer the engine generated, including a temporary width. A later write
uses the host grid. Never change this boundary when adding a command observer or changing
input window sizes.

[Native resize](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/Terminal.zig#L5013-L5047)
can clear mode 2026 without reporting a release, even if the width stays the same. Only real
[mode transitions](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/stream_terminal.zig#L2105-L2115)
trigger hold starts. A second start without a release therefore supersedes the older capture.
Painting a completed update still leaves the following hold active. Preserve a new hold
begun after DECCOLM in the same write, and suppress mode 2048 reports for a correction that
did not resize the host. See the [frame tests](../../packages/ghostty-vt-js/test/render-scheduler.test.ts)
and [observation controls](../../packages/ghostty-vt-js/test/observation-contract.test.ts).

### Capture the first completed prefix

A program can print `ready`, start a hold and overwrite it in one chunk. Waiting for a prior
release misses that first completed prefix. Follow the [rendering guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/rendering.md#L102-L178)
on **every** hold start. Snapshot the native state immediately and leave its header and row
decoding to a display tick. A clean first snapshot needs no paint. Compare cursor and
appearance as well as row damage before deciding that it is clean. A new capture supersedes
the previous one. The [Chrome regression](../../scripts/check-scrollback.mjs) checks the
initial prefix, twenty consecutive updates and the final release on both backends.

### Reduce work without changing what the font shapes

Resolve a row's style and colors through the [batched cell getter](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/render.h#L1172-L1206).
It stops at the first absent field. Read the background separately when the foreground is
absent. [Raw background cells](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/src/terminal/c/render.zig#L836-L868)
carry RGB directly or an index into the captured palette. Reuse the previous resolved index
only in its row. Carry the explicit-background flag through both renderers and history so a
program's fill stays opaque even when its color matches the theme.

Resolve effective ligature paint only for matching sequences. Preserve cursor breaks, glyph
positions, wide spacers, clusters and overhang. Read geometry once per paint and combine adjacent
equal backgrounds on shared device-pixel edges. Joining arbitrary words could change kerning,
fallback glyphs or bidirectional text. Skipping repeated rows by hash would also miss palette,
selection, font and other differences that matter to the viewer.

### Reserve a paint without parsing in a frame

An application that requests an animation callback after `write` may want to align an overlay
with the new terminal contents. Scheduling the paint only after the drain registered it behind
that observer, even if the entire burst had parsed before either callback ran.

On the first enqueue, reserve one animation callback for the visible renderer. A completed
write or another visual change makes the frame ready. If the callback runs before either,
return immediately. The eventual drain requests its own frame. No parser work moves into
animation callbacks. Idle displays sleep and hidden drains still deliver notifications.
Use the write callback for reliable completion and `onRender` for damage that was actually drawn.

### Measure what the user can observe

Use the [paired comparison](../benchmarks/1.18.0.md#canvas) alongside the original cadence test.
The [development investigation](../benchmarks/canvas.md) records the earlier control runs.
Time return to the producer, the validated reply, renderer work and completed draw separately.
Use a second pass for Canvas readback. Animation callbacks run in
[registration order](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#run-the-animation-frame-callbacks).
A poll can run before another callback that draws in the same frame. Neither callback order
nor backing-store access establishes when a compositor presented a frame.

Keep exact output checks and native call counts in CI. Report timings with their workload,
distribution and environment. A faster renderer can share the same presentation opportunity,
and a synchronous caller can get a faster reply while remaining blocked for the entire parse.
