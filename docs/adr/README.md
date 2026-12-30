# Architecture decision records

| ADR | Status | Decision |
|---|---|---|
| [0001](0001-bun-monorepo.md) | Accepted | Use a Bun monorepo with independently publishable VT and MCP packages |
| [0002](0002-version-driven-releases.md) | Accepted | Bind immutable tags to versioned source and publish in VT-before-MCP order |
| [025](025-ghostty-mcp.md) | Accepted | Expose Ghostty's AppleScript API through a CLI and MCP server |
| [025.1](025.1-ghostty-mcp-north-star.md) | Accepted | Treat the terminal as an observable and controllable agent surface |
| [026](026-browser-terminal-architecture.md) | Accepted | Map canonical libghostty-vt effects, render state, memory, and modules directly |
| [027](027-terminal-geometry-session-authority.md) | Accepted | Make the session host authoritative for geometry and state replay |
| [027.1](027.1-terminal-layout-feedback-isolation.md) | Accepted | Isolate terminal painting from measured browser layout |
| [028](028-gpu-renderer-seam.md) | Accepted | Add an accelerated renderer behind an engine-independent interface |
| [028.1](028.1-hand-roll-with-references-engine-blind-core.md) | Accepted | Keep the GPU core engine-blind and feed it typed frame data |
| [029](029-track-libghostty-vt-stable-releases.md) | Accepted | Run libghostty-vt's signed stable release, with the ABI layer generated from it |
| [030](030-typescript-7-bun-check-bun-test.md) | Accepted | TypeScript 7, with `bun check`, `bun test` and sources that run as written |
| [031](031-selection-search-paste-from-the-engine.md) | Accepted | Selection, search and paste from the engine |
| [031.1](031.1-incremental-search.md) | Accepted | Search incrementally, highlight every visible match and return ranges without a browser |
| [031.2](031.2-mouse-gestures.md) | Accepted | Keep each mouse button with the terminal or selection that received its press |
| [028.2](028.2-synchronized-output-frame-hold.md) | Accepted | Honor synchronized-output mode in the frame scheduler |
| [032](032-input-widths-reattach-by-ghosttys-rules.md) | Accepted | Keyboard, wheel, IME, widths, reattach and many terminals by Ghostty's rules |
| [033](033-headless-terminal-primitives.md) | Accepted in part | Headless terminals as primitives, with a domain model, for agents, servers and the browser |
| [033.1](033.1-terminal-as-a-value-north-star.md) | Proposed | North star: the terminal session as a value that lives anywhere |
| [033.2](033.2-scrollback-byte-budget.md) | Accepted | Use native page budgets alongside scrollback row targets |
| [034](034-touch-by-the-platforms-gestures.md) | Accepted | Touch by the platforms' gestures, on the terminal's rules |
| [035](035-shell-integration-from-the-engines-prompt-marks.md) | Accepted | Shell integration from the engine's prompt marks |
| [036](036-ligatures-by-joined-runs.md) | Accepted | Ligatures by joined runs, shaped by the browser |
| [037](037-terminal-documents-and-xterm-migration.md) | Proposed | Give commands stable identities, expose explicit history and test a narrow xterm.js migration path |
| [038](038-from-a-fast-engine-to-a-terminal-in-use.md) | Proposed | No decision yet: who uses the package, what they had to build around it, whole-path latency, viewers that fall behind and a first complete application |
| [038.1](038.1-what-people-build-around-it.md) | Partially implemented | Downstream use cases and agent waits. ADR-043 and ADR-044 cover command output and waits. Remaining proposals are tracked in [NEXT](../../packages/ghostty-vt-js/NEXT.md). |
| [039](039-nothing-goes-missing-unnoticed.md) | Accepted | Typing survives a reconnect whole or not at all, and a viewer notices lost output |
| [040](040-pay-for-what-changed.md) | Accepted | Measure the path a person sees, and draw, read and send what changed |
| [041](041-a-session-keeps-its-viewers-pace-and-size.md) | Accepted | A slow viewer skips to the current screen, the viewer in use has the size, and `/client` attaches a terminal without React |
| [042](042-appearance-is-a-value.md) | Accepted | Theme, transparency and late web fonts change while a terminal runs |
| [043](043-observing-programs-and-commands.md) | Implemented | Program reports, bounded command output at OSC boundaries and waits shared by headless terminals and session hosts |
| [044](044-observation-independence.md) | Implemented | Observation independence, command evidence, ordered process exit and native search results |
| [045](045-terminal-working-memory.md) | Implemented | Bound temporary work at the terminal boundary and measure public imports |
| [046](046-bun-toolchain.md) | Accepted | Pin Bun for development, formatting, lint and the Node CLI build |
| [047](047-queued-output-and-canvas.md) | Implemented | Keep queued output owned, reconcile program-initiated column changes and measure Canvas rendering separately |
| [048](048-input-views-and-reply-delivery.md) | Implemented | Fix the extent of each write, reuse live WebAssembly views and isolate mutable replies |
| [049](049-end-to-end-terminal-comparisons.md) | Accepted | Compare current terminals through program replies, captured output and agent reads |
| [050](050-webgl2-streaming-panes.md) | Implemented | Reconcile pane geometry once, preserve cursor-only changes and allocate WebGL2 glyph storage on demand |
| [051](051-offscreen-webgl2.md) | Implemented | Let a host opt into OffscreenCanvas for WebGL2 while preserving the output queue, frame holds and recovery |
| [052](052-browser-engine-delivery.md) | Implemented | Load the signed browser engine separately, reuse compiled modules and count the full download |
| [053](053-terminal-replay-and-line-text.md) | Implemented | Keep replay complete within history budgets and map text matches to whole terminal cells |
| [054](054-link-activation.md) | Implemented | Keep directory reports in the terminal core and resolve clicks against the displayed row |
| [055](055-terminal-revisions-and-guarded-input.md) | Implemented | Bind delayed input to the observed terminal and its writer, and read recent command statuses by identity |
| [056](056-publishing-executable-terminal-experiences.md) | Proposed | Publish executable terminal experiences with independent reader copies and explicit limits on external effects |

The records retain historical alternatives and measurements. Current package behavior and commands are documented in the root README, package READMEs, and `docs/architecture.md`.
