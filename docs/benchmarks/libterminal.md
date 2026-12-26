# libterminal #41 · Chromium comparison with VT.js 1.15.0

I tested [libterminal at 03c94cc](https://github.com/openclaw/libterminal/tree/03c94cca45b201deb84e05f5238d2c16c2e3b889) against two npm packages, its pinned `ghostty-web@0.4.0` and [`@gkoreli/ghostty-vt-js@1.15.0`](https://www.npmjs.com/package/@gkoreli/ghostty-vt-js/v/1.15.0). I maintain VT.js. This release includes [#93](https://github.com/gkoreli/ghostty-vt-js/pull/93). I left the independent byte budget at its default.

Both passes verified the pin against libterminal’s lockfile and the [VT.js archive](https://registry.npmjs.org/@gkoreli/ghostty-vt-js/-/ghostty-vt-js-1.15.0.tgz) against npm’s SHA-512 integrity value. The harness checks the extracted manifest, imports the public `/canvas` and `/geometry` exports and serves the shipped WASM. Both JSON files record the archive integrity values and asset hashes.

- VT.js integrity `sha512-LjphXdsF8bdwIQsHwHkhOfqbvXSEiak97MnE/eoX+nTFKauVqz69HU3AL6d5sz2U9oXLIYiOqglg+pELtVzPcg==`
- WASM SHA-256 `88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b`

[Timing and memory job](https://github.com/gkoreli/ghostty-vt-js/actions/runs/51939919021/job/160587897774) · [Raw timing and readback samples](libterminal.json) · [Memory samples](libterminal-memory.json) · [Harness](../../scripts/bench-libterminal.mjs) · [Summary script](../../scripts/summarize-libterminal.mjs)

## Reproduce

Use Linux ARM64 for the closest match to CI, Bun 1.4.5, Node 24, tar and the Playwright version in the lockfile. Use the commit in the permalink to this file for a fixed checkout. The scripts fetch the pinned libterminal source and both npm archives. The baseline tarball must match libterminal’s lockfile integrity.

```bash
git clone --branch codex/libterminal-npm-1.15.0 https://github.com/gkoreli/ghostty-vt-js.git
cd ghostty-vt-js
bun install --frozen-lockfile
bun run playwright install --with-deps --only-shell chromium
set -o pipefail
bun scripts/bench-libterminal.mjs | tee /tmp/libterminal-time.log
LT41_MEMORY=1 bun scripts/bench-libterminal.mjs | tee /tmp/libterminal-memory.log
bun scripts/summarize-libterminal.mjs /tmp/libterminal-time.log /tmp/libterminal-memory.log
# Or recompute the tables directly from the recorded samples.
bun scripts/summarize-libterminal.mjs docs/benchmarks/libterminal.json docs/benchmarks/libterminal-memory.json
```

## Timing

One Linux ARM64 CI runner, headless Chromium 160.0.8195.19, 1280×720 viewport, DPR 1, 800×320 host, 80×20 grid, scrollback 100. Each build ran three rounds of each workload on each asset path. I alternated build order and opened a fresh browser context per case. Timing includes scheduling and pixel readback. The marker is a changed background pixel inside the last grid row. It measures canvas availability, which can precede actual display presentation.

**Burst.** Enqueue 32 blocks of 512 lines back to back, append a colored marker and request cursor position (DSR). Time to the reply includes waiting for any queued writes. Timing only the return from `write()` would favor a wrapper that queues work. After the reply, wait for an animation frame, check the pixel and verify the final marker text. Each case has one warm-up and four measured bursts. Times below are medians of 24 samples per build per workload. Throughput divides the 32 blocks’ bytes by time to reply and excludes the final probe and its marker from the byte count.

| 16,384 lines | Reply ms, pin → VT.js | MiB/s to reply, pin → VT.js | Canvas ms, pin → VT.js | Canvas p95 ms, pin → VT.js |
| --- | ---: | ---: | ---: | ---: |
| Plain | 21.7 → 3.15 | 45.8 → 315.59 | 27 → 16.5 | 27.7 → 16.7 |
| Unicode/CJK | 20.6 → 7.4 | 52.82 → 147.04 | 25.2 → 16.6 | 25.6 → 16.7 |
| Escapes | 29.7 → 19.9 | 27.67 → 41.29 | 34.4 → 33.2 | 34.7 → 33.4 |

**Paced output.** Following [#77](https://github.com/openclaw/libterminal/pull/77), warm up once, then time 32 batches of 512 numbered lines. Observe a changed pixel after each batch, check every retained line against the expected suffix and require 120–4,095 total rows, including the viewport. Each check happens before the next write and can affect its phase relative to the frame clock. These samples precede the burst test on each page. Medians and nearest-rank p95 pool both paths (192 samples per row per build).

| 512 lines | Canvas ms, pin → VT.js | Canvas p95 ms, pin → VT.js |
| --- | ---: | ---: |
| Plain | 11.75 → 26.7 | 13.2 → 29.6 |
| Unicode/CJK | 11.9 → 26.4 | 13.1 → 29.8 |
| Escapes | 12.1 → 26.3 | 13.1 → 29.8 |
| All | 11.9 → 26.45 | 13.1 → 29.7 |

This is a synthetic comparison on shared CI. It does not isolate parser speed or establish interactive typing latency. Treat small differences, especially escape-heavy burst timing, cautiously.

## Correctness

* **Retention.** Both builds passed 594 checks apiece (18 pages × 33 batches including warm-ups). The current pin retained 514–1160 total rows. VT.js retained 247–793. Ghostty can prune a whole page at once. The SDK allows space for one eviction at the current width, so a small target can retain extra rows. No private ABI or WASM changes. The test checks a bounded workload, with no promise of an exact 100-row cap.
* **Buffer readback.** Eight strings, each sent whole and byte by byte. On both asset paths, exact `translateToString(true)` matches went from 2/16 to 16/16. For example, `A👩🏽‍💻B` came back as `A👩B` on the pin. These are text checks, independent of font support or pixel-perfect glyph rendering.
* **Native colors.** Writable terminal with explicit foreground, background and cursor colors. OSC 10, 11 and 12 × BEL or ST × whole or split input. Exactly one native reply matching libterminal’s helper went from 0/12 to 12/12 on each path. The helper supplied the expected bytes only. Keep compatibility coverage for read-only routing, replay and other untested settings.
* **Lifecycle.** Both builds opened, gated keyboard input, forwarded writable input, resized, fit an immediately resized host, disposed twice and cleaned up after abort during the resize callback. Fitted sizes differed (38×9 vs 43×8). The bridge remeasures the host synchronously because an earlier version used stale dimensions.

## Startup and assets

| Metric | ghostty-web 0.4.0 | VT.js 1.15.0 |
| --- | ---: | ---: |
| Imports and WASM initialization, median ms | 25.5 | 27.4 |
| Through terminal open, median ms | 48.55 | 67.2 |
| Browser module bytes | 681918 | 233466 |
| WASM bytes | 423045 | 875305 |
| Generated Worker bundle bytes | 1476056 | 1481127 |
| Worker bundle gzip level 9, bytes | 441871 | 516013 |

Startup uses 18 fresh pages per build and ends before the first write. Browser and OS caches may be warm. Bundle sizes correspond to these fixtures.

I bundled libterminal’s browser controller from source and staged both builds under its expected paths. The candidate uses a single-WASM-URL test bridge for loading and fitting and the unmodified vt-1.1.0 WASM. The original generator ran under Node. Both asset readers ran under Bun, which served the bytes to Chromium. The readers agreed on bytes and content types for JS, WASM and the 41-byte shim. The candidate does not import that shim. SHA-256 values are in the raw data. This does not test a deployed Worker, standalone Node server, multi-URL loading, full cancellation behavior or the official release bundler. Public type checks, direct dependency integration, full memory qualification and libterminal’s release suite remain open.

## Browser process memory

[Raw samples](libterminal-memory.json) record a second pass, separate from timing. Every workload starts its own browser (36 total). After navigation and before module import, the harness starts sampling Linux /proc for the browser PID and descendants. Sampling continues through the last burst. It includes resident WASM and native pages, renderer and GPU processes, browser overhead and the test page. It excludes the Bun host and server.

PSS apportions shared pages. Summed RSS counts them once per process. Values are MiB, calculated from KiB in the JSON. Each row summarizes the highest value observed in each of six fresh browser instances per build (18 for All). These figures are browser footprints, not per-terminal allocations.

| Workload | Median peak PSS, pin → VT.js | Highest PSS, pin → VT.js | Median peak RSS, pin → VT.js | Highest RSS, pin → VT.js |
| --- | ---: | ---: | ---: | ---: |
| Plain | 230.8 → 292.76 | 232.62 → 293.03 | 521.55 → 586.5 | 529.05 → 589.48 |
| Unicode/CJK | 232.79 → 294.62 | 233.5 → 315.42 | 524.04 → 589.36 | 531.33 → 609.54 |
| Escapes | 229.27 → 296.64 | 229.89 → 297.48 | 519.9 → 590.79 | 522.51 → 595.33 |
| All | 230.8 → 294.44 | 233.5 → 315.42 | 522.46 → 589.24 | 531.33 → 609.54 |

The timer requested a sample every 15 ms. The largest gap was 28.1 ms, with 52–94 samples per instance. Process reads are sequential and transient peaks can fall between samples.

The [earlier comparison](https://github.com/gkoreli/ghostty-vt-js/pull/94) used a source build. Every measurement here comes from the new npm run.
