# ghostty-vt-js contributor guidance

## Scope

This Bun monorepo publishes two independent npm packages:

- `@gkoreli/ghostty-vt-js`: reusable `libghostty-vt` runtime and integrations;
- `@gkoreli/ghostty-mcp`: macOS AppleScript CLI and MCP adapter.

Do not move application authentication, authorization, process policy, or product UI into the VT package.

## Keep the native API uncompromised

In review, ask **would we want this exact behavior if the xterm.js adapter disappeared tomorrow?**
Describe and test the independent terminal use case for a native change. Keep compatibility-only
translations in the optional adapter. Native features can ship without an xterm.js equivalent.
See [the rationale and review examples](docs/architecture.md#keep-the-native-api-uncompromised).

## A public repository

Everything here is public: files, commit messages, pull request descriptions and release notes. Write about the
library and public software only. Name no employer's internal systems, no private or unreleased projects that use
the library, no messages between agent sessions and no paths from a contributor's machine. A fix found in a private
project is described by what the library did wrong, with a public reproduction.

## Toolchain

- Bun 1.4.5 owns installation, workspaces, scripts, and `bun.lock`.
- Mise pins Bun and minisign and exposes repository commands. No Zig: the engine is libghostty-vt's signed release module (ADR-029).
- Do not use npm, pnpm, or Yarn to mutate dependencies or generate lockfiles.

## Validation

Run `mise run check` for TypeScript build, type checking, package tests, and CLI smoke tests. Run `mise run demo` for browser changes. Change the engine only through `mise run wasm:update`.

## Upstream changes

The engine is a libghostty-vt release: `packages/ghostty-vt-js/wasm/ghostty-vt.wasm` is the release's signed `ghostty-vt-X.Y.Z-small.wasm`, `wasm/release.json` records which, and `vendor/ghostty` is pinned to its `vt-X.Y.Z` tag for the headers, examples and documentation. Use `mise run wasm:update` (the latest stable release, or `-- X.Y.Z`); it verifies the signatures, moves the pin and regenerates `src/wasm/abi.ts`. Read the header commits it lists and the release notes, update wrappers and tests, and commit the module, the record, the pin and the generated ABI together. Never edit `abi.ts` by hand, and never commit a module that is not a release's.

## Licensing

Preserve source-specific attribution headers. Update `THIRD_PARTY_NOTICES.md` when redistributing or deriving from another project. Do not imply endorsement by the Ghostty project.
