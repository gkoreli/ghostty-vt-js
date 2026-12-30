# What the browser downloads

[Recorded byte counts](browser-downloads.json) · [Static inspection script](../../scripts/browser-downloads.mjs) · [Released benchmark results](1.19.0.md#browser-download) · [Loading guide](../getting-started.md#load-a-terminal-on-demand)

A complete VT.js WebGL2 terminal takes **314,698 Brotli bytes** in this build.
The JavaScript accounts for 70,016 bytes. The other **244,682 bytes (78%)**
are Ghostty’s signed engine. The engine alone is 2.69 times the whole xterm.js
WebGL2 download and 2.89 times the whole wterm WebGL2 download at these settings.
JavaScript tree shaking can help startup, but it cannot close that cold download gap.

## First terminal on an empty cache

We measured the [VT.js 1.22.1 package](https://github.com/gkoreli/ghostty-vt-js/tree/ghostty-vt-js-v1.22.1)
on December 30, 2026. The recorded JavaScript digest covers the distribution in the package.
The other rows reuse the [recorded assets](1.19.0/manifest.json) for
xterm.js 6.0.0 with WebGL addon 0.19.0, ghostty-web 0.4.0 and wterm 0.6.2.
These are file sizes. The [latency measurements](1.19.0.md) still apply to the
builds timed in that study.

Bun 1.5.0 minified browser ES modules with code splitting off. We compressed
each required file separately with Brotli quality 11 and gzip level 9.
JS, CSS and separate WASM columns use Brotli bytes. Embedded engines count
once inside JS. No HTTP headers, application code, fonts or source maps are included.

| Renderer | JS | CSS | Separate WASM | Brotli total | gzip total | Raw total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 70,016 | 0 | 244,682 | 314,698 | 387,015 | 1,145,481 |
| xterm.js DOM | 74,267 | 764 | 0 | 75,031 | 87,582 | 347,267 |
| ghostty-web Canvas | 148,964 | 0 | 0 | 148,964 | 180,281 | 635,927 |
| wterm DOM | 82,680 | 1,913 | 0 | 84,593 | 98,383 | 301,488 |
| VT.js Canvas | 57,945 | 0 | 244,682 | 302,627 | 372,450 | 1,097,664 |
| xterm.js WebGL2 | 90,111 | 764 | 0 | 90,875 | 122,414 | 472,577 |
| wterm WebGL2 | 82,680 | 1,913 | 0 | 84,593 | 98,383 | 301,488 |

xterm.js needs no WASM. Its [WebGL addon](https://github.com/xtermjs/xterm.js/blob/6.0.0/addons/addon-webgl/README.md)
adds rendering to the existing terminal. wterm embeds its built-in engine.
ghostty-web 0.4.0 also embeds an engine, with a different hash from VT.js.
The VT.js root includes WebGL2 and synchronous Canvas fallback. OffscreenCanvas
uses the same files. Choosing `/canvas` saves 12,071 Brotli bytes if the app
only needs Canvas 2D.

## Where the engine bytes go

These are **raw** [WebAssembly sections](https://webassembly.github.io/spec/core/binary/modules.html#sections)
including their headers. Other includes the eight-byte module header.
The last column counts exported names. The other columns count bytes.

| Engine | Code | Data | Export section | Other | Custom | Raw bytes | Export count |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js | 561,660 | 304,935 | 6,890 | 1,820 | 0 | 875,305 | 219 |
| wterm built-in | 80,262 | 12,061 | 1,041 | 275 | 0 | 93,639 | 59 |
| wterm Ghostty | 403,890 | 193,259 | 1,387 | 1,459 | 0 | 599,995 | 69 |

Code and data explain 774,272 of the 781,666 extra raw bytes over wterm’s
built-in engine. The export section explains just 5,849. None of the three
files has a custom section to strip. These figures locate the bytes. Compression
works across section boundaries, so a section’s raw length cannot predict the
savings from removing a feature.

VT.js ships the [signed ReleaseSmall build](../../packages/ghostty-vt-js/wasm/release.json)
of libghostty-vt 1.1.0. The loader checks 216 functions plus the memory and
callback table. Ghostty’s [optional feature switches](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/features.md)
can leave a function present while making it return `GHOSTTY_UNSUPPORTED`.
A valid function signature alone cannot establish that search, selection,
input or restoration works. [ADR-052](../adr/052-browser-engine-delivery.md)
explains the compatibility requirements for a smaller engine.

### Two useful controls

**Change wterm’s engine.** [wterm’s optional Ghostty backend](https://github.com/vercel-labs/wterm/blob/v0.6.2/packages/%40wterm/ghostty/README.md#architecture)
builds a patched Ghostty v1.3.1 with its own API. With `WTerm` and `GhosttyCore`
in one bundle, the JS still includes the built-in engine. That gives 87,151 JS
+ 1,913 CSS + 161,900 WASM = **250,964 Brotli bytes**. With splitting, Chrome
requested the entry, CSS and external Ghostty file and skipped the built-in
engine chunk. That visit needed about **211.5 kB** at the same compression
settings. In both cases WebGL2 was active, the buffer held `abc` and the cursor reply matched.
The [core’s loading rules](https://github.com/vercel-labs/wterm/blob/v0.6.2/packages/%40wterm/core/README.md#wasmbridge)
explain why the unused chunk can stay on the server.

**Hold the engine constant.** The [archived same-engine control](1.18.0/bundles.json)
used ghostty-web 0.4.0-next.66.gf027daf. Its embedded WASM has the same SHA-256
as this package. That Canvas bundle measured 392,406 Brotli bytes. It is a
prerelease. The stable ghostty-web row above uses the published 0.4.0 engine.

## When the files load

The following numbers are raw JavaScript bytes with Bun code splitting.
The VT.js example imports `init` from `/init`, calls it immediately and imports a module exporting
`Terminal` when a pane opens. The wterm example selects Ghostty explicitly.
Both configurations also load their separate WASM file.

| JavaScript | Initial | Deferred | All emitted |
| --- | ---: | ---: | ---: |
| VT.js init alone | 9,270 | 0 | 9,270 |
| VT.js init then Terminal | 10,256 | 260,787 | 271,043 |
| wterm with Ghostty | 192,403 | 124,887 | 317,290 |

Calling `init()` starts the engine download. The **10,256** bytes include the
application entry and all its static JavaScript dependencies. They exclude the
875,305 raw engine bytes. Opening the terminal then loads the renderer. Splitting
adds 867 raw JS bytes in total to this example. A page that may never open a
terminal can defer the whole import and `init()` together.

We checked the two-stage app on [the earlier development build](https://github.com/gkoreli/ghostty-vt-js/commit/08b4aac2b6e71fd4e51405b5ae9ddeb5a20838d5)
with Bun 1.5.0, esbuild 0.28.2 and Vite 8.3.4.
The initial JS requests accounted for 10,256, 9,601 and 9,363 raw bytes respectively.
Each build ran in Chrome 159, Firefox 162 and WebKit 27.2. Each made one engine
request and one streaming compilation. After rendering `ab界`, the screen
contained that text and the terminal reported row 1, column 5. We checked the row
after a frame, since a write callback signals parsing.

### A second visit

With a fresh cached engine and a changed application script, only the changed
files need transferring. Other libraries can also be cached. This scenario
does not measure a cold start.

The [Bun example](../../packages/ghostty-vt-js/demo/wasm-response.ts)
served a bodyless 304 on revalidation of the conventional URL. Its
content-addressed URL needed no request on the second visit. We observed
both results in Chrome and Firefox and in a persistent WebKit profile.
Playwright’s ephemeral WebKit context fetched a full body on each visit.
Actual encodings vary too. GitHub Pages served our engine as 316,345 gzip
bytes on December 29. A Brotli estimate is specific to a server that offers
that representation.

## Reproduce the counts

At the repository root, use the pinned Bun toolchain. The default inspection
uses local files and the archived competitors. It writes no recordings.

```sh
bun --filter './packages/ghostty-vt-js' build
bun scripts/browser-downloads.mjs
bun run check:benchmarks
```

Pass an unpacked package directory to measure its public exports. Add
`--wterm-ghostty` to download the three pinned wterm archives and verify their
integrity and the built-in engine before inspecting the optional backend.
`--json` prints machine-readable results. Use `--check` with the measured build to verify
its digests and byte counts against the archive. The stored [report](browser-downloads.json)
identifies the measured JavaScript distribution by digest. Bun’s split-chunk
identifiers can depend on the build directory. The report uses raw lengths
for those chunks because a changed identifier also changes the compressed bytes.

`bun scripts/check-scrollback.mjs` checks streaming and HTTP reuse with a real
Chromium connection. [The split consumer test](../../packages/ghostty-vt-js/test/browser-init.test.ts)
checks the initial import graph, failed validation, retries, shared readiness
and independent memory and callback tables. Neither runs a timing suite.
