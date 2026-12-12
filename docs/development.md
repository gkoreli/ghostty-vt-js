# Development

[← Project overview](../README.md) · [Getting started](getting-started.md)

Prerequisites: [mise](https://mise.jdx.dev/) and Git.

```bash
git clone --recurse-submodules https://github.com/gkoreli/ghostty-vt-js.git
cd ghostty-vt-js
mise trust
mise install
mise run install
mise run check
mise run demo
```

Open **[the renderer showcase](http://localhost:4200/showcase)** for streaming output, smooth scrolling, color, and redraws with live metrics. Press **Play demo** to measure all four scenes. Before playback, after **Stop**, or at the end, click the terminal and type `help`. The showcase and playground share a browser-only prompt. Type `results` in the showcase to bring back a completed run.

The [interactive demo](http://localhost:4200) opens real local shells in two renderer panes. `PERF=1 mise run demo` enables its 10,000-line Canvas/GPU scroll scenario; open `/?left=canvas&right=gpu&scroll=auto`. See [measurement details](comparison.md#performance-evidence).

Mise pins Bun 1.4.5, and minisign 0.12 for checking Ghostty's release signatures. Bun owns workspaces and `bun.lock`. TypeScript 7 writes the build; `bun check` type-checks and `bun test` runs the tests ([ADR-030](adr/030-typescript-7-bun-check-bun-test.md)). No Zig is needed: the engine is libghostty-vt's signed release module.

| Command | Purpose |
|---|---|
| `mise run check` | Build, typecheck, package tests, and CLI smoke tests (about 5 s) |
| `bun test --changed` (in `packages/ghostty-vt-js`) | Only the tests the changed files reach; `-t <name>` for one test, `--watch` to rerun on save |
| `mise run demo` | Interactive terminal, renderer comparison, and `/showcase` |
| `bun scripts/check-scrollback.mjs` | Check that idle Canvas and WebGL2 panes stop requesting frames and wake on selection, output and scrolling. Requires Playwright Chromium or `PLAYWRIGHT_CHROMIUM_EXECUTABLE` |
| `mise run demo:record` | Record the renderer, four workloads and live performance counters. See [prerequisites](media/README.md) |
| `mise run demo:record-session` | Record the session demo. See [prerequisites](media/README.md) |
| `mise run pages:build` | Build the landing page, playground and renderer showcase into `dist/pages` |
| `mise run wasm:update` | Move to the latest stable libghostty-vt release (or `-- X.Y.Z`): download and verify its signed module, move `vendor/ghostty` to its tag, regenerate `src/wasm/abi.ts` |
| `bun scripts/update-wasm.ts --check` (in `packages/ghostty-vt-js`) | Compare `wasm/release.json` with the newest stable release. The weekly **libghostty-vt release watch** workflow runs it and opens an issue when a newer one is out |

An upgrade commits the module, `wasm/release.json`, the submodule pin and the generated ABI together, with the wrappers and tests the header diff calls for. CI validates both packages; stable version changes on `main` use npm Trusted Publishing. See [releasing](releasing.md), [ADR-029](adr/029-track-libghostty-vt-stable-releases.md) and the [ADR index](adr/README.md).

For native search and resize failures, see the [libghostty-vt 1.1.0 reports and standalone reproducer](upstream/libghostty-vt-1.1.0/README.md). Run the affected cases against the candidate module when upgrading.

## CI runners

CI and the Pages build run on `ubuntu-26.04-arm`; publishing runs on `ubuntu-26.04`. Both use Ubuntu 26.04, the newest image GitHub hosts ([runner images](https://github.com/actions/runner-images#available-images)). Both are standard runners, which are free and unlimited for public repositories; larger runners need a GitHub Team or Enterprise Cloud organization ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)). No job needs macOS: every check passes on Linux, the darwin-only `ghostty-mcp` pack included, and npm Trusted Publishing accepts any GitHub-hosted runner ([npm docs](https://docs.npmjs.com/trusted-publishers)).

A throwaway workflow ran CI's steps, plus the publish job's Node and npm setup, six times on each candidate on 2026-12-03. Times are in seconds, lower is better: medians, with the range where it is wide, in the whole seconds GitHub reports. The CI job's time leaves out the two publish-only steps.

| Runner | CPUs it got | CI job | `mise run check` | Wait for a runner |
|---|---|---|---|---|
| `ubuntu-26.04-arm` | Arm Neoverse-N2, Neoverse-V3 | **18** | **7** (6–12) | 5–9 |
| `ubuntu-26.04` | AMD EPYC 9V74 and 9V45, Intel Xeon 6975P-C | 22 | 11 (9–13) | 2–4 |
| `ubuntu-24.04` (before) | AMD EPYC 7763 | 26 | 14 (10–16) | 2–3 |

Arm64 finishes CI first. Publishing stays on x64 because `actions/setup-node`, which only the publish job runs, took 4 to 7 seconds on arm64 against 1 second or less in five of six x64 runs, and x64 got a runner sooner. A release therefore runs the checks on x64 after its pull request ran them on arm64.

CI also checks `src/wasm/abi.ts` against Ghostty's headers at the submodule's pin, checking out only those 35 files (about 3 s). Dependabot (`.github/dependabot.yml`) opens one pull request a week per ecosystem for the pinned actions and the workspace's dependencies, each release at least 7 days old.

## Public playground

[Run the renderer](https://gkoreli.github.io/ghostty-vt-js/) or [disconnect and reconnect](https://gkoreli.github.io/ghostty-vt-js/#sessions) in the session demo. [See how the trace was captured](media/README.md).

[Try the live GitHub Pages playground](https://gkoreli.github.io/ghostty-vt-js/playground.html), or open `/playground` on the local demo server. Its demo commands, ANSI editor, color samples, scrollback corpus, and alternate-screen dashboard run entirely in the browser. It does not connect to a PTY or execute shell commands.

`mise run pages:build` bundles the browser entry points, copies the committed WASM and license notices, and writes `dist/pages`. All asset URLs are relative so the build works under the repository's Pages subpath. The `GitHub Pages` workflow deploys changes on `main`; repository Pages settings use **GitHub Actions** as the source. No Ghostty submodule checkout or WASM rebuild is required.
