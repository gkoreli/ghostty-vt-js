# browser-terminal rules

These add to the [package rules](../../AGENTS.md). Breaking them causes hangs, WASM traps or corrupted parses rather than ordinary errors.

Data moves around one loop, which is safe because it never closes synchronously:
`PTY → write() → WriteBuffer → HeadlessTerminalCore.write → its events and replies → onPtyData / onData → PTY`.

## Geometry has one owner

- Only `TerminalGeometry` (`geometry.ts`) measures the font, divides the host box by a cell size or computes the canvas box. The renderer reads its metrics and `Terminal` applies its decisions. A second copy of any of these lets the canvas, the grid and the PTY disagree.
- A client proposes (`Terminal.onProposal`) and the session host decides (`Terminal.applyGeometry`). `decided` is `null` until a decision arrives; never invent a default. A standalone terminal adopts its own proposal: `term.onProposal(p => term.applyGeometry(p))`.
- The canvas stays outside the measured host's layout flow.

## Input, output and rendering

- All inbound data goes through `WriteBuffer` (`write-buffer.ts`), so a `write()` from an event handler is queued instead of re-entering the parser. Never call `core.write()` outside `Terminal.writeInternal`.
- The engine terminal, its options and its callbacks belong to the core, a `HeadlessTerminalCore`. `wasmTerm` is for reading and drawing it. `reset` and `restore` replace it, so never keep a reference.
- `onPtyData` reports each write's source and `onData` only its data. Set the source where the write is produced, never from its bytes. `src/engine/encoding.ts` turns the bytes into the string.
- Everything a renderer reads for a frame comes from one `beginFrame()`/`endFrame()` snapshot.

## xterm.js

xterm.js is a useful reference for browser behavior, not a compatibility target. Translations that only compatibility needs, `FitAddon` included, belong in `src/xterm/`.

## Tests

`test/browser-terminal-effects.test.mts` covers the loop without a browser: replies, bell, title, disposal and the write queue. A parser, effect or write-path change that needs a browser to test is a smell. Rendering, frame scheduling and DOM wiring do need one: run the [Chromium check](../../../../AGENTS.md#commands).
