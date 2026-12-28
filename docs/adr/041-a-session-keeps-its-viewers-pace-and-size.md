# ADR-041: A session fits the pace and the screen of whoever uses it

**Status:** Accepted, 2026-12-23. Shipped in 1.14.0. Closes gap 2 and the size gap of
[ADR-038](038-from-a-fast-engine-to-a-terminal-in-use.md).

## The problem

Applications that put a session on a page had to build three things around the package
([ADR-038](038-from-a-fast-engine-to-a-terminal-in-use.md#candidate-gap-2-nothing-slows-a-producer-when-a-viewer-falls-behind)):

- **What to do with a slow viewer.** Output waited in the server's memory without a limit, or a socket dropped it past one.
  Ctrl+C at a flood seemed to do nothing until the page had drawn everything before it.
- **Whose size counts.** Two people on one session got the smaller of their screens, and stayed there.
- **The client around the terminal**, if it was not React: about 50 lines of sockets, reconnects and frames.

Each is an old problem with known answers. This record takes the answers and says where ours differ.

## What others do

| | A viewer that is too slow | Two sizes |
|---|---|---|
| tmux | Drops output for that terminal once more than about 8 bytes per cell wait, tries again every 100 ms and then redraws it ([`tty_block_maybe`](https://github.com/tmux/tmux/blob/b4bdc782cac48136e3357fe73054af47bc5ed00f/tty.c#L247)). A program waits only when every control client is stuck | The client used last, by default ([`window-size latest`](https://github.com/tmux/tmux/blob/b4bdc782cac48136e3357fe73054af47bc5ed00f/options-table.c)). A smaller one sees the part around the cursor ([`tty_window_offset1`](https://github.com/tmux/tmux/blob/b4bdc782cac48136e3357fe73054af47bc5ed00f/tty.c#L1107)) |
| tmux control mode | Judges by age: `pause-after` seconds | The same |
| Mosh | Always sends the latest screen, never the bytes in between ([paper](https://mosh.org/mosh-paper.pdf)) | One viewer |
| Zellij | Disconnects it after 5,000 waiting messages. A comment calls a redraw the better answer ([`os_input_output.rs`](https://github.com/zellij-org/zellij/blob/53cc56c6cc3e594be5f97d78c68d6dc609c5fcd8/zellij-server/src/os_input_output.rs#L296)) | Not checked |
| VS Code | Pauses the program above 100,000 characters that the page has not confirmed ([`terminalProcess.ts`](https://github.com/microsoft/vscode/blob/374cee6a2d7870b495e6aec338dbd8bbe7f7e85b/src/vs/platform/terminal/node/terminalProcess.ts#L336)) | One viewer |
| xterm.js's guide | The same, and [at most 500K](https://xtermjs.org/docs/guides/flowcontrol/) on the way so that keys stay quick | Not covered |

Two families: **make the program wait**, which loses nothing and lets the slowest viewer rule, and **skip to the current
screen**, which holds up nobody and loses history. The first fits one viewer, the second many. A session here can have both.

## Decision

The session knows how far each viewer is and what size it asks for. It decides both by itself. Each has one option.

### Pace

1. **The viewer says what its terminal has applied**, once for its first screen and once per 64 Ki units of output
   (`applied`). A socket can't tell: `bufferedAmount` knows neither the network nor the page's queue. This is a count both
   sides keep, so it costs one small frame per 64 Ki.
2. **A viewer that is too far behind gets no more output.** When no more than one confirmation is owed, it gets the screen
   as it is then, on the same connection, as another `attached` frame. Nothing it typed is lost or sent twice.
3. **Too far is a time: 2 seconds (`maxLagMs`).** What a fast link carries at any moment would keep a slow one busy for a
   minute, so an amount alone is wrong for one of them. A ceiling of 1 Mi units applies as well. It bounds the memory, and
   the wait after Ctrl+C where only the page is slow.
4. **If the pty can pause, the program waits first**, at 512 Ki units, and goes on at half. It waits only while *every*
   viewer has enough to do, as tmux's control mode does, and for no more than `maxLagMs`. So a single viewer that responds
   misses nothing, and a sleeping laptop doesn't stop a build.
5. **An older client gets everything**, as before. It never confirms, so its pace is unknown.

### Size

1. **The size is that of the viewer in use**: the one that typed, attached or changed its size last. Mouse, focus and
   answers to the program don't count, since moving the mouse over a window is not using it. A reconnect is no use either,
   or a phone that wakes up would take the size from the desk.
2. **It is decided before the key reaches the program**, so the program draws its answer for the right screen.
3. **A viewer whose box is smaller follows the cursor**, by tmux's rule. A click in it takes the size.
4. **`policy` can be a function** of the proposals in order of use. The four names are four such functions.
   `setSizePolicy` changes it while the session runs.

### The client

`/client` has `attachTerminal(terminal, { sessionId, url })`: what the React component did, without React. The component is
now an element, a terminal and this. The parts can be used alone: a `SessionTransport` carries the frames, `SessionViewer`
keeps the rules, and any terminal with [a few members](../../packages/ghostty-vt-js/src/client/index.ts) will do.

## The model

| Name | What it knows | Where |
|---|---|---|
| `Delivery` | What one connection was sent and has not confirmed, and whether that is too much | `src/server/delivery.ts` |
| `Viewers` | Who a viewer is across connections, what it typed, and the order they were used in | `src/server/viewers.ts` |
| `decideSize` | A size from proposals and a policy | `src/server/size.ts` |
| `TerminalSessionHost` | The mirror, the pty and the attachments. It asks the three above | `src/server/index.ts` |
| `SessionViewer` | One viewer's typing, its last frame and what it owes | `src/protocol/viewer.ts` |
| `attachTerminal` | Connections, one after the other, and a terminal | `src/client/index.ts` |

None of the first three has a socket, a timer or a terminal in it.

## What changes for applications

- `latest` follows the viewer in use. Until now it was the smaller of two sizes. `policy: "smallest"` brings that back.
- `mirrorScrollback` is 1,000 rows by default. It was 0, so a viewer that joined, or now skips, would have had no history.
- A viewer more than 2 seconds or 1 Mi units behind skips output. `maxLagMs: Infinity` turns that off.

## What it gave

Ctrl+C at a program that prints faster than the page can parse showed its effect after 1,172 ms before, and after 45 ms now.
Both are medians of five runs in turns, in Chrome on an Apple M5
([method](../performance.md#the-path-a-person-sees), [raw results](../benchmarks/flood.json)). A ceiling of 8 Mi units in place
of 1 Mi gave about 160 ms, in one run.

## What building it found

- **The answer to an attach could get lost.** The viewer then took the next output as its first and showed it on an empty
  screen for good. A numbered frame before any `attached` is now a gap, like any other. The random network test found it once
  it could drop that frame.
- **A replay lost the start of a sequence.** A viewer that joined in the middle of one saw its end as text: `196mred` in
  place of a red word. Skips would have made this common, since a flood is cut anywhere. `HeadlessTerminal.replay()` now ends
  with the unfinished start, which the engine keeps (`ghostty_terminal_continuation_buf`). For a string longer than it
  keeps, such as an image's data, it opens a string that means nothing, which takes in the rest.
- **A host in the page can answer before `send` returns.** `attachTerminal` takes one frame after the other, or the answer
  would be shown before what it answers.

## Alternatives

- **An amount only**, as most do. Simple, and wrong for a phone on a train or for a local pane, whichever it is not set for.
- **A frame of cells per screen refresh, as Mosh does.** It has the least to send, but the viewer would have no history,
  selection or search of its own.
- **Closing the connection, as Zellij does.** The same screen, after a reconnect that the person sees.
- **Leaving it to applications, with a guide.** The four that ADR-038 looked at each solved it differently, and each
  had to learn the protocol to do it.

## How it is checked

- `test/session-pace.test.ts`, `test/session-size.test.ts` and `test/client-attach.test.ts` have a case for each rule.
- `test/session-delivery.test.ts` runs 300 random networks that delay, cut, go dead and drop frames, and 40 where the
  program also prints more than the viewer can take. After each, no hole, no repeat, and equal screens.
- 26 rules were broken one at a time to see a test fail.
- `scripts/check-sessions.mjs` has a flood on a stopped line, a desk beside a phone, and changed options, in Chromium, for
  React and for the guide's client.

## Byte-exact process output

An output read can end after `f0 9f`, halfway through 💡. An application that decodes each
read separately introduces replacement characters. Even a streaming decoder maps both `ff`
and `ef bf bd` to the same text. Inside an OSC title, replacing malformed input can turn a
title the engine would reject into one it accepts.

`TerminalSessionHost.ingest` accepts text or a byte view. The host takes one private copy
of the view before parsing. A callback can reuse or transfer the caller's buffer, or feed
another packet before the previous broadcast reaches every viewer. Each queued packet
therefore keeps its own boundary. All viewers share an immutable wire representation of
each kind they request. The mirror always reads the original bytes.

`canReceiveBytes` covers both live output and VT replay. A browser terminal implements
`showReplay` to distinguish a byte replay from an engine snapshot. With this capability,
`encoding: "base64"` identifies VT bytes in `output.data` or `attached.replay`. A string
write remains text. This keeps the existing JSON transport and the same ordering, positions
and input confirmations. Base64 uses four characters per three bytes, rounded up to a full
group. Each end counts `output.data.length` before decoding so their pacing decisions agree.

| Screen at a join or skip | How the next character finishes |
| --- | --- |
| Matching snapshot and byte delivery | The snapshot has the unfinished prefix. The remaining bytes complete it. |
| Byte delivery without a usable snapshot | `serializeBytes()` uses the engine's VT replay with the retained raw continuation. |
| Text delivery during a split character | Send text replay even on a version match. The prefix stays out of the viewer's parser. A later output frame supplies the whole character. |
| Text delivery at a character boundary | The original snapshot negotiation applies. |

The text projection needs at most three trailing bytes to recover the state of a streaming
UTF-8 decoder. Keep that much even without viewers. Replaying those bytes into a fresh decoder
and discarding the text they emit reconstructs any pending prefix. Decode a packet only if a
text viewer needs it. Keep even an empty text frame so numbered clients see no gap. An empty
write or process exit leaves the prefix pending because the next read may still finish it.

The host reconstructs a screen on recovery. It retains no transcript of skipped packets.
Lossless recording belongs at the PTY. The existing 64 KiB continuation limit applies to
both replay forms. The [session tests](../../packages/ghostty-vt-js/test/session-output.test.ts)
cover split characters, malformed input, byte ownership, replies and slow viewers. The
[browser check](../../scripts/check-sessions.mjs) pauses Bash inside two characters, one for
a snapshot and the other for a VT replay. See [the guide](../getting-started.md#feed-process-output).

## Not decided

- **Whose theme.** The program is told the host's (`setTheme`). The viewer in use could supply it, as it supplies the size.
  Then a program that asked would hear of dark and light each time another person types.
- **History after a skip.** The viewer has the host's `mirrorScrollback` rows and not what it had before. Both could be
  joined, with a mark for what is missing between them.
