---
title: Track libghostty-vt's stable releases, from its signed artifact and its own ABI manifest
date: 2026-12-03
status: accepted
author: Goga Koreli
parent: 026-browser-terminal-architecture.md
tags: [ghostty-vt, wasm, abi, release, architecture]
---

# ADR-029: Track libghostty-vt's Stable Releases

## Context

Until this ADR the package was built from `vendor/ghostty@09557e91d` (2026-08-10), a commit on Ghostty's `main`
compiled with Zig 0.16 by `mise run wasm:build`. The C API was pre-1.0, so every bump was a migration read from a
header diff (0.3.1, 0.6.0 in the CHANGELOG), and the wrapper defended itself against field movement by reading struct
layouts from `ghostty_type_json()` at run time (ADR-026 Decision 4).

Since then libghostty-vt became a product of its own:

- **A stable C ABI.** [`vt-1.0.0`](https://github.com/ghostty-org/ghostty/releases/tag/vt-1.0.0) (2026-11-06) is the first stable release, and
  `vt-1.0.2` (2026-11-24) the latest. "A program built against one 1.x release keeps working with every later 1.x
  release. CI checks every change against these rules": a minor release only adds functions, types, enum values and
  fields at the end of a sized struct (`dist/doxygen/pages/stability.md`).
- **Signed release artifacts.** Each release publishes `ghostty-vt-VERSION.wasm` (ReleaseFast) and
  `ghostty-vt-VERSION-small.wasm` (ReleaseSmall, "the recommended optimization mode for the web"), each with a
  minisign signature, and a signed `SHA256SUMS`, at [release.files.ghostty.org](https://release.files.ghostty.org/libghostty-vt/1.0.2/SHA256SUMS), signed with the key
  that signs Ghostty's own releases (`PACKAGING-LIBGHOSTTY.md`, "Source Tarballs" and "WebAssembly").
- **A typed ABI manifest in the binary.** `ghostty_type_json()` now reports, besides struct layouts, every enum with
  its values, every alias, packed struct, opaque handle and callback, with the ABI's pointer size and alignment
  (schema 1, 216 types in 1.0.2).
- **Documented conventions** (`dist/doxygen/pages/`): one result type whose errors are negative, keyed getters and
  setters that answer `GHOSTTY_UNSUPPORTED` for an unknown key, sized structs initialized with
  `ghostty_sized_init()`, one output-buffer shape (`buf`, `buf_len`, `out_written`, with a size query), and
  `ghostty_wasm_alloc`/`ghostty_wasm_free`/`ghostty_wasm_take_opaque` for WebAssembly hosts.
- **Fixes and speed a terminal on the web meets**: the formatter's tab stops, pending wrap, origin mode, blank cells and
  per-cell hyperlinks (ADR-027's amendment of 2026-12-03), render-state reads that are faster on wasm
  ([`74a233b54`](https://github.com/ghostty-org/ghostty/commit/74a233b54)), a structured cursor read and dirty-row iteration, and the release notes'
  fixes for resize with prompts (OSC 133), IL/DL with soft wraps, and snapshots.

The release we verified: `SHA256SUMS` and `ghostty-vt-1.0.2-small.wasm` both pass `minisign -V -P
RWQlAjJC23149WL2sEpT/l0QKy7hMIFhYdQOFy0Z7z7PbneUgvlsnYcV`; the module (839,034 bytes, sha256 `db63f0ed…`) imports
nothing and exports `memory`, `__indirect_function_table` and 214 functions; `ghostty_version()` is `1.0.2`.

## Decision 1: The engine is the release's own signed WebAssembly

The package ships `ghostty-vt-VERSION-small.wasm` from the release, byte for byte, and no longer builds one.

- `packages/ghostty-vt-js/wasm/release.json` records the version, the tag and the commit it names, the file's URL, its
  size and SHA-256, and the signing key. `mise run wasm:update` (`scripts/update-wasm.ts`) takes the highest stable
  `vt-X.Y.Z` tag, or the version after `--`; downloads the module and `SHA256SUMS` with their signatures; checks both
  signatures with minisign, the module against `SHA256SUMS` and its own `ghostty_version()`; writes the module and the
  record; moves `vendor/ghostty` to the tag; and regenerates the ABI module (Decision 2). Nothing in the repository
  needs Zig any more; mise installs minisign for this task.
- `test/release.test.mts` checks the committed module against the record (size, SHA-256, `ghostty_version()`), and the
  submodule's pin against the tag's commit. The pin is read from the git index, so it holds without the submodule. CI
  checks out only the headers at the pin (35 files, about 3 s; the tree is 90 MiB), so `generate-abi --check` runs
  there too.
- At load, the package checks that the module's major version is the one its bindings were generated for and throws
  otherwise, as stability.md's "Checking the Version" asks of a dynamically loaded library.
- `vendor/ghostty` stays, pinned to the tag, as the source of truth a reader follows: the headers, the examples
  (`example/wasm-vt`) and the documentation pages.

The alternative, building from the tag's source tarball with Zig 0.17, is reproducible but adds a toolchain to every
contributor for a file Ghostty already builds, signs and publishes. AGENTS.md said the official WASM "can be
reconsidered when its source commit and ABI can be pinned and verified against this wrapper"; a signed, versioned,
ABI-stable release is that.

## Decision 2: The ABI layer is generated from the release

`scripts/generate-abi.ts` writes `src/wasm/abi.ts` from two sources of the pinned release and nothing else:

- the binary's manifest (`ghostty_type_json()`): every enum as a frozen object of its values, every struct's size,
  alignment and field offsets, every alias, packed struct and opaque handle;
- the tag's headers: every `GHOSTTY_API` function, typed for WebAssembly from the manifest (an aggregate passed by value
  is a pointer, one returned by value is a pointer passed first, a 64-bit integer is a `bigint`), with its header and
  the first sentence of its documentation; and the integer `#define`s (result bits, formatter extras, style flags,
  modes).

The loader checks every export against the generated parameter counts before anything runs (`src/wasm/compile.ts`).
`test/release.test.mts` checks that the generated module says what the committed module's manifest says (the version,
every enum's values, every layout and size, every function and its parameter count), in CI too; with the headers
checked out it also runs `generate-abi.ts --check`, which fails unless the committed file is a fresh generation. Run-time
layout discovery goes: under a stable ABI a layout cannot move within a major version, and the test catches a module
that disagrees. Hand-copied enum values (`vt/enums.ts`) go with it.

## Decision 3: One kernel, and modules that hide it

`src/wasm/` becomes the one place that knows WebAssembly: loading the module once per realm, memory views reacquired
after every call that can grow memory, `ghostty_wasm_alloc`/`free`, opaque handles taken with
`ghostty_wasm_take_opaque`, results turned into errors named by `GhosttyResult`, sized structs from
`ghostty_sized_init`, and the output-buffer convention (try, read `out_written`, retry once on
`GHOSTTY_OUT_OF_SPACE`). The headless screen emulator and the browser terminal share this kernel; each entry point's
loader says only where the bytes come from (a file for Node and Bun, a URL for the browser). The per-header modules
(ADR-026 Decision 4) keep their place and their public API, and stop building pointers by hand.

### Loading a shared module

Cache the in-flight read and compilation together. A cold burst of sessions can share one file read or
fetch while each independently instantiated engine gets its own memory and callback table. Browser
and packaged sources have separate caches. A changed browser URL or a new preloaded file replaces the
active entry. Discard a rejected load or failed ABI check only if it still owns that entry.

Use [streaming compilation](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/compileStreaming_static)
for HTTP responses with the exact WASM media type. Choose the buffered path before consuming the body
when streaming is unavailable or the MIME type is unsuitable. Retrying a failed compile by fetching the
same binary again would hide the original failure and waste bandwidth. [HTTP content negotiation](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.3)
belongs to the server. Keep compression and decompression code out of the browser bundle.

## Decision 4: The replay is the formatter's reconstruction

`TerminalScreen.replay()` sets `GHOSTTY_FORMATTER_OPT_EXTRAS` to `GHOSTTY_FORMATTER_EXTRAS_ALL` without the palette
and the cursor position, then writes the cursor's CUP itself, last (ADR-027's amendment: the formatter's DECSTBM after
its CUP still moves the cursor home at `vt-1.0.2`). Tab stops return, fixed upstream.

## Decision 5: A row is read in one call, and its bit positions are the module's

The GPU frame and the Canvas rows read the render state through one reader, `vt/row-cells.ts`, a row at a time with
`GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW` ([`74a233b54`](https://github.com/ghostty-org/ghostty/commit/74a233b54):
"full-screen text read, per cell: 7.5 ns → 0.7 ns" on wasm). A packed cell gives the codepoint, width, hyperlink and
style id; only a style this row has not read yet, a background-only cell and extra codepoints need the per-cell
iterator. Style ids belong to a page and a row is in one page, so a style read once serves the rest of its row.

`render.h` says of the packed cell: "Bit positions aren't protected by ABI, so callers should parse them out of the
manifest from `ghostty_type_json`." So the reader takes them from the loaded module's manifest at run time
(`wasm/manifest.ts`, once per instance), unlike struct layouts, which the ABI freezes and Decision 2 generates. Any 1.x
module the loader accepts then decodes right.

Measured with `scripts/bench-render-state.ts` (200×50, full frames): plain text 144.8 → 13.3 ns per cell against
0.9.0, a style per word 196.7 → 70.1, an agent's UI 151.6 → 44.2 (`docs/performance.md`). Reading by column also ends
a fault of the old Canvas row reader, which counted a wide character's column twice and dropped a row's last cells.

## Consequences

- An upgrade within 1.x is `mise run wasm:update -- 1.x.y`, a review of the generated diff (additions only, by the ABI
  promise) and the tests. A new major is a migration with an ADR, as this one is.
- The README can say what is true: the package runs the latest stable libghostty-vt, as Ghostty signs and publishes
  it, through its native C ABI.
- The package no longer chooses its own build options. The release is built with every feature a WebAssembly build
  can have; Kitty graphics needs a clock, so "builds for targets without an operating system, such as
  wasm32-freestanding, never include `%kitty_graphics`" (`features.md`). Inline images are out of reach of any
  wasm32-freestanding build, ours before included.
- ReleaseSmall over ReleaseFast: ReleaseFast "measures 10-20% faster ... on escape-heavy terminal workloads" and is
  1,228,525 bytes as published against 839,034. The browser's first load decides for the small one; the choice is the
  file name in `scripts/update-wasm.ts`, recorded as `optimize` in `release.json`.

## Re-evaluation triggers

- A libghostty-vt 2.0 → a new ADR and migration.
- Ghostty publishes a WebAssembly build with fewer features (`-Dvt-features`) that still covers ours → consider it
  for size.
- The formatter writes its scrolling region before the cursor → drop the replay's own CUP.

## References

- libghostty-vt documentation at the tag: `dist/doxygen/pages/stability.md`, `conventions.md`, `values.md`,
  `sized-structs.md`, `memory.md`, `features.md`, `release-notes.md`; online at <https://lib.ghostty.org/vt/1.0.2/>.
- `PACKAGING-LIBGHOSTTY.md` at the tag: release files, signing key, WebAssembly build notes.
- `include/ghostty/vt/wasm.h` and `example/wasm-vt/` at the tag: the WebAssembly host contract and Ghostty's own example.
- [ADR-026](026-browser-terminal-architecture.md): effects through the function table (unchanged; the release exports
  its table) and the per-header split (kept); its run-time layout discovery is superseded by Decision 2.
- [ADR-027](027-terminal-geometry-session-authority.md), amendment of 2026-12-03: what the replay carries.
