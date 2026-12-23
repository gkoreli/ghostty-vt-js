# ADR-040: Measure the path, and pay for what changed

**Status:** Accepted, 2026-12-23. Shipped in 1.14.0.

## The problem

We published how fast the engine parses. Nobody waits for that. [ADR-038](038-from-a-fast-engine-to-a-terminal-in-use.md)
names the people this package serves best today, those who build a workspace around long-lived terminals, often for coding
agents, and says that we measured the parts and not the path. So we started from what such a person does and measured each
in Chrome with a real session host ([`scripts/bench-path.mjs`](../../scripts/bench-path.mjs)):

| What they do | What we found in 1.13.0 | |
|---|---|---|
| Watch several agents stream | Six panes keep the page's thread busy 40% of the time, nearly all of it rebuilding cells that did not change | Decision 1 |
| Leave a session in a background tab | The tab parses about 1 MiB a second and falls further behind | Decision 2 |
| Let a program watch a screen | Every `screen()` decodes every row, changed or not | Decision 3 |
| Come back to a session from another network | 2.3 MB for a session with 10,000 rows of history: 1.9 seconds at 10 Mbit/s | Decision 4 |
| Press Ctrl+C while output floods in | A viewer that is behind shows the old output first, for seconds | [Gap 2 of ADR-038](038-from-a-fast-engine-to-a-terminal-in-use.md#candidate-gap-2-nothing-slows-a-producer-when-a-viewer-falls-behind). It needs the protocol, so it has its own record, [ADR-041](041-a-session-keeps-its-viewers-pace-and-size.md) |

A key press alone was not among them: it was back on the screen within one or two frames, before and after.

## Decision

1. **The WebGL2 renderer keeps each row's quads and rebuilds the rows that changed.** A row changes when the engine says so,
   or when the cursor or the selection moves onto it, off it or along it. Scrolling, a hovered link and new colors still
   rebuild every row. Rows that stay pin their pages of the glyph atlas, so a page is never reset under a quad that points
   at it. When the atlas has no room left, the whole view is built again, as before.
2. **In a hidden page the write queue goes on by messages, not timers.** Browsers run a hidden page's timers once a second,
   and a chain of them once a minute after five minutes. Messages are not held back. The slices stay 12 ms, so other work
   gets its turn. In front nothing changed.
3. **`screen()` reads the rows that changed, and a line that says the same is the same object.** The engine's damage says
   which rows to read. It counts a row as changed when only the cursor left it, so the new line is compared with the last
   one before it replaces it. `line === before.lines[y]` is then exact, and a program that watches a screen needs no
   comparison of its own. Cells that differ in their character alone are read as one run, which makes full reads faster too.
4. **Compression belongs to the transport.** The WebSocket already has it, browsers agree to it on their own, and it needs
   one option on the server. The demo server turns it on for frames over 1,024 characters, and
   [the guide](../getting-started.md#react-and-pty-sessions) shows it for Bun and Node.js.

## What it gave

Apple M5, 160×48. [Method and raw results](../performance.md#the-path-a-person-sees).

| | 1.13.0 | Now |
|---|---:|---:|
| Page thread busy, six streaming panes | 40.4% | 5.0% |
| Drawing one frame of a streaming pane, CPU | 1.2 ms | 0.1 ms |
| A hidden tab given 44.7 MiB | 6 to 12 MiB after 10 seconds | All of it in 0.9 to 4 seconds, in six of seven runs |
| `screen()` after one character changed | 0.72 ms | 0.015 ms |
| `screen()` after a scroll | 0.73 ms | 0.24 ms |
| Joining with 10,000 rows of history | 2.33 MB | 0.35 MB |

A hidden tab gets what the system gives it. On an overloaded machine the seventh got through 16.5 MiB in 10 seconds,
because each slice took longer. The queue itself never waited more than 55 ms where we looked.

## Rejected

- **Compare cells to find changed rows.** A style's number can be given to another style, so equal cells can look different.
  The engine's damage is right by definition.
- **Keep the last screen's history too.** History is read less often, and every scroll moves it. The faster reader
  made it 2.8 times cheaper without a second cache.
- **Compress inside the protocol.** It would need a version and an implementation in every client, for what a socket
  does by itself. A transport without compression can still add its own.
- **Longer slices in a hidden page.** They would delay everything else the page does, and the wait between slices was the
  problem.

## How it is checked

- `test/webgl2-rows.test.mts` draws random frames with kept rows and from nothing, and compares what each quad shows,
  also with an atlas that keeps running out.
- `test/screen-changes.test.ts` compares a terminal read after every write with one nobody has read, on random output.
- `test/write-path.test.ts` drains a queue in a page that calls itself hidden, with timers that never fire.
- `scripts/check-scrollback.mjs` still requires that an idle pane asks for no frame.
