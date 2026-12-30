# What survives an executable terminal checkpoint?

Evidence for [ADR-056](../../adr/056-publishing-executable-terminal-experiences.md) and
[ADR-055](../../adr/055-terminal-revisions-and-guarded-input.md).
The [observations](observations.json) contain synthetic values and outcomes.
Three runs of each probe produced the same values. No machine images, terminal
snapshots or credentials are stored here.

## Terminal and database controls

Run [the local probe](../../../scripts/check-executable-publications.mjs) from
the repository root with the pinned Bun version. It imports the checkout
directly. Its two SQLite connections share a temporary database that it removes
at the end. Its PTY adapter and lost reply are simulated. The terminal parser,
SQL commits, affected row counts and receipts are real.

```sh
bun scripts/check-executable-publications.mjs
```

| Intervention                                                     | Observed consequence                                                                                                                                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Replay output containing a cursor query and a clipboard request  | The isolated player collected one reply and discarded it. In a separate terminal the instrumented clipboard callback ran once. No system clipboard was connected.                                                           |
| Restore a screen whose first line had scrolled away              | The visible text omitted the fixture marker. Reading history recovered it.                                                                                                                                                  |
| Finish an incomplete mode change after restoring the parser      | Two equal screens encoded Up as `1b 4f 41` and `1b 5b 41`. The second terminal had been given just the visible text.                                                                                                        |
| Make two private copies of the same SQLite image                 | After editing both copies the values were 80 and 70. The source still held 90.                                                                                                                                              |
| Let a second connection commit after a successful preflight read | In all three cases the adapter accepted Enter. The unconditional update overwrote 70 with 80. A conditional update affected zero rows and preserved 70. A second change back to 90 still failed the revision check.         |
| Lose a response after the destination commits                    | A retry with no deduplication delivered twice. Committing a receipt with the effect held that count to one. A different payload for that operation was rejected. A second reader's independent intent delivered separately. |

The last control works because the destination owns both database writes in a
single transaction. A local log beside an unrelated remote service cannot
supply that guarantee. There is no real HTTP service in this probe.

## Guest experiments

