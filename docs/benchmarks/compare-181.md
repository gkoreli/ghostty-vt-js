## Parser timing against 1.8.1

A is the [1.8.1 tag](https://github.com/gkoreli/ghostty-vt-js/tree/ghostty-vt-js-v1.8.1) with libghostty-vt 1.0.2. B is [80e5efb](https://github.com/gkoreli/ghostty-vt-js/commit/80e5efbe7c67b2b10465e6d76fd52553350ba653) with libghostty-vt 1.1.0, before the package version changed. The baseline working tree's source, WASM and package manifest matched the tag. Both ran B's identical [parser harness](https://github.com/gkoreli/ghostty-vt-js/blob/80e5efbe7c67b2b10465e6d76fd52553350ba653/packages/ghostty-vt-js/scripts/bench-parse.ts).

Times are milliseconds per 8 MiB corpus. Negative changes mean less time. Changes use the median of the six paired percentages, so they can differ from the ratio of the displayed medians.

| Runtime | Output | A (ms) | B (ms) | Paired change | Range across pairs | B quicker |
|---|---|---:|---:|---:|---:|---:|
| Node v24.24.0 | Plain lines | 26.45 | 25.70 | -3.4% | -11.8% to +2.8% | 5/6 |
| Node v24.24.0 | SGR per word | 87.31 | 87.51 | -0.2% | -7.0% to +7.1% | 4/6 |
| Node v24.24.0 | CJK and combining marks | 66.85 | 62.51 | -2.6% | -10.4% to +14.9% | 5/6 |
| Node v24.24.0 | Full-screen redraws | 58.22 | 58.10 | -0.4% | -4.2% to +8.9% | 3/6 |
| Bun 1.4.5 | Plain lines | 25.15 | 26.03 | +3.0% | -2.3% to +19.7% | 1/6 |
| Bun 1.4.5 | SGR per word | 89.12 | 89.47 | -0.2% | -2.4% to +3.0% | 3/6 |
| Bun 1.4.5 | CJK and combining marks | 62.05 | 62.92 | +2.7% | -10.3% to +12.3% | 2/6 |
| Bun 1.4.5 | Full-screen redraws | 61.26 | 60.96 | -1.4% | -24.9% to +11.0% | 3/6 |

On one Linux x64 VM (AMD EPYC 9V74), all 24 processes ran serially on logical CPU 7. From each version's `packages/ghostty-vt-js`, run `taskset -c 7 <runtime> scripts/bench-parse.ts --engine ghostty` once per pair member. Odd rounds used Node A, Node B, Bun A, Bun B. Even rounds reversed this order. Each process did one warm-up and seven timed runs per corpus on fresh terminals. The time columns show the median of the six process medians.

Each corpus ends on a complete line or frame and takes 129 writes of up to 64 KiB at 200×50 with a 10,000-line scrollback limit. Input hashes matched across runtimes. The last run of each corpus in every process matched on visible graphemes and wide-character spacers. See [raw timings, hashes and method](compare-181.json).

The range reports the minimum and maximum of these six pairs. Treat small shifts that change direction between pairs cautiously. This comparison covers the whole parser path in these two source trees, including wrapper changes. It cannot isolate the engine change or predict drawing, input latency or session performance.
