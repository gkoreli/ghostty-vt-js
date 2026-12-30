# ADR-056 · Publishing executable terminal experiences

**Proposed · 2026-12-30**

Extends [the terminal as a value](033.1-terminal-as-a-value-north-star.md),
[reattachment](032-input-widths-reattach-by-ghosttys-rules.md),
[observation independence](044-observation-independence.md) and
[guarded input](055-terminal-revisions-and-guarded-input.md).
[Experiments and reproduction](../experiments/executable-terminal-publications/README.md)
include the counterexamples that shaped this proposal.

## Decision in brief

Let a developer publish a walkthrough with a few places where a reader can
**continue in an independent copy**. The publication stays immutable. A reader
can try a different command, compare the result with the author's path,
discard their copy and try again. Another reader starts from the same point
with a separate writable world.

The first version should accept only purpose-built offline examples with
private copies of every writable resource. Opening the page runs no guest.
A live copy starts only after its isolation is in place. If an example needs
a real external write, the first version stops at a reviewable artifact such
as a migration file. Applying it belongs to a separate authorized workflow.

**A checkpoint can restore only the state its owners captured.** It cannot
recall an email, cancel an already accepted operation or undo a change made
by another system. A restored program can cause another effect before the
reader presses a key.

## The first experience

A migration guide shows two ways to split a column. The reader watches
until the author has inspected the sample rows. They continue there, change
the SQL, run it against a private database, and compare their result with the
published result. Reset creates a new copy of the original fixture. The guide
can link directly to this decision from release notes or a bug report.

An author would start a clean, declared environment, mark the decision from
a separate control channel, and build a local edition. These are proposed
commands. VT.js 1.23.0 does not install them.

```text
vt record --recipe ./lesson.toml
vt checkpoint "Inspect the rows before migration"
vt publish --output ./edition
```

A checkpoint request can wait for a safe boundary or return a reason it
failed. Keep the marker available for playback. The author reviews both the
public recording and the separately distributable execution state before
making either available. Loading a previous recording cannot retrospectively
recover a running editor.

| Reader action              | What the host must actually provide                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| **Watch**                  | Inert playback at a recorded position, with no PTY writer or running guest.                      |
| **Start from these files** | A fresh process in a private copy of the declared files. Say what restarts.                      |
| **Continue in my copy**    | An independent execution checkpoint, its resources, matching PTY and terminal state.             |
| **Join a live session**    | A separately authenticated connection to an existing process. Its writers can affect each other. |

A failed continuation returns to the safe recording with a reason. Starting
from files requires its own explicit choice. A shared author's process is
never a fallback.

## Where the boundaries come from