The editor and scheduled write programs use [Unkernel](https://github.com/pithings/unkernel/tree/8c60aa603a3e57e385b2abc7217702faf9a6cf81)
with one CPU, 192 MiB of guest memory, a detachable PTY, no network device
and no attached disk. Only the named synthetic memory filesystem is mounted.
Run them separately from the Bun workspace. Reproduction used Node.js 26.15.1,
Bun 1.5.0 and a macOS arm64 host. The first install reads the npm registry.

```sh
set -eu
lab="$(mktemp -d)"
cp docs/experiments/executable-terminal-publications/*.mjs "$lab/"
cd "$lab"
printf '%s\n' '{"name":"publication-guest-probes","private":true,"dependencies":{"unkernel":"0.3.0-261211-8c60aa6","@gkoreli/ghostty-vt-js":"1.23.0"}}' > package.json
bun install --ignore-scripts
node scheduled-write.mjs
node editor.mjs
```

### Scheduled writes before attachment

[The shell](scheduled-write.mjs) schedules an append, prints `READY` and
waits. Capture rejects a nonempty file. Each restore starts from the same
encoded guest. No viewer attaches, sends a key, launches a process or
answers a terminal query in any restored guest.

- With separate blank mounts, each restore appended one line to its own copy.
- Reusing one writable mount for two sequential restores appended two lines
  to that mount. The source file stayed empty in both arms.

This is a counterexample to using a read-only terminal as a barrier against
writes. It covers a memory mount in this guest. It does not establish how
a particular cloud provider handles disks or sockets.

### Two readers, one unsaved edit

[The editor probe](editor.mjs) first captures a controlled editor in normal
mode with 90 on disk and 80 in the buffer. Two reader VMs open from the
same checkpoint with their own memory-backed files. The first reader types
`u`. The buffer returns to 90 while the other reader still sees 80. The
second saves first. The first then saves too. The files contain 90 and 80,
and the source still contains 90. The program remembered how to undo an
edit made before either reader existed.

### Pending editor command

[The editor experiment](editor.mjs) records a shell that opened `report.txt`
with `limit=90`, changed the buffer to `limit=80` and typed `:wq` without Enter.
Each case restores an independent machine, file and headless terminal. A fresh
session host starts from the restored terminal's replay. We check the screen
before attachment, feed identical post-attach bytes to both readers, then
check the next actual write, shell exit and file. A single host owns replies.
No grant or guarded sender is serialized.

The packaged [PTY helper](https://github.com/pithings/unkernel/blob/8c60aa603a3e57e385b2abc7217702faf9a6cf81/guest/src/kwtty.c#L1241-L1293)
temporarily changes the height of an alternate screen on same-size attachment.
We measured 550 ms after attachment with byte replay disabled, spanning the
helper's [150 ms redraw delay](https://github.com/pithings/unkernel/blob/8c60aa603a3e57e385b2abc7217702faf9a6cf81/guest/src/kwtty.c#L206).
This is an observation window for a pinned fixture. A quiet interval cannot
prove that a real terminal is safe to resume.

| Session owner and action                             | Redraw bytes | `:wq` visible | Enter delivered  | Final file |
| ---------------------------------------------------- | -----------: | ------------- | ---------------- | ---------: |
| Packaged helper, direct Enter                        |        1,695 | No            | Yes              |         80 |
| Packaged helper, sender captured before attachment   |        1,695 | No            | No, stale        |         90 |
| Packaged helper, new sender after redraw             |        1,695 | No            | Yes              |         80 |
| Rebuilt helper, direct Enter                         |        1,695 | No            | Yes              |         80 |
| Rebuilt helper, earlier sender                       |        1,695 | No            | No, stale        |         90 |
| Extra resize disabled, earlier sender                |            0 | Yes           | Yes              |         80 |
| Extra resize disabled, actual 52 to 56 column resize |          933 | No            | No, stale        |         90 |
| Extra resize disabled, outside edit to 70            |            0 | Yes           | Yes              |         80 |
| Same outside edit, file checked before submission    |            0 | Yes           | No, file changed |         70 |

The last check only catches the edit scheduled before that read. The SQLite
probe above shows why the destination must check the version when it writes.
The editor probes establish behavior in this packaged editor and helper.
Other applications can handle redraws differently.

### Repeat the six additional controls

Stay in the disposable directory. Zig 0.17.1 compiles both helpers for the
guest. The downloaded upstream source retains its own license. Verify the
exact source before making a local copy with the same-size condition disabled.
No modified helper is part of the npm package or this repository.

```sh
mkdir -p build
curl -fsS https://raw.githubusercontent.com/pithings/unkernel/8c60aa603a3e57e385b2abc7217702faf9a6cf81/guest/src/kwtty.c -o build/kwtty.c
test "$(shasum -a 256 build/kwtty.c | cut -c1-64)" = f5f1cdb880b1dbc83fd2a5528985dd63e4332f3ab0037b44735b7159365a3f56
sed '1257s/if (/if (0 \&\& /' build/kwtty.c > build/kwtty-preserve.c
export ZIG_GLOBAL_CACHE_DIR="$PWD/.cache/zig"
export ZIG_LOCAL_CACHE_DIR="$PWD/.cache/local"
for name in kwtty kwtty-preserve; do
  zig cc -target aarch64-linux-musl -Oz -s -static "build/$name.c" -o "build/$name"
done
node editor.mjs --controls
```

## A live migration on a private disk

The [migration probe](migration.mjs) starts the SQLite shell inside a
Linux guest. The shell begins a [write transaction](https://www.sqlite.org/lang_transaction.html),
adds two columns, creates a [savepoint](https://www.sqlite.org/lang_savepoint.html)
and splits `blue north star` at the first space. We capture while the
shell shows `blue | north star` and a second connection still sees the old
two-column schema. The transaction is **open**. The migration has run once.

Each branch decodes a separate copy of that same machine snapshot and
restores the same VT.js terminal. The host also reconstructs a separate
mirror from the 406 known output bytes. It checks the display, PID and
PTY, then takes fresh control. A second SQLite process in each branch
tries to update the row before the shell commits. It encounters a locked
database. The reader can act on the existing transaction.

| Reader action | Verified through a different process |
| --- | --- |
| Commit the staged migration | The split columns hold `blue` and `north star`. |
| Roll back to the savepoint, choose the second space and commit | They hold `blue north` and `star`. The savepoint predates capture. |
| Reset from the template, then roll back the whole transaction | The original two-column schema and unsplit label remain. |

The author saw the original committed schema between every branch and
could still roll back at the end. A fresh boot from the underlying image
found no database. Each branch passed `PRAGMA integrity_check`. These
checks concern independent disk overlays. They establish no transactional
relationship with a service outside the guest.

### A writer outside the terminal

Four more copies commit the first split and prepare an update at the
interactive prompt. A second process in the **same branch** can now change
the row before Enter. All writers advance its revision. Every terminal
flag stayed current and every guarded Enter was accepted. We read
[`changes()`](https://www.sqlite.org/lang_corefunc.html#changes) on the
interactive connection and checked the final row with a separate process.

| Other process | Interactive update | Rows changed | First part and final revision |
| --- | --- | ---: | --- |
| Idle | Require revision 1 | 1 | `mine` at 2 |
| Write `other` | Unconditional | 1 | `mine` at 3 |
| Write `other` | Require revision 1 | 0 | `other` at 2 |
| Write `other` and then restore `blue` | Require revision 1 | 0 | `blue` at 3 |

The conditional predicate runs in the same statement as the update. In
this fixture every change participates in the revision scheme. A host
that cannot enforce that agreement should keep the resource private or
decline the write. Checking just the original value would have missed the
last intervention.

### Reproduce the migration

Use the disposable lab above with Node.js 24.22.2, Bun 1.5.0 and Zig 0.17.1.
The program pairs the **unmodified** [SDK source with file overlays](https://github.com/pithings/unkernel/blob/3aa13b15fb25da369d3ce861cd1b6f6ae491624d/docs/1.sdk/14.snapshots.md#start-several-vms-from-one-snapshot)
with the 7.3 guest kernel and terminal service from the earlier npm package.
This pairing is specific to the probe. The newer SDK targets a 7.4 guest.
No modified service or SDK is required for this line-oriented prompt. It
has no background output. Using `replay: false` after a quiet interval is
insufficient for general continuation.

The downloads below are the pinned SDK and the official SQLite 3.55.0
amalgamation. The program copies the Linux executable into the guest and
unmounts the setup filesystem before capture. All writable data stays in
overlays over a temporary sparse image. Use a filesystem that supports a
4 GiB logical file and allow space for the source and reader guests
(256 MiB each), encoded state, compilation and runtime overhead.

```sh
set -eu
cd "$lab"
git clone --no-checkout https://github.com/pithings/unkernel.git sdk
git -C sdk checkout --detach 3aa13b15fb25da369d3ce861cd1b6f6ae491624d
curl -fsS https://www.sqlite.org/2026/sqlite-amalgamation-3550000.zip -o sqlite.zip
echo 'c3408626159420e3096ff78825648787eb92e3e1250ecbae1ea096cfeb1fd782  sqlite.zip' | shasum -a 256 -c -
unzip -jq sqlite.zip '*/sqlite3.c' '*/sqlite3.h' '*/shell.c'
export ZIG_GLOBAL_CACHE_DIR="$lab/zig-global"
export ZIG_LOCAL_CACHE_DIR="$lab/zig-local"
zig cc -target aarch64-linux-musl -Oz -s -static -DNDEBUG \
  -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION=1 -DSQLITE_DQS=0 \
  -DSQLITE_TEMP_STORE=3 -DSQLITE_OMIT_READLINE=1 shell.c sqlite3.c -lm -o sqlite3
node migration.mjs ./sdk ./sqlite3
```

[Recorded results](migration.json) summarize three runs in each of the
inline and worker modes, seven sequential branches per run. Preview time
ends when the restored parser matches the captured screen. Attachment
ends when the PTY is connected. The separate echo clock measures the first
paste through its echo after the observation interval and database checks.
None measures browser paint or end-to-end readiness. Treat the ranges as
diagnostics on a shared host. A second set of reference measurements,
collected earlier during concurrent work, gave the same data outcomes
and much slower restores. The longest observed time to attachment was
6,284 ms in that set versus 280 ms in the final one. The experiments did
not isolate the cause. Plan for a slow restore even when a fast run looks
interactive.

## Independent downstream check

At [Potty's checkpoint experiment](https://github.com/frangonf/potty/blob/71aa5369cd068919d4e443ff8c5b44f5296fa920/testbench/checkpoint-session.ts#L242-L280)
the guest commit callback also copies the selected files. A separate check
detects unread output. Its [reader](https://github.com/frangonf/potty/blob/71aa5369cd068919d4e443ff8c5b44f5296fa920/testbench/checkpoint-session.ts#L326-L384)
reconstructs the terminal by feeding recorded bytes and requires a matching
digest. The fixture rejects unexpected terminal queries. This gives an
independent implementation of a narrower restore contract.

In a disposable checkout at that commit, with its pinned toolchain, run
the following after dependency installation. Set `CHROME` to a compatible
Chromium executable if Playwright's browser is unavailable. The reference comparison
used Node 26.15.1 and Chromium 156.0.8078.4 on macOS arm64. The published
VT.js 1.23.0 archive was installed in a separate local comparison workspace.
Its ordinary registry resolution was subject to Potty's minimum release age.

```sh
pnpm build:runtime
node testbench/command-checkpoints.ts > node.json
node testbench/browser-checkpoints.ts > browser.json
node testbench/checkpoint-summary.ts node.json browser.json
node --expose-gc testbench/command-checkpoints.ts > diagnostic.json
```

With both the pinned 1.14.0 and 1.23.0, two branches from checkpoint eight
produced distinct outcomes. The browser refused a file change and unread
output separately. After draining, the next valid checkpoint resumed.
For the 1.23.0 Node run, the maximum retained payload was 49,945,424 bytes.
Peak process RSS was 1,061,344 KiB, compared with 620,400 KiB in a separate
run using the probe's explicit garbage collection option. RSS covers more
than saved payloads. These samples identify a budgeting issue, with no
conclusion about a leak or a provider's memory requirements.
