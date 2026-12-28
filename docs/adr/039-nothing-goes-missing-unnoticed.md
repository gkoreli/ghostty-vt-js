# ADR-039: Nothing goes missing between a viewer and a session unnoticed

**Status:** Accepted, 2026-12-22. Shipped in 1.12.1. `SessionViewer` is public since 1.13.0 ([amendment](#amendment-2026-12-22-the-viewer-is-public)).

## The problem

`<GhosttyTerminal>` sent a frame only when its socket's `readyState` was open, and otherwise dropped it without a word. Four
failures followed. Each was reproduced in Chrome with 1.12.0 and the real session host (`scripts/check-sessions.mjs`):

| What happened | What the program or the person got |
|---|---|
| `echo one && rm draft-old.txt`, with the connection down during `&& rm draft-` | `echo one old.txt` |
| The same, with a connection that was dead but still looked open | `echo one old.txt` |
| The server dropped one output frame of three | A screen without it, and no sign of that |
| A reconnect before the server noticed the lost connection | Two viewers, and the smaller of their sizes |

The first is the worst. Keys that vanish are annoying. Keys that vanish from the middle are another command.

They have one cause: **the rules of the session lived in the socket.** A socket drops what it is given before it opens and
after it dies, can look open long after the network is gone, and is a new object after every reconnect. The size had this
bug first, which is why it rides the attach frame (ADR-027). That fixed one frame, not the class.

## Decision

The viewer is the thing that lasts. It has a name that stays the same across its connections, and it knows what it sent, what
arrived and what is missing. `SessionViewer` (`src/protocol/viewer.ts`) is that model, with no socket, DOM or React in it. The
React component gives it sockets.

1. **Typing is one ordered stream, whole or not at all.** Keys and pastes are numbered and kept until the host confirms them.
   The host writes each number once and in order. A reconnecting viewer learns how far the host got and sends the rest.
2. **When it can't be whole, none of it goes, and the application is told.** That is when it waited more than 30 seconds, when
   more than 1 Mi characters are waiting, or when the session is not the one it was typed for. Keys that follow within a
   second belong to the same run and go with it, or the end of a command would arrive alone.
3. **The mouse, focus and answers to the program belong to the moment.** They are dropped without a session to receive them. A
   click sent late would land on another screen.
4. **The session's frames are numbered.** A viewer that finds a number missing gives the connection up and attaches again.
   There is one way to recover, the one a lost connection already uses.
5. **A viewer's new connection replaces its old one** in the host, for the size, the output and the input.

The fields are optional (`viewer`, `seq`, `position`, `inputApplied`), and a client that sends no `viewer` gets the frames it
always got. With an older host, a viewer can't learn what arrived. It then treats what it sent as arrived and gives up what it
typed since.

## Why this way

- **Sending late, rather than refusing input while disconnected.** Most drops last a moment, and people type through them. VS
  Code's [`PersistentProtocol`](https://github.com/microsoft/vscode/blob/90db24b194c1/src/vs/base/parts/ipc/common/ipc.net.ts)
  and Eternal Terminal's [`BackedWriter`](https://github.com/MisterTea/EternalTerminal/blob/7e61e2883bfc/src/base/BackedWriter.cpp)
  number what they send, keep it and send it again. ttyd [drops it](https://github.com/tsl0922/ttyd/blob/9c87671ccae9/html/src/components/terminal/xterm/index.ts),
  as we did.
- **30 seconds, where those two wait for hours or have no limit.** A session here can have other people and agents in it. A `y`
  from an old screen may answer another question. This is a judgment, not a measurement.
- **A new connection on a gap, rather than a second attach on the same one.** Everything still queued on it is older than the
  screen the new one gets.

## How it is checked

- `test/session-delivery.test.ts` has a case for each rule, and 300 random networks that delay, cut, go dead and drop output
  between a viewer and the real host. After each: no hole inside a run, no repeat, a report for each loss and equal screens. A
  run of 12,000 passed. Each rule was removed once to see a test fail.
- `scripts/check-sessions.mjs` runs the four cases above in Chromium, in CI.

## What it does not do

- **It doesn't slow a program for a slow viewer, or skip ahead.** That is ADR-038's second gap, and still open.
- **It can't see that the last frame before a pause was lost** until another one comes.
- **It doesn't notice a dead connection sooner.** The browser and the server's own pings decide when it closes.

## Amendment, 2026-12-22: the viewer is public

1.12.1 kept `SessionViewer` internal. A client without React then had to write the numbering, the resending and the gap check
itself, and those are the parts that go wrong. `/protocol` now exports it. Its first shape had traps that the React component
stepped around, so three things changed before others could fall into them:

- **Each socket gets its own `ViewerConnection`.** Before, `attach` and `disconnected` were the viewer's. When a browser
  reported an old socket's close after the new one had attached, the viewer took itself for disconnected and stopped sending
  keys. A connection that has ended or was replaced now does nothing.
- **A connection that misses a frame has ended.** `receive` returns false and the viewer already waits for the next connection.
  Before, the caller had to say so as well.
- **The session and `watch` belong to the viewer, not to an attach.** Typing is meant for one session, so it can't be sent to
  another. A watcher sends nothing, even if the application passes its input on.

Showing a frame stays with the client. It is a short switch over public methods, and a client may show frames on something
other than our terminal. Reconnecting stays there too, since when to try again is the application's decision. The guide's
[client without React](../getting-started.md#without-react) has both, and `scripts/check-sessions.mjs` runs that very code.

## When the host can acknowledge typing

A key can make a smaller pane take over the grid. Resizing can send a geometry frame or even trigger
process exit before the host writes that key. Advancing `inputApplied` when the key first arrived let
the host confirm a key that never reached the PTY. Moving the counter alone would let a synchronous
echo reenter delivery and run the same key twice.

The host serializes numbered typing per viewer, including across a replacement connection.
Only a normal return from the PTY writer advances the contiguous prefix. Frames sent by a
synchronous callback still report the previous prefix. The next frame or attach can confirm the
write. The adapter accepts the bytes synchronously and owns any subsequent buffering. Acknowledgement
cannot establish that a program read the bytes or completed a command.

If the write throws, it may already have had an effect. Retrying could repeat it and forwarding
the rest could change the command. The host reports an error, stops this viewer's numbered typing
and propagates the exception. The application closes the connection. On reconnect the host uses
the existing `inputApplied: null` signal to discard pending typing. It repeats the reset if the
screen was lost before the viewer confirmed it or began a fresh run. Other viewers keep their own
sequences. An interruption before the write leaves the previous position valid.

The [input tests](../../packages/ghostty-vt-js/test/session-input.test.ts) cover both sides of a
throw, nested typing, reattachment, synchronous echo, resize and exit. The [client tests](../../packages/ghostty-vt-js/test/client-attach.test.ts)
also drop the error frame and check that the caller still learns about uncertain typing.

## Input at the PTY boundary

Two identical screens can accept different encodings of the same arrow key. An owner driving
a detached session needs the live terminal's modes. `TerminalSessionHost.sendInput` uses the
mirror's encoder or paste protection at the time of the call. It leaves viewer sequencing and
geometry alone. The caller owns logical focus, a single pointer and permission to retry a refused
paste. A call inside a synchronous delivery callback returns `busy`. An adapter throw yields
`uncertain` and the caller must stop the sequence. The host keeps no local replay queue.

The terminal and viewer can produce fixed-width mouse reports. A pair of coordinates may happen
to spell one Unicode character. The browser preserves the byte boundary even when switching away
from SGR leaves the UTF-8 mouse flag set. A wheel batch carries one report per step, at the same
coordinates. Each non-ASCII coordinate in UTF-8 mode expands that report beyond six bytes.

At the last step, the adapter's contract determines which representation is safe. A single
`writeBytes` receives the exact bytes of every action and reply. Existing adapters that also
supply `write` retain their separate text path. For a UTF-8-only adapter, strict decoding of the
whole packet, preserving any leading byte order mark, gives a string that encodes back to the
original bytes or fails before delivery. Never substitute a replacement character, send a prefix
or try a second writer after the first throws.

The [host tests](../../packages/ghostty-vt-js/test/hosted-input.test.ts) compare the bytes,
including an isolated high coordinate and a pair that forms valid UTF-8. The [session check](../../scripts/check-sessions.mjs)
reads them back from a raw PTY before and after a browser attaches.

## Control handoff

A viewer can lose its connection while answering one prompt and come back to a different one.
If someone else took control in between, retrying the answer may change what runs. A read-only
interval alone cannot solve this. The viewer may have missed the entire interval. Discarding the
queue on every disconnect would also throw away valid typing during ordinary network failures.

Separate the three lifetimes. A `TerminalClient` belongs to one connection. A `SessionViewer`
can outlive many connections. A `SessionControl` covers one uninterrupted grant on one host.
Only the application issues and revokes grants. It owns identity, access to output, exclusivity,
timeouts and the choice of the next writer. The host accepts its own grant objects by identity
and binds each connection once. Neither the viewer name nor a frame can confer control.

1. `SessionViewer` sends `canScopeInput: true` with `attach`. The host returns `inputScope` in each
   `attached` screen. `watch` stops input and proposals. `shared` preserves the original behavior
   for typing before the first connection. `granted` accepts typing only after the viewer learns
   of the grant. A client without this support can share or watch. A grant requires support.
2. Each writable scope has an `id` for one remembered sequence. Resume only if the scope matches
   and `inputApplied` is a number. A new grant, a forgotten viewer or an uncertain write starts
   a new sequence. Losing the first screen that announced a reset cannot turn a later zero into
   permission to repeat an accepted key. The host keeps each new sequence separate from writes
   still returning on the old one.
3. `revoke()` disables all connections and local `sendInput` calls for that grant before callbacks
   run. The host recomputes geometry and query ownership. A targeted `control-revoked` frame
   carries the accepted prefix of the old sequence. The viewer retires the rest, reports any
   loss once and keeps receiving output without a replay. Reading the next screen also detects
   revocation if this frame was lost.
4. A late action from a local task returns `revoked`. The host checks authority again after
   synchronous resize callbacks and writer lookup. A write that already entered the PTY adapter
   may have taken effect. Ending control neither undoes it nor terminates the process.

See [the host example](../getting-started.md#hand-off-control), [handoff regressions](../../packages/ghostty-vt-js/test/session-control.test.ts)
and [the Chrome checks](../../scripts/check-sessions.mjs) for both the React and plain clients.
