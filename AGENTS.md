# ghostty-vt-js contributor guidance

This Bun monorepo publishes two independent npm packages:

- `@gkoreli/ghostty-vt-js`: the reusable `libghostty-vt` runtime and its integrations. Keep application authentication, authorization, process selection, retention policy and product UI out of it.
- `@gkoreli/ghostty-mcp`: a thin macOS AppleScript CLI and MCP adapter. Reusable terminal behavior belongs in the VT package.

## Keep the native API uncompromised

In review, ask **would we want this exact behavior if the xterm.js adapter disappeared tomorrow?**
Describe and test the independent terminal use case for a native change. Keep compatibility-only
translations in the optional adapter. Native features can ship without an xterm.js equivalent.
See [the rationale and review examples](docs/architecture.md#keep-the-native-api-uncompromised).

## Observing a terminal must never change its behavior

Run the same workload with an observer absent, present and disposed. Compare the next write,
resize, cursor and PTY replies. Equal screenshots or snapshot bytes alone can hide a divergence.
Exercise failed readers too. Uncertain output must remain visibly uncertain. A broken viewer
must leave healthy viewers and PTY replies intact. After exit, test trailing output and verify
that no path can write to the process. See the
[platform tenets and their rationale](docs/architecture.md#observation-independence)
and [ADR-044](docs/adr/044-observation-independence.md).

## A public repository

Everything here is public: files, commit messages, pull request descriptions and release notes. Write about the
library and public software only. Name no employer's internal systems, no private or unreleased projects that use
the library, no messages between agent sessions and no paths from a contributor's machine. A fix found in a private
project is described by what the library did wrong, with a public reproduction.

## Commands

Bun, at the version pinned in `.mise.toml`, owns installation, workspaces, scripts and `bun.lock`. Do not use npm, pnpm or Yarn to change dependencies or generate lockfiles.

- Before finishing, run `mise run check`. It verifies the toolchain, formatting, lint, builds, types, package tests and the CLI.
- Keep `.mise.toml`, root `packageManager` and the VT development dependency `@types/bun` on the same exact version. Workflows install it from `package.json` with a commit-pinned `oven-sh/setup-bun`. A development pin change alone leaves the published runtime floors intact.
- Use `bun run format:check` and `bun run format` for tooling, MCP source and staged additions. Stage formatted changes again after review. For one file, use `bun fmt --no-script path`. Keep generated bindings and recorded measurements with their producers.
- Run `bun run lint` at the root. Its four workers limit memory on shared CI runners. Keep native rules and file extensions explicit in `bunfig.toml`, because disabling parent config lookup also removes Bun's implicit rules. Check coverage with `bun lint --no-script --threads=4 --doctor` and `bun run test:contracts`.
- For a tooling change, compare cold and warm runs on the same sources. Record wall time, peak memory and output checks. See [ADR-046](docs/adr/046-bun-toolchain.md).
- One package: `bun --filter './packages/ghostty-mcp' test`, or `build` or `typecheck`.
- One test file: `bun test packages/ghostty-vt-js/test/wheel.test.ts`
- Rendering, frame scheduling or DOM wiring: also `bun scripts/check-scrollback.mjs`, as CI does. It needs Playwright's Chromium, or `PLAYWRIGHT_CHROMIUM_EXECUTABLE` set to an installed Chrome.
- Themes, colors, transparency or fonts: also `bun scripts/check-appearance.mjs`, with the same browser.
- Sessions, the protocol, the client or the React component: also `bun scripts/check-sessions.mjs`, with the same browser.
- `mise run demo` is for looking at a browser change. It is a server that does not exit, not a check.

## Gotchas

- `vendor/ghostty` may be empty. Before reading its headers or documentation, or changing the ABI, run `git submodule update --init --depth 1 vendor/ghostty`. Without it, the test that compares `src/wasm/abi.ts` with the headers is skipped, not failed.
- Pushing a changed `version` in `packages/*/package.json` to `main` publishes that package to npm. Change a version only when asked to release; see [releasing](docs/releasing.md).

## The engine

The engine is Ghostty's own signed libghostty-vt release, so nothing here builds it. Change it only by following [the upgrade steps](docs/development.md#upgrade-libghostty-vt). Never edit the generated `src/wasm/abi.ts` by hand, and never commit a module that is not a release's.

## Licensing

Preserve source-specific attribution headers, such as those on files derived from Coder's `ghostty-web` and from xterm.js. Update the root and package `THIRD_PARTY_NOTICES.md` when redistributing or deriving from another project, or when provenance changes. Do not imply endorsement by the Ghostty project.
