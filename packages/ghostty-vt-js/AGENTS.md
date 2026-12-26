# @gkoreli/ghostty-vt-js maintainer guidance

[Architecture](../../docs/architecture.md) explains the design. These are the rules that break something when ignored. The browser terminal has [more of its own](src/browser-terminal/AGENTS.md).

## Where behavior is defined

Ghostty defines it, at the release `wasm/release.json` names. Look in this order: its documentation (`vendor/ghostty/dist/doxygen/pages/`), the C header (`vendor/ghostty/include/ghostty/vt/`), the official example (`vendor/ghostty/example/`), then the protocol specification.

The [capability map](../../docs/capabilities.md) gives each capability's header, example, specification and status. Read its row before wiring or changing a capability, and update the row in the same change.

## Layers

`domain` ← `wasm` ← `engine` ← `headless` ← everything else. A module imports only from its own layer and those before it, and `test/headless-bundle.test.ts` fails otherwise.

- Keep one owner of the engine terminal. `HeadlessTerminalCore` owns lifecycle, writes and effects for every surface. `HeadlessTerminal` extends it with programmatic reads and encoders for the session host and emulator. The browser draws the same core directly so it can omit those readers ([ADR-045](../../docs/adr/045-terminal-working-memory.md)). Shared terminal behavior belongs in the core.
- What leaves `./headless` is plain data. Handles, pointers and engine classes stay inside.

## Observation independence

A reader must leave later writes, reflow, modes and replies unchanged. Keep reader lifetimes in
the core. Release tracked references before a mutation that would make their location ambiguous.
Test the next operation against an unobserved control in `test/observation-contract.test.ts`.
Include failure, disposal, height-only resize and a write after reflow.
If reliable text is lost, return partial or unavailable evidence. See [ADR-044](../../docs/adr/044-observation-independence.md).

## Engine callbacks and WASM memory

The full contracts are in the headers of `src/engine/vt/effects.ts` and `src/wasm/fn-table.ts`.

- Effects such as replies, the bell and title changes arrive through callbacks. Do not poll for state that has a callback, and do not scan the input bytes for it: a BEL also ends an OSC sequence. Mouse tracking mode has no callback, so read it through its getter.
- Callbacks run inside `ghostty_terminal_vt_write`. Keep them cheap and never use the same terminal from one. `HeadlessTerminalCore` puts what they report in its outbox and calls listeners after the engine returns: a new event goes there too.
- Callback arguments are borrowed: copy them before dispatching. Build memory views again after any call that can grow WASM memory, since growth detaches the buffer.
- A callback's WASM signature must match the C typedef exactly. A mismatch traps during a later write, not at install.
- Dispose a terminal's effects before freeing it, and install them again on its replacement. Releasing a table slot that a live terminal still uses traps on the next matching sequence.
- Install callbacks through `fn-table.ts`. It does not need `WebAssembly.Function`, which engines do not all ship.

## Sessions

- The session host is the only writer of PTY size. Clients propose geometry.
- What a viewer may send, keep or drop is decided in `src/protocol/viewer.ts`, never by a socket's `readyState`. Typing is all or nothing: never send the end of something whose beginning was lost.
- How far behind a viewer may be is decided in `src/server/delivery.ts`, and whose size counts in `src/server/size.ts` and `viewers.ts`. None of them has a socket, a timer or a terminal in it. Keep it so.
- `src/client` works for any page and any framework. The React component only adds an element and props.
- Query replies go out to the PTY, never back into the parser. SessionLifecycle decides whether
  the process can receive anything. Test the same stream with a throwing viewer and a healthy peer,
  including an exit inside delivery. A replay already includes frames through its position.
- Replay is a self-contained reconstruction of the screen, never an arbitrary suffix of past bytes.