| What we changed                                                                                                                                             | What happened                                                                                                                                       | Decision                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [Opened two editors from one unsaved edit](../experiments/executable-terminal-publications/README.md#two-readers-one-unsaved-edit)                          | One reader undid the edit made before capture. The other saved it. The files held 90 and 80. The source remained at 90.                             | Offer continuation when it preserves useful program state beyond the saved files.                           |
| [Restored a scheduled write twice](../experiments/executable-terminal-publications/README.md#scheduled-writes-before-attachment) without attaching a viewer | One shared mount received two lines. Two independent mounts received one line each.                                                                 | Install the resource policy before **any** guest instruction runs, including background work.               |
| [Reattached to an editor](../experiments/executable-terminal-publications/README.md#pending-editor-command) with `:wq` pending                              | A redraw erased the command. Enter still saved the file. An earlier guarded sender refused it. A fresh sender created after the redraw accepted it. | Preserve the checkpoint preview separately. Withhold input when the restored program's intent is ambiguous. |
| Changed the same editor's mounted file without terminal output                                                                                              | The terminal stayed current. Saving replaced the other writer's 70 with 80.                                                                         | Check external state at its owner. A terminal revision cannot stand in for a file version.                  |
| [Compared two equal screens](../experiments/executable-terminal-publications/README.md#terminal-and-database-controls) after a split mode change            | The next Up key generated different bytes. The full snapshot also retained text outside the visible rows.                                           | Validate the next interaction. Treat a snapshot as potentially sensitive even if its preview looks clean.   |
| Lost a result after a SQLite commit                                                                                                                         | A blind retry delivered twice. A destination that committed the receipt with the effect delivered once.                                             | Keep unresolved outcomes visible. Recover by operation identity where the destination supports it.          |
| [Repeated an independent checkpoint experiment](../experiments/executable-terminal-publications/README.md#independent-downstream-check)                     | A changed mount and unread output each invalidated a capture. Valid branches produced different results.                                            | Account for in-flight data and files independently. Budget running memory separately from saved bytes.      |

The [live migration experiment](../experiments/executable-terminal-publications/README.md#a-live-migration-on-a-private-disk)
combines these checks. A reader committed the author's staged split. A
second rolled back to a savepoint created **before capture** and chose a
different split. A reset restored the uncommitted transaction and allowed
a full rollback. Each copy kept the database lock until its transaction
ended. After commit, [a second process](../experiments/executable-terminal-publications/README.md#a-writer-outside-the-terminal)
could update the row without changing the terminal. A revision predicate
inside the SQL update detected even a change back to the original value.

## Proposed ownership and format

Keep the native VT.js API about terminals. A separate publishing tool owns
chapters, provider selection, artifact storage and resource policy. A
provider adapter may use a browser VM, a local process or a remote sandbox.
An application owns identities, access decisions, the viewer and operating
costs. A host can keep its existing renderer, including xterm.js.

An **edition** is an immutable manifest with a reviewed playback track and
named markers. A **checkpoint** is optional evidence that one marker can
start an independent execution. A **branch** is a new, revocable execution
owned by one reader. Links name an edition and marker. They convey no live
authority. Private provider handles stay with the host.

| Boundary    | Minimum evidence to retain or require                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edition     | Format version, publisher and provenance, artifact lengths and digests, approved audience, expiry and limits. Cover the mapping between the pieces as well as each piece.                   |
| Playback    | Reviewed output, ordered geometry and timing, markers, encoding and explicit gaps. Omit input by default.                                                                                   |
| Terminal    | Compatible engine and snapshot format, grid and cell metrics, parser state, stream identity, exclusive output byte offset and position in the ordered resize stream.                        |
| Execution   | Provider and compatibility requirements, immutable machine or recipe reference, PTY identity, accepted input and reply positions, pending queues and evidence that the capture is coherent. |
| Resources   | Every mount, disk, database, service and callback. For each, record its owner, immutable base or fixture version, how a private copy is created and what happens if unavailable.            |
| Branch only | Fresh branch identity, private resources, runtime lease, new observation epoch, new grants and a cleanup deadline. None of these live capabilities belong in an edition.                    |

Keep the public timeline and private execution positions distinct. Removing
bytes for privacy can change parser behavior and offsets. If a clean build
cannot establish their correspondence, publish only the reviewed inert
material. A digest detects changed bytes against a trusted manifest. It
does not establish safety, freshness of external state or permission to run.

For example, a marker can refer to a checkpoint after 4,096 PTY output bytes
and resize event 3. If the parser already consumed those bytes, the next
read starts at zero-based offset 4,096. A pending reply to a query inside
that prefix must either have reached the captured PTY or belong to exactly
one recorded input queue. Replaying the query into a new live writer could
answer it twice. A provider that exposes only the current screen cannot
prove this boundary.

## Capture and launch

1. **Begin in a clean environment.** Declare every writable resource and
   allowed simulated service. Exclude credentials, host sockets, metadata
   services, inherited agents and ambient network access. Treat anything
   delivered to a reader's browser, including VM memory, as readable by
   that reader. Screen redaction alone cannot sanitize the machine.
2. **Stop accepting input at the owner.** Fence previous writers. Coordinate
   the execution provider, filesystem and terminal at a named boundary.
   Account for accepted keys, terminal replies, resize decisions, pending
   output and partial sequences. A shell prompt, a successful command or a
   quiet interval cannot establish that the queues are empty.
3. **Capture a consistent state.** Pause all relevant writers or require a
   provider operation with equivalent guarantees. Drain to an agreed output
   position or preserve every pending byte exactly once, with its owner and
   order. Flush and snapshot writable storage under that same barrier.
   If any writer, disk or in-flight operation is unaccounted for, refuse
   continuation. Never combine independent “latest” snapshots.
4. **Validate before publishing.** Restore twice in separate disposable
   environments. Compare the intended screen, cursor, modes and selected
   resources, then exercise an author-declared next action and check the
   resulting program state. Change one copy and verify its sibling and
   source stay unchanged. A failed capture leaves the previous edition
   intact. A failed privacy review blocks distribution of the affected data.
5. **Isolate before resuming.** Authenticate the reader, check expiry,
   digests, compatibility and quotas, reserve private resources and enforce
   the network and device policy outside the guest. Refresh clone-specific
   identities. If a provider starts processes before enforcement is possible,
   it cannot serve this kind of checkpoint. Do not boot first and patch the
   environment afterward.
6. **Reconnect once.** Restore the parser at the recorded grid. Continue at
   the agreed byte boundary, with one PTY reply owner. Historical playback
   must have no route to the clipboard, links, notifications or live replies.
   Keep fresh output separate from the recorded preview. A redraw can be
   legitimate. If the application cannot establish what the next action
   means, leave the branch read-only or offer a safe restart. Never guess
   by sending Enter, Escape or an interrupt.
7. **Issue fresh control.** Use a new session and command observation epoch.
   Capture [a guarded sender](../getting-started.md#guard-a-delayed-decision)
   before presenting a delayed decision. Check it in the worker that owns the
   PTY. On reset, expiry or disconnect policy, revoke writers, stop the old
   branch and release its resources. Reconcile abandoned allocations by
   lease even if the viewer disappears. A reset cannot undo exported effects.

The boundary follows [Chandy and Lamport's account of messages in transit](https://lamport.azurewebsites.net/pubs/chandy.pdf).
This proposal uses a coordinated pause where possible. It assumes no
distributed snapshot protocol spanning arbitrary external services.

## Which effects can travel?

| Resource or effect                                   | Initial policy                                                                                  | Consequence                                                                                          |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Files in the example, SQLite data, guest disk        | Snapshot coherently and give each branch a private copy or isolated copy-on-write overlay.      | Dispose of the overlay to reset. Never bind a live writable author directory.                        |
| Input data outside the machine                       | Pin an immutable version and verify it before launch.                                           | Missing or changed data disables the checkpoint. A mutable URL alone is insufficient.                |
| API calls, email, deployment, package publication    | Deny egress. Offer a branch-local simulation with visible receipts or export a proposed change. | Background tasks cannot bypass the policy by acting before the first frame. Label simulated results. |
| Time, randomness, open sockets, devices and identity | Declare how each is recreated, isolated or refused.                                             | A resumed computation can diverge. A broken connection never justifies replaying a request.          |
| Live write to a shared service                       | Outside the first release.                                                                      | Requires a separate broker and evidence from the destination.                                        |

### A future live write

An approval for a terminal key is insufficient authorization for a real
operation. If a later product supports such writes, keep its credentials and
operation journal outside the restorable machine. Require an explicit new
intent bound to the actor, branch, target, operation, payload and expected
resource version. Give the broker sole access to the destination. If raw
guest traffic can reach the same service directly, these rules cannot enforce
the boundary.

- **Freshness.** Make the comparison and write one destination operation.
  Use a conditional update or [HTTP `If-Match`](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1)
  where supported. If any intervening write matters, require a non-reused
  generation. Equal content can return after an intervening change. A
  conflict requires a fresh decision.
- **Delivery.** Reserve an operation ID before dispatch. Bind retries to
  that same intent. A separate reader gets a different ID. After a timeout
  or crash, report **unknown** until an authoritative lookup or a safe
  provider retry resolves it. Never automatically repeat an ambiguous
  non-idempotent operation. A host journal alone cannot close the gap
  between a remote commit and a lost answer.
- **Recovery.** Keep receipts across branch disposal. Honor the destination's
  retention window. After that window, require reconciliation. An undo, if
  possible, is a new authorized operation that can fail or conflict.

[Temporal's activity guidance](https://docs.temporal.io/activity-definition#idempotency)
describes the lost-result window.
[Stripe's idempotency contract](https://docs.stripe.com/api/idempotent_requests)
illustrates parameter binding and finite key retention.
[Potty's job receipts](https://github.com/frangonf/potty/blob/59d0ffaefa0c2dca9bcd3d4b03696393e320c284/testbench/receipts.test.mjs#L63-L150)
separate duplicate reservation from an unknown outcome.
[Garcia-Molina and Salem's Sagas](https://www.cs.princeton.edu/research/techreps/598)
provide the precedent for compensating a partial execution. Compensation
does not erase the original event.

## Prior art and provider fit

| Precedent                                                                                                                                                                                                                                                                                                                                                                                                            | What carries over                                                                                                                         | What still needs proof                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [Scrimba scrims](https://docs.scrimba.com/explain/scrims), [asciicast v3](https://docs.asciinema.org/manual/asciicast/v3/) and [VHS](https://github.com/charmbracelet/vhs/blob/7952ba1889d6a4349a1e70f4d5c2d00d731dad7a/README.md)                                                                                                                                                                                   | Address a teaching moment, record timed events or author a repeatable demonstration.                                                      | A marker identifies a position. Rerunning a script executes its effects again.                                                     |
| [Binder](https://mybinder.readthedocs.io/en/latest/about/user-guidelines.html), [v86](https://github.com/copy/v86/blob/d7a5364d4c760cd9f758a3b5fe6654180f3c1e80/examples/save_restore.html) and [env86](https://github.com/progrium/env86/blob/4749bbe9e1ff81f3a94bfc76c64f7ab34547d6d5/README.md)                                                                                                                   | Start an ephemeral environment from a link or package a web VM with saved state.                                                          | Ensure each branch owns its writable data and the next interaction matches the marker.                                             |
| [Ghostty snapshots](https://lib.ghostty.org/vt/guide-snapshots.html) and [Unkernel](https://github.com/pithings/unkernel/blob/8c60aa603a3e57e385b2abc7217702faf9a6cf81/README.md#save-and-restore-a-machine)                                                                                                                                                                                                         | Preserve terminal parser state and, separately, a machine with a detachable PTY.                                                          | Unkernel requires matching disks and devices. Copy host mounts and verify PTY continuity separately.                               |
| [CRIU external resources](https://github.com/checkpoint-restore/criu/blob/422a010b4d5b7a80b332bee35355bbd42a19f0be/Documentation/criu.txt#L234-L249), [Firecracker snapshots](https://github.com/firecracker-microvm/firecracker/blob/4c4355622379786165d92128ee3c452cc8362fd1/docs/snapshotting/snapshot-support.md) and [Lambda SnapStart](https://docs.aws.amazon.com/lambda/latest/dg/snapstart-uniqueness.html) | Identify external dependencies, treat machine state as trusted input to the provider and refresh values that must be unique.              | Prove disk consistency, tenant isolation and fresh identity before running a clone.                                                |
| [Daytona forks](https://www.daytona.com/docs/lifecycle#fork) and [PTY connections](https://www.daytona.io/docs/en/typescript-sdk/process/#connectpty)                                                                                                                                                                                                                                                                | Persistent Linux sandboxes can fork with memory. The PTY API connects to an existing session.                                             | The fork documentation excludes attached volumes. Verify isolation before resume, the child PTY and its first bytes independently. |
| [E2B snapshots](https://docs.e2b.dev/sandbox/snapshots) and [Cloudflare directory backups](https://developers.cloudflare.com/sandbox/files/back-up-a-directory-to-r2/)                                                                                                                                                                                                                                               | Advertise capabilities individually. E2B distinguishes memory snapshots from filesystem-only captures. A directory backup restores files. | Use the restart label unless live process, PTY and terminal continuation all pass.                                                 |

Provider rows describe documented capabilities. The experiments ran locally.
No hosted fork, network boundary or provider security guarantee was verified.

## Acceptance and consequences

Ship the first authoring experiment separately from the runtime. Start with
a fixture-backed migration and an editor containing an unsaved change. The
[offline migration](../experiments/executable-terminal-publications/migration.mjs)
exercises two choices and a reset. Require the same outcomes from a
reader using the published edition. For the editor,
prove that an undo made in the reader's copy reaches an edit made before
publication. Until the pending command can be accounted for, the ambiguous
`:wq` example is a refusal case.

The pilot should report first frame and first usable input separately,
artifact size, peak process memory, concurrent branch cost and resources
left after expiry. Fault-inject a stale mount, unread bytes, an expired
lease, a late approval and lost acknowledgement. Verify that the author
and the other reader see no external changes. Count independent authors
who publish a second runnable example and readers who make a different
choice successfully. A playback view alone measures neither.

Transparent rollback for arbitrary services and a new VT wire protocol are
outside this decision. Evaluate any missing terminal fact against the
[native API tenets](037-terminal-documents-and-xterm-migration.md#tenets).
