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

Mise pins Bun 1.5.0 and minisign 0.12. Bun owns workspaces and `bun.lock`, runs `bun check` and `bun test`, and bundles the Node CLI. TypeScript 7 emits the VT library and its declarations. Minisign verifies Ghostty's signed module, so development needs no Zig. See [ADR-030](adr/030-typescript-7-bun-check-bun-test.md) and [ADR-046](adr/046-bun-toolchain.md).

| Command | Purpose |
|---|---|
| `mise run check` | Toolchain contracts, formatting, lint, builds, type checks, package tests and CLI smoke test |
| `bun run pack:dry-run` | After building, check the emitted VT.js declarations with only Node globals and list both packages' contents. |
| `bun run format:check` | Check formatting without changing files |
| `bun run format` | Format tooling, MCP code and staged additions |
| `bun run lint` | Check all JavaScript and TypeScript with four workers |
| `bun run test:contracts` | Check the toolchain, benchmark protocols, run order and detection of corrupted samples |
| `bun test --changed` (in `packages/ghostty-vt-js`) | Only the tests the changed files reach; `-t <name>` for one test, `--watch` to rerun on save |
| `mise run demo` | Interactive terminal, renderer comparison, and `/showcase` |
| `bun scripts/check-sessions.mjs` | Break and slow the connection of a viewer in Chromium, with React and without, and check that typing and output survive and that the session fits whoever uses it. Same requirements as the last one. |
| `bun scripts/check-appearance.mjs` | Read the pixels after a theme change, through a transparent background and with a late web font, with both renderers. Same requirements as the next one. |
| `bun scripts/check-appearance.mjs --atlas firefox` | Check WebGL2 glyph storage, interrupted draws and recovery with Playwright Firefox. Choose `chromium` or `webkit` for the same tests on another engine. |
| `bun scripts/check-offscreen.mjs chromium` | Compare WebGL2 surfaces at native and fractional scale. Check resize, display timing, input, context loss and fallback. Also accepts `firefox` and `webkit`. |
| `bun scripts/report-panes.mjs` | Replay the [seven-pane study](benchmarks/webgl2-panes/README.md#reproduce). Use `--readme` for highlights, `--rates` for the three update rates, `--plot` or `--offscreen` for matched differences and `--html` for the interactive page. |
| `bun scripts/check-pane-observer.mjs` | Track wterm WebGL2 submissions from output and an isolated class removal in Chromium, independently of timing. |
| `bun scripts/check-scrollback.mjs` | Check that idle Canvas and WebGL2 panes stop requesting frames and wake on selection, output and scrolling. Requires Playwright Chromium or `PLAYWRIGHT_CHROMIUM_EXECUTABLE` |
| `bun scripts/check-peers.mjs --json` | Recompute the four-library chart data from the [stable comparison](benchmarks/terminals.md). |
| `bun scripts/peers/tables.mjs` | Print the Markdown tables for the report and both READMEs. |
| `bun scripts/check-peer-surface.mjs <new.jsonl>` | Compare a passive screencast with a later screenshot before the next command, with and without motion outside the terminal. |
| `bun scripts/check-peer-panes.mjs <new.jsonl>` | Change the foreground and neighbor renderers independently, with capture off and on, and check the render event against the displayed row. |
| `bun scripts/check-peer-panes.mjs <new.jsonl> --contexts` | Vary the number of WebGL2 neighbors, verify context attributes and compare settled pixels. |
| `bun scripts/bench-peers.mjs <directory> --plan --only capture,program` | Preview which cycles need new observations. Use [the current protocol](benchmarks/1.19.0.md#verify-the-results) for the published release. |
| `bun scripts/browser-downloads.mjs` | Inspect the built VT.js package, including all initial chunks, and reuse the [archived comparison](benchmarks/browser-downloads.md). |
| `bun run check:benchmarks` | Verify the [current comparison](benchmarks/1.19.0.md), [December 27 archive](benchmarks/terminals.md), [seven-pane study](benchmarks/webgl2-panes/README.md), [1.18.0 measurements](benchmarks/1.18.0.md#reproduce), [1.17.0 archive](benchmarks/1.17.0.md) and [development comparison](benchmarks/canvas.md). |
| `bun scripts/check-webgl.mjs [directory] --json` | Verify one WebGL2 run. Omit the directory for the first run or supply `docs/benchmarks/1.18.0/webgl/repeat` for the repeat. JSON times use milliseconds. |
| `bun scripts/webgl-tables.mjs` | Print the archived 1.18.0 WebGL2 tables for both runs. |
| `bun scripts/bench-webgl.mjs <new-directory>` | [Repeat the WebGL2 comparison](benchmarks/1.18.0/webgl/README.md#reproduce) with pinned npm packages, hardware WebGL2 and timer queries. |
| `bun scripts/check-canvas-paired.mjs --json` | Report the recorded timing distributions, paired differences, operation counts and browser versions. Pass the results directory and unpacked VT package to verify its identity too. |
| `node scripts/summarize-cadence.mjs docs/benchmarks/1.18.0/same-engine.jsonl --pairs` | Compare cursor reply medians within each package order and preceding stream. |
| `node scripts/bench-screens.mjs <package>` and `node scripts/bench-replies.mjs <package>` | Compare a packed VT.js build with its pinned npm control in separate Node and Bun processes. Both are included in the release measurements. |
| `bun scripts/bench-path.mjs` | Measure what a person waits for in Chromium: a key press through a session host and back, streaming panes, a flood and its Ctrl+C, a first frame. `--package <dir>` measures another checkout. Take turns between two versions: load changes the numbers |
| `mise run demo:record` | Record the renderer, four workloads and live performance counters. See [prerequisites](media/README.md) |
| `mise run demo:record-session` | Record the session demo. See [prerequisites](media/README.md) |
| `mise run pages:build` | Build the landing page, interactive benchmarks, playground and renderer showcase into `dist/pages` |
| `mise run wasm:update` | Move to a libghostty-vt release: see [the upgrade steps](#upgrade-libghostty-vt) |
| `bun scripts/update-wasm.ts --check` (in `packages/ghostty-vt-js`) | Compare `wasm/release.json` with the newest stable release. The weekly **libghostty-vt release watch** workflow runs it and opens an issue when a newer one is out |

CI validates both packages; stable version changes on `main` use npm Trusted Publishing. See [releasing](releasing.md) and the [ADR index](adr/README.md).

## Formatting and linting

Run the commands from the root. `bun run format` uses the built-in formatter with a 120-column width. It covers the workspace manifests and TypeScript configs, workflows, build and browser checks, other tooling and MCP source and tests. It also picks up newly staged paths. Review the result and stage any formatting changes. CI compares added paths with the base of the pull request or push. The change that installs the formatter establishes the starting point for older files.

For an individual file use `bun fmt --no-script path`. The scope avoids rewriting the existing SDK and documentation in one large change. Generated ABI declarations, upstream files, recorded data and media have their own producers. Regenerate the ABI with its script and use `--check` to verify it.

`bun lint --no-script --threads=4` checks the full workspace. Both warnings and errors fail. A few expressions match terminal control bytes intentionally. Each exception explains the byte on the line where it matters, and an unused exception fails lint. Use `bun lint --no-script --threads=4 --doctor` to inspect active rules. Run `bun run test:contracts` after changing the toolchain.

The development pin lives in `.mise.toml`, `package.json#packageManager` and `@types/bun`. Each GitHub workflow reads the root manifest. Keep Node available for the TypeScript compiler launcher, Node-specific comparisons and the Node CLI. The release job still uses npm Trusted Publishing. The published packages keep their own runtime requirements.

## Upgrade libghostty-vt

The engine is the signed module of a libghostty-vt release ([ADR-029](adr/029-track-libghostty-vt-stable-releases.md)). In `packages/ghostty-vt-js`, `wasm/ghostty-vt.wasm` is the release's `ghostty-vt-X.Y.Z-small.wasm` and `wasm/release.json` records which one. `vendor/ghostty` is pinned to the release's `vt-X.Y.Z` tag for the headers, examples and documentation.

Within 1.x, a minor release only adds functions, types, enum values and sized-struct fields. A new major version is a migration with its own ADR.

1. Run `mise run wasm:update` for the latest stable release, or `mise run wasm:update -- X.Y.Z`. It verifies both minisign signatures and the checksum, writes the module and its record, moves `vendor/ghostty` to the tag and regenerates `src/wasm/abi.ts`.
2. Read the header commits it lists, the generated `src/wasm/abi.ts` and `src/wasm/abi/` diffs and `vendor/ghostty/dist/doxygen/pages/release-notes.md`.
3. Update wrappers and tests for anything that changed. Use what the release adds where it makes a wrapper simpler or faster. Update the [capability map](capabilities.md).
4. Run the affected cases of the [libghostty-vt 1.1.0 search and resize reports](upstream/libghostty-vt-1.1.0/README.md) against the new module.
5. Run `mise run check`, which includes `test/release.test.mts`, and look at the browser demo with `mise run demo`.
6. Add a CHANGELOG entry that names the release. Commit the module, `wasm/release.json`, the submodule pin and the generated ABI together.

Regenerate `src/wasm/abi.ts` and `src/wasm/abi/` together with `bun scripts/generate-abi.ts` in the VT package. Keep the generated files unchanged and commit only signed release modules.

## CI runners

CI and the Pages build run on `ubuntu-26.04-arm`; publishing runs on `ubuntu-26.04`. Both use Ubuntu 26.04, the newest image GitHub hosts ([runner images](https://github.com/actions/runner-images#available-images)). Both are standard runners, which are free and unlimited for public repositories; larger runners need a GitHub Team or Enterprise Cloud organization ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)). No job needs macOS: every check passes on Linux, the darwin-only `ghostty-mcp` pack included, and npm Trusted Publishing accepts any GitHub-hosted runner ([npm docs](https://docs.npmjs.com/trusted-publishers)).

A throwaway workflow ran CI's steps, plus the publish job's Node and npm setup, six times on each candidate on 2026-12-03. Times are in seconds, lower is better: medians, with the range where it is wide, in the whole seconds GitHub reports. The CI job's time leaves out the two publish-only steps.

| Runner | CPUs it got | CI job | `mise run check` | Wait for a runner |
|---|---|---|---|---|
| `ubuntu-26.04-arm` | Arm Neoverse-N2, Neoverse-V3 | **18** | **7** (6–12) | 5–9 |
| `ubuntu-26.04` | AMD EPYC 9V74 and 9V45, Intel Xeon 6975P-C | 22 | 11 (9–13) | 2–4 |
| `ubuntu-24.04` (before) | AMD EPYC 7763 | 26 | 14 (10–16) | 2–3 |

Arm64 finishes CI first. Publishing stays on x64 because `actions/setup-node`, which only the publish job runs, took 4 to 7 seconds on arm64 against 1 second or less in five of six x64 runs, and x64 got a runner sooner. A release therefore runs the checks on x64 after its pull request ran them on arm64.

CI also checks all generated bindings against Ghostty's headers at the submodule's pin, checking out only those 35 files (about 3 s). Dependabot (`.github/dependabot.yml`) opens one pull request a week per ecosystem for the pinned actions and the workspace's dependencies, each release at least 7 days old.

## Public playground

[Run the renderer](https://gkoreli.github.io/ghostty-vt-js/) or [disconnect and reconnect](https://gkoreli.github.io/ghostty-vt-js/#sessions) in the session demo. [See how the trace was captured](media/README.md).

[Try the live GitHub Pages playground](https://gkoreli.github.io/ghostty-vt-js/playground.html), or open `/playground` on the local demo server. Its demo commands, ANSI editor, color samples, scrollback corpus, and alternate-screen dashboard run entirely in the browser. It does not connect to a PTY or execute shell commands.

The [benchmark charts](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html) use a compact summary of the
checked-in records. Build Pages and run `bun scripts/check-benchmark-page.mjs` to test the controls, narrow
layouts, file requests and missing-data message with Playwright. The default
engine is Chromium. Pass `firefox` or `webkit` to check the other browsers.
The page updates the chart immediately but groups rapid changes to the URL,
since [browsers limit History API calls](https://developer.mozilla.org/en-US/docs/Web/API/History/replaceState#exceptions).
The test also reloads a link after 120 consecutive selections.
The [current protocol](benchmarks/1.19.0.md#verify-the-results)
uses the pinned releases and a verified pre-release build. Check npm tags explicitly before publishing new numbers.
Use the [release harness](benchmarks/1.18.0.md#reproduce) separately for version history.
Run `bun run check:benchmarks` to verify all saved evidence without starting a
browser. For the [1.19.0 session tables](benchmarks/1.19.0.md), run
`bun scripts/peers/release-sessions.mjs` with an optional unpacked 1.19.0
package path to verify its contents too. Reuse the samples when only docs,
metadata or calculations change. A new peer or browser needs a separate
matched comparison for the affected workloads. Preserve the original
protocol and package versions for every other result.

The [seven-pane WebGL2 study](benchmarks/webgl2-panes/README.md) measures
the build shipped in 1.19.0 alongside wterm 0.6.1. The chart test also opens that page with
JavaScript disabled and checks its controls, paired plots and file requests.
Run `bun scripts/report-panes.mjs --html` to regenerate it from the compressed
observations. Pages copies the HTML, CSS and both SVGs. The recordings
stay in the repository. Each interactive visit fetches only its chosen study.
The [December 27 archive](https://gkoreli.github.io/ghostty-vt-js/benchmarks.html?study=2026-12-27)
keeps direct API timings and the one-byte echo with their original packages.

**Check existing measurements first.**

- `bun run check:benchmarks` verifies output and recomputes the checked-in
  reports. `bun scripts/peers/release-charts.mjs --json` prints the current chart
  data. Neither command starts a browser.
- `bun scripts/bench-peers.mjs <directory> --plan --only capture,program` lists
  saved and missing cycles for the requested packages. Include the same
  candidate and surface options used to record them. Without `--plan` the
  recorder runs only missing cycles. With `--latest` it checks registry tags
  before collection. A file containing only part of a cycle fails validation.
  Keep it separately to investigate why collection stopped.
- The Node.js and Bun recorders also verify and reuse a matching output file.
  A new path explicitly requests fresh observations.
- Use `--peer wterm` or `--peer xterm` with `--include-offscreen` and an
  unpacked `--candidate` for a focused comparison with one changed library.
  Keep that recording in its own directory. The [decision record](adr/049-end-to-end-terminal-comparisons.md#reuse-completed-measurements--2026-12-28)
  explains when results can be reused.

The [consumer configuration](../packages/ghostty-vt-js/tsconfig.consumer.json) checks the actual declarations in
`dist`. It keeps `skipLibCheck` off and [limits global types](https://www.typescriptlang.org/tsconfig/types.html)
to Node. A source build can see a React namespace through a hook import that disappears from the
emitted declarations. The React entry imports the types in its public signatures explicitly so callers
can choose their own global types.

`mise run pages:build` bundles the HTML pages into `dist/pages` and copies the signed WASM and license notices.
Bun generates module preload links for the shared JavaScript, so the landing page and its embedded showcase can
reuse the terminal code. Only the three terminal pages preload the engine. The charts load their own script,
stylesheet and recorded results. Keep asset URLs relative so the site works under the repository's Pages subpath.

The `GitHub Pages` workflow deploys changes on `main`. Repository Pages settings use **GitHub Actions** as
the source. The site builds without a Ghostty submodule checkout or WASM rebuild.

### Cost of publishing the charts

The full check validates the raw observations, recomputes the public tables
and [chart data](benchmarks/terminals/charts.json), and rejects a stale copy.
Pages reads that small projection. This keeps a local preview from loading
the entire study. When parsing the evidence, use [`Bun.JSONL.parseChunk`](https://bun.com/docs/runtime/jsonl)
on the original bytes and check both `error` and `done`. The simpler `parse`
can silently accept a complete prefix if a later record is corrupt.

#### Seven-pane evidence

On December 28, 2026, the checker processed 23 additional recordings
with 2,352 visits and blocks. The JSON Lines total 138,931,299 bytes
before compression. The verifier now reads one diagnostic page at a
time from each decompressed file. It checks the schedule through the
end of the file. A previously decoded stripe can be reused only if all
16 RGB samples match. A different stripe must pass the color tests.

The [gzip trailer](https://www.rfc-editor.org/rfc/rfc1952#section-2.3.1)
can help size the first output buffer. The reader caps that hint and
keeps the complete gzip checks. Leaving one byte of space lets a
[full buffer](https://github.com/nodejs/node/blob/v24.22.2/lib/zlib.js#L447-L474)
finish without requesting another chunk. A different decompressor we
tried accepted extra bytes after the gzip stream. A regression test
covers that case.

| Same archive and output | Earlier checker | Sequential diagnostic reader |
| --- | ---: | ---: |
| Fresh cache, median ms / peak MiB | 1,439.70 / 610.23 | 1,365.89 / 508.19 |
| Reused cache, median ms / peak MiB | 1,437.50 / 611.47 | 1,375.43 / 507.00 |

[All 16 samples](benchmarks/webgl2-panes/tooling.json) used the same
archive, dependencies, Apple M5 and Bun 1.5.0. The two commits in
`original` and `checked` ran in alternating order. Each used three
fresh [transpiler caches](https://bun.com/docs/runtime/environment-variables)
and five runs reusing the last cache. We left the operating system
file cache alone. Node.js 24.22.2 timed
`/usr/bin/time -l bun scripts/check-benchmarks.mjs`. The table shows
median elapsed time and the largest peak resident set size. The
checker’s output matched byte for byte, with lower time and memory
in all eight pairs. These costs belong to repository validation.
The browser loads only the published charts.

#### Stable comparison

The following measurements cover the stable charts before the seven-pane
archive was added. They used an Apple M5, Bun 1.5.0 and macOS arm64.
Each cell shows median wall time in milliseconds and maximum resident set
size in MiB. [Individual runs and output hashes](benchmarks/terminals/tooling.json)
use `old` for the previous charts, `first` for the first four-library build
and `current` for the same data with the separate publication check.

| Command | Previous charts | First four-library build | Checked projection |
| --- | ---: | ---: | ---: |
| `check-benchmarks.mjs` cold | 101.59 / 104.67 | 291.77 / 217.13 | 288.82 / 195.63 |
| `check-benchmarks.mjs` warm | 99.72 / 102.84 | 289.59 / 215.72 | 288.77 / 204.19 |
| `build-pages.ts` cold | 81.68 / 108.39 | 207.32 / 215.22 | 19.19 / 47.86 |
| `build-pages.ts` warm | 82.79 / 107.39 | 206.03 / 216.45 | 19.44 / 48.03 |

Alternate isolated source trees with the same dependencies. Use three
fresh Bun transpiler caches, followed by five runs reusing the last cache.
Leave the operating system file cache alone. Node.js 24.22.2 timed
`/usr/bin/time -l bun scripts/<command>` and read peak RSS from its output.
The two four-library builds produced identical chart bytes. The older
validation output matched across all three trees after removing the new
study's status line. The new check covers more evidence and costs more
than the original. With separate Brotli quality 11 compression, the chart
HTML, JavaScript, stylesheet and JSON went from 11,601 to 26,442 bytes.
The terminal package and the demo's other pages do not load that data.
