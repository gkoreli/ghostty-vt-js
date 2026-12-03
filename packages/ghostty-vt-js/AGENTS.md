# @gkoreli/ghostty-vt-js maintainer guidance

## Responsibility

This package owns the reusable Ghostty VT runtime:

- direct declarations and wrappers for the canonical `libghostty-vt` C ABI;
- the WebAssembly kernel (`src/wasm/`): loading and checking the release module, allocation, handles, results, and the generated ABI;
- headless terminal state and formatting;
- browser input, rendering, selection, links, scrolling, and effects;
- geometry, session protocol, PTY host, React adapter, and themes.

It does not own process selection, authentication, authorization, retention policy, or product UI.

## Source of truth

`vendor/ghostty/include/ghostty/vt`, Ghostty's official examples (`example/wasm-vt`) and its libghostty-vt documentation (`dist/doxygen/pages/`: `stability.md`, `conventions.md`, `sized-structs.md`, `memory.md`, `features.md`, `release-notes.md`) define behavior, at the `vt-X.Y.Z` tag `wasm/release.json` names. The C ABI is stable within 1.x: a minor release only adds functions, types, enum values and sized-struct fields.

The engine is that release's own signed module (docs/adr/029). For an upstream update:

1. Run `mise run wasm:update` from the repository root (the latest stable release, or `-- X.Y.Z`). It verifies both minisign signatures and the checksum, writes `wasm/ghostty-vt.wasm` and `wasm/release.json`, moves `vendor/ghostty` to the tag and regenerates `src/wasm/abi.ts`.
2. Read the header commits it lists, the `abi.ts` diff and `release-notes.md`.
3. Use what the release adds where it makes a wrapper simpler or faster; update wrappers and tests for anything changed.
4. Run `mise run check` (it includes `test/release.test.mts`) and the browser demo.
5. Commit the module, the record, the pin and the generated ABI in one change.

`src/wasm/abi.ts` is generated: never edit it by hand. A new major version is a migration with its own ADR.

## Invariants

- Effect callbacks copy borrowed WASM bytes before dispatch and never re-enter the parser.
- All inbound terminal output uses the write queue.
- Query responses travel outward to the PTY.
- Render readers share one `beginFrame()`/`endFrame()` snapshot.
- Memory views are reacquired after calls that can grow WASM memory.
- One object owns cell metrics, grid decisions, and canvas placement for each terminal.
- The canvas cannot participate in the measured host's layout flow.
- A session host is the only writer of PTY size; clients propose geometry.
- Replay is a self-contained screen reconstruction, never an arbitrary byte suffix.

Detailed browser invariants and the capability matrix live in `src/browser-terminal/AGENTS.md`. Rationale lives in `../../docs/architecture.md`.

## Commands

Use repository-root mise tasks. Package-specific commands are available through:

```bash
bun --filter './packages/ghostty-vt-js' build
bun --filter './packages/ghostty-vt-js' typecheck
bun --filter './packages/ghostty-vt-js' test
bun --filter './packages/ghostty-vt-js' demo
```

## Attribution

Files derived from Coder's `ghostty-web` retain their source headers. `write-buffer.ts` retains its xterm.js attribution. Update the package and repository notices when provenance changes.
