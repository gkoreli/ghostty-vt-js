# ADR-045 · Bound temporary work at the terminal boundary

**Proposed · 2026-12-26** · [Layering](033-headless-terminal-primitives.md) ·
[Incremental work](040-pay-for-what-changed.md) · [Observation independence](044-observation-independence.md)

## Why

A program can feed a multi-megabyte log in one write. Another can walk a short history once,
then keep the terminal open for hours. The first currently stages the whole input in WebAssembly.
The second leaves up to 2,000 decoded rows in JavaScript. At 200 columns the 1.16.0
[footprint fixture](../../packages/ghostty-vt-js/scripts/bench-footprint.ts) retains 400,000 cells
and reports 64.1 MB of Bun heap after collection. Releasing the rows brings the heap to 15.6 MB
without losing any of the 2,161 rows in Ghostty. A scrollback byte budget controls neither cost.

There is a similar distinction at build time. Verifying every layout against the pinned headers
is valuable. Shipping a table of every field's size, offset and type to look up a few offsets
has a different cost. Measure what a production import retains.

## Decision and checks

- Keep one authoritative history in the signed engine. Bound decoded work by cells as well as
  rows. Give callers stable values even when a cache entry is evicted. Never move the viewport
  to service a buffer read. Verify the next write, resize, cursor and replies against a control.
- The engine boundary owns temporary bytes. Keep the size, lifetime and deallocator together.
  Use [Ghostty's allocation conventions](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/include/ghostty/vt/wasm.h)
  and reacquire views after possible growth. An application write has one completion, regardless
  of staging. A single reader cannot hold a native borrow across a mutation.
- Give applications one way to inspect native memory on demand. The
  [scrollback guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/guides/scrollback.md#memory-use-guide-scrollback-memory)
  accounts for resident page bytes and images on both screens. Keep it distinct from
  process memory, JavaScript heap, renderer surfaces and shared WASM capacity. The caller
  owns policy. Do not scan pages after each write.
- Keep the binding generator and release checks authoritative. Retain only the layout data
  needed by running code. Keep the native import independent of adapters, and a value-only
  import independent of the engine. Check actual emitted bytes as well as the module graph.
- Measure through the same entry points an application uses. The old parser harness built
  an internal engine terminal directly, bypassing the public terminal's effects and
  continuation tracking. Use matched inputs, check the resulting screen, preserve samples
  and distinguish parse completion, drawing, pixel detection and presentation. Count bytes
  separately from timings. Neither elapsed times nor garbage collection are deterministic.

The alternatives include forking the module for a smaller ABI, maintaining a second history,
or reducing what a read returns. They trade away signed releases, a single source of truth,
or observable behavior. Retain all three and publish the remaining costs.
