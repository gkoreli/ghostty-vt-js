# ADR-046 · Bun 1.5 for development and checks

**Accepted 2026-12-26**

## Why change the toolchain

At `68162d6`, Bun 1.4.5 already managed the workspace, ran tests, checked types and built the demo. TypeScript emitted the VT library and declarations. The MCP bundle used tsup, and release jobs parsed manifests and compared versions with inline Node programs. There was no formatter, lint configuration, CSS utility plugin or repository Git hook to migrate. The dependency and bundle boundary tests in the two packages remain independent checks.

## Decisions

- Pin [Bun 1.5.0](https://bun.com/blog/bun-v1.5) in mise and the private root manifest. The four workflows pin [setup-bun](https://github.com/oven-sh/setup-bun/tree/v2.2.0) by commit and select the version from the root manifest. The release job disables the action cache. The development pin changes no public runtime requirement.
- Use [Bun's formatter](https://bun.com/docs/format) for the maintained tooling and MCP code. Check files added after adoption in CI. A full rewrite of the existing SDK and documentation would obscure functional changes. The ABI generator, benchmark recorders and upstream source keep their own output. See the [formatting scope](../development.md#formatting-and-linting).
- Use [Bun's linter](https://bun.com/docs/lint) on all workspace JavaScript and TypeScript. A parent ESLint config can affect a nested checkout even with a local `[lint]` section. With `configLookup = false` alone, 1.5.0 checked only 14 JavaScript files with zero rules. Explicit extensions, native plugins, globals and rules restore coverage. Four workers limit concurrency. Warnings and stale directives fail the check.
- Keep the two VT type checks separate. The library compiles against Node and browser types. Tests, scripts and the demo can use Bun globals. Keep TypeScript 7 for the file-per-module library build and declaration output.
- Build the MCP executable with [Bun's Node target](https://bun.com/docs/bundler). External packages keep the VT loader beside its WASM file. Splitting keeps the server out of CLI startup until `serve`. The executable keeps its Node shebang. The built CLI matched tsup on help, invalid commands, initialization, all eight tool schemas and rejection of malformed input under Node 22 and 24, Bun 1.4.2 and Bun 1.5.0.
- Use [Bun.semver.order](https://bun.com/docs/runtime/semver) after selecting stable versions. Use [Bun.Archive](https://bun.com/docs/runtime/archive) to inspect the actual packed dependency. Read the archive as bytes so recovery on Bun 1.4 also works. Node and npm still perform trusted publishing.

## Evidence

These are measurements of the same revision (`68162d6`) on macOS arm64, Apple M5, 10 cores and 24 GiB. The baseline check included 583 VT tests, 18 MCP tests and the CLI smoke test. The ABI test used the headers at the Git pin. Live AppleScript automation stayed opt-in.

Each cell gives median wall milliseconds and the largest observed peak resident memory in MiB, before → after. Three cold processes used separate empty temporary and transpiler caches, with build output cleared for cold builds. Warm runs reused the last cache. Each check used five warm runs, individual VT tests seven and the MCP build nine. Dependencies were installed. The operating system file cache was left intact. Memory samples sum the process tree roughly every 0.5 ms and use the kernel high-water mark as a lower bound. Shared pages can count more than once.

| Workload                                    |             Cold ms |             Warm ms |            Cold MiB |            Warm MiB |
| ------------------------------------------- | ------------------: | ------------------: | ------------------: | ------------------: |
| Original workspace check, Bun 1.4.5 → 1.5.0 | 5915.623 → 4465.530 | 5905.978 → 4089.228 | 1301.141 → 1064.578 | 1320.828 → 1068.750 |
| VT parallel tests, same runtimes            | 5551.333 → 3299.830 | 5322.439 → 3260.237 | 1311.484 → 1067.156 | 1273.969 → 1056.891 |
| MCP build, tsup on Node 24.22.2 → Bun build |     72.348 → 13.924 |     71.036 → 13.526 |     95.719 → 20.172 |     95.656 → 19.906 |
| Demo WASM encodings, Bun 1.4.5 → 1.5.0      |     53.626 → 17.761 |     52.907 → 17.748 |     62.516 → 26.234 |     61.781 → 26.234 |

The workspace comparison isolates the Bun upgrade. It predates the new gates, MCP build and later SDK commits. The compiler launcher gained only 1.18× cold and 1.11× warm under Bun. Running the MCP tests in parallel was slower. Keep the old invocations in both cases. The release generator, Pages build and pack commands already ran on Bun and some took longer on 1.5.0. Measure these individually when changing them.

### Independent formatter and lint comparisons

Prettier 3.10.2 and ESLint 10.16.0 were temporary reference tools. There was no existing repository command to time. Both comparisons used three cold and five warm runs.

| Reference → Bun                        |           Cold ms |           Warm ms |         Cold MiB |         Warm MiB |
| -------------------------------------- | ----------------: | ----------------: | ---------------: | ---------------: |
| Prettier → Bun, 358 common files       | 2223.827 → 19.654 | 2112.663 → 20.294 | 417.938 → 36.297 | 421.312 → 36.422 |
| ESLint → Bun, identical 87-rule config | 1644.394 → 27.578 | 1371.652 → 26.053 | 842.281 → 39.016 | 676.844 → 37.953 |

The formatter outputs matched byte for byte on the first pass. Both wanted to change 305 files. Bun also handled the mise TOML file. JavaScript modules, TypeScript, TSX, JSON including commented TypeScript configs, CSS, HTML, YAML and Markdown were covered. SVGs, binary assets, Git metadata, plain licenses and the Bun lockfile stay outside this formatter. Bun 1.4.5's unused formatter was already fast and took 12.825 ms warm versus 16.204 ms in 1.5.0 on all 359 files.

The reference lint run used the recommended JavaScript and typescript-eslint 8.74.0 rules with Node, browser and Bun globals. All 88 diagnostics matched by file, position, severity and rule. The workspace uses 97 native rules including React and Bun test rules. No type-aware lint rules were in use. Type checking and the package architecture tests remain part of the gate.

## How to verify a future update

Run `bun install --frozen-lockfile`, `mise run check`, `bun run pack:dry-run`, the Pages build and the [Chromium checks](../development.md). Compare the same workloads and outputs before accepting a new benchmark result. In particular, the xterm.js 6 browser bundle installs a global message listener that kept Bun alive after all four write-burst samples. Use Node 24 for that comparison. The final sample alone cannot establish a successful exit.
