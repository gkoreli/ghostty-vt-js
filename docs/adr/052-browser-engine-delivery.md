# ADR-052 · Load the browser engine independently of the renderer

**Implemented in 1.20.0 · 2026-12-29**

Extends [the signed engine decision](029-track-libghostty-vt-stable-releases.md),
[terminal working memory](045-terminal-working-memory.md) and
[the measurement protocol](049-end-to-end-terminal-comparisons.md).

## What prompted this change

The [browser download study](../benchmarks/browser-downloads.md) found that the signed
engine alone exceeded the complete downloads of xterm.js WebGL2 and wterm WebGL2.
The JavaScript was already smaller than either package’s bundled script. We also found
two costs that a single bundle size hides.

- In a split Bun application, importing `init` from the root and loading the terminal
  later still brought the renderer into a shared startup chunk.
- A page hosting both a session and its viewer issued separate engine loads. Restarting
  the session loaded the engine again. An HTTP cache hit could hide repeated calls to
  `WebAssembly.compileStreaming`.

## Decision

### Preserve the engine and separate its delivery

Serve Ghostty’s signed ReleaseSmall file separately. Give immutable caching only to a
URL that identifies the bytes. The conventional URL can change on upgrade, so the
[Bun example](../../packages/ghostty-vt-js/demo/wasm-response.ts) revalidates it.
It uses [different strong ETags for different content codings](https://www.rfc-editor.org/rfc/rfc9110#section-8.8.3.3),
varies on `Accept-Encoding` and [compares validators weakly](https://www.rfc-editor.org/rfc/rfc9110#section-13.1.2)
for GET and HEAD. The browser decodes HTTP compression and passes an
[`application/wasm` response to streaming compilation](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/compileStreaming_static).

[Ghostty’s packaging guide](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/PACKAGING-LIBGHOSTTY.md#webassembly)
describes build-time feature selection and post-link optimization. Both change the
binary covered by the upstream signature. Even builds that export every function can
return [unsupported for disabled features](https://github.com/ghostty-org/ghostty/blob/vt-1.1.0/dist/doxygen/pages/features.md).
Reconsider the cold download if Ghostty publishes a smaller signed artifact. Verify the
actual capabilities used by input, rendering, selection, search, formatting, sessions,
snapshots and headless reads against the existing behavior tests before adopting it.

### Give an application one loader

Keep `init()` at the package root. Expose the same function and URL setter at `/init`
for applications that [split their renderer](../getting-started.md#load-a-terminal-on-demand).
Initialization creates and validates a WebAssembly instance. The first browser consumer
creates the JavaScript wrapper for drawing. A page that never needs a terminal can
defer both stages.

A host that already has a [compiled module](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Module)
can pass it to `init(engine.module)`. Browser panes in the same package instance
share their browser engine as before. The session host and viewer use independent
instances with their own memory and callback tables. The module carries compiled code.
Each terminal still owns its native handle, effects and write queue.

The first call chooses the source. Calls without an argument or with that same module
join the original promise. Reject a conflicting explicit module so that an application
cannot accidentally attach to the wrong engine. A failed fetch, compilation or ABI
check permits a fresh attempt. The URL setter cannot replace a live engine.

### Let a pane check readiness synchronously

A host may preload the engine while it fetches a renderer and fonts. When the
last dependency arrives, the host needs to know whether it can open a pane in
that call. Maintaining a second promise and a cached engine in the host makes
a failed load or a second entry point hard to handle consistently.

`isInitialized()` reads the shared loader's validated instance. It cannot
trigger a fetch or allocate a renderer. It stays false for a pending or failed
load. After success it stays true even if a different explicit module is
rejected or the last pane is disposed. A headless terminal has its own instance
and cannot make a browser pane ready.

### Keep generated bindings useful in small imports

Generate the loader’s function names grouped by parameter count. Validate every
instance against all groups, including functions the selected renderer never calls.
The loader no longer needs an object and a second set of 216 name and arity pairs.
Keep cell layouts and selector tables out of the initial loader graph.

For the five large selector enums, generate individual ES module constants from
the signed manifest. Import their namespaces directly at the call sites.
A re-exported namespace kept every getter in our esbuild test. Keep tables used
through reflection, including the physical key enumeration, in declaration order.
Build the physical key lookup on first use and the reverse indexes only when
interpreting a named key or character.

## How to check

- Regenerate with `bun scripts/generate-abi.ts` inside the VT package. Commit
  `src/wasm/abi.ts` and `src/wasm/abi/` together. The release test compares every
  selector, layout and function arity with the native module and checks the generator.
- Test both a static consumer and a real split import graph. Follow static chunk
  references and count all the files needed to open a terminal. Count the engine
  once, whether embedded or separate. A smaller first script can increase total JS.
- Test cache reuse on a real connection. Count requests, response bodies and
  compilation calls separately. A warm cache can avoid transferring bytes while
  each fresh document still asks the browser to compile a module.
- Keep timed studies tied to their measured artifacts. The
  [static report](../benchmarks/browser-downloads.md#reproduce-the-counts) can
  inspect a new package without replaying session or throughput benchmarks.
