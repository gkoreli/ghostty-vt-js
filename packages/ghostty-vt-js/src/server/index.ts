/**
 * Terminal session host — the PTY-side endpoint of the session protocol.
 *
 * ## What this owns (the geometry-authority design)
 *
 * - **Geometry authority.** It is the *only* writer of the pty's size. Clients
 *   send proposals; this class arbitrates them under a {@link SizePolicy}
 *   and pushes the decision to the pty and to every attached client
 *   (Decision 1, tmux model).
 * - **A mirror engine.** Every byte the pty emits is also fed to a headless VT
 *   engine, so the host knows the *current screen*, not just a byte log.
 * - **Local input.** The owner can send an action through the mirror's live
 *   encoders without attaching a viewer or claiming a size.
 * - **The terminal as a value.** On attach, a client that runs the host's
 *   libghostty-vt version gets the mirror's snapshot, its complete state
 *   (ADR-032 decision 4); any other gets the screen serialized to a
 *   self-contained escape sequence (Decision 4 of ADR-027). Neither replays a
 *   raw scrollback slice, which can start mid-sequence and carries none of the
 *   state its discarded prefix established.
 * - **Send ordering.** The host performs the sends, so the `attached` frame
 *   cannot be overtaken by live output — the interleaving window is closed by
 *   construction rather than by a lock.
 * - **Pace.** A viewer that can't keep up skips ahead to the current screen, so
 *   it slows neither the program nor the other viewers (ADR-041). With a pty
 *   that can pause, the program waits while no viewer can take more.
 *
 * ## What this deliberately does NOT own
 *
 * Session *policy* stays with the application: the session registry, spawn
 * command/cwd resolution, scope keys, retention, capacity limits, auth. This
 * class takes an already-spawned {@link PtyHandle} or {@link BytePtyHandle} so it stays runtime-agnostic
 * (Bun, node-pty, ssh, a test double) and product-agnostic.
 */

import {
  bytesToWire,
  gridEquals,
  type CellPixels,
  type TerminalClientFrame,
  type TerminalGrid,
  type TerminalServerFrame,
} from "../protocol/index.ts";
import { QueuedBytes } from "../domain/bytes.ts";
import type { PasteInput } from "../domain/input.ts";
import { isTerminalSize } from "../domain/size.ts";
import type { ITheme } from "../domain/theme.ts";
import { ptyString } from "../engine/encoding.ts";
import { loadEngine, type Engine } from "../headless/engine.ts";
import type { HeadlessTerminal } from "../headless/terminal.ts";
import type { FormatOptions, ObservableTerminal, ObserveOptions, ScreenOptions, TerminalRevision, WaitOptions } from "../domain/reader.ts";
import type { CommandIndexOptions } from "../domain/command-index.ts";
import type { WaitCondition } from "../domain/conditions.ts";
import { Controls, type Control, type ControlledInputResult, type GuardedInput, type GuardedInputResult, type SessionControl } from "./control.ts";
import { CONFIRM_EVERY, Delivery } from "./delivery.ts";
import { inputText, type HostedInputResult, type SessionInput } from "./input.ts";
import { SessionLifecycle } from "./lifecycle.ts";
import { OutputStream, ProcessOutput } from "./output.ts";
import { QueryReplies } from "./queries.ts";
import { decideSize, type SizePolicy } from "./size.ts";
import { Viewers, type Viewer } from "./viewers.ts";

export type { PasteInput, TerminalInput } from "../domain/input.ts";
export type { ScreenMemory, TerminalMemory } from "../domain/memory.ts";
export type {
  FormatOptions, ObservableTerminal, ObserveOptions, ScreenOptions, TerminalChange,
  TerminalObservation, TerminalReader, WaitOptions,
} from "../domain/reader.ts";
export type { HostedInputResult, SessionInput } from "./input.ts";
export type { ControlledInputResult, GuardedInput, GuardedInputResult, SessionControl } from "./control.ts";
export type { OutputCompletion } from "../domain/conditions.ts";
export type { SizePolicy, SizeProposal } from "./size.ts";

const utf8 = new TextEncoder();

/** The pty this host drives. Implemented by the app (Bun, node-pty, ssh, …). */
export interface PtyHandle {
  /**
   * Accept the whole input or mirror reply as UTF-8 synchronously. Returning normally means
   * the adapter has taken responsibility for those bytes, even if it buffers them.
   * A throw leaves delivery uncertain. The host cannot await asynchronous writes.
   */
  write(data: string): void;
  /** As for write, accepting bytes directly. Used for local input and viewers' raw legacy mouse reports. */
  writeBytes?(data: Uint8Array): void;
  /** Apply a new `winsize`. Called ONLY by this host (single writer). */
  resize(size: TerminalGrid): void;
  /** Terminate the process. */
  kill(): void;
  /**
   * Stop reading the process's output, so that it waits, and go on. node-pty has both. Give them and no output is skipped
   * while a viewer can still keep up with a program that waits for it. Without them the program never waits.
   */
  pause?(): void;
  resume?(): void;
}

/** A PTY that accepts every write as bytes, including viewer text and terminal replies.
 * A normal return accepts the entire buffer, just as for PtyHandle.write. */
export interface BytePtyHandle extends Omit<PtyHandle, "write"> {
  readonly write?: never;
  writeBytes(data: Uint8Array): void;
}

type SessionPty = PtyHandle | BytePtyHandle;
type AttachProposal = Omit<Extract<TerminalClientFrame, { kind: "attach" }>, "kind" | "sessionId" | "viewport" | "watch" | "engine">;

/** An attached client. `send` must deliver frames in call order. */
export interface TerminalClient {
  /**
   * Set by the application on a new connection. Reuse a grant across reconnects
   * of the same writer. Null or an explicit undefined forces a watcher.
   * Omit the property for ordinary shared input.
   */
  readonly control?: SessionControl | null | undefined;
  send(frame: TerminalServerFrame): void;
}

export interface TerminalSessionHostOptions<Pty extends SessionPty = PtyHandle> {
  sessionId: string;
  pty: Pty;
  /** A synchronous send failed. The host detaches that connection and reports the error
   * in a microtask after delivery. Close the underlying transport here if needed. */
  onClientError?: (client: TerminalClient, error: unknown) => void;
  /**
   * The pty's size at spawn. Pass the same value here to keep the mirror in sync. Under `manual` the grid stays
   * at this size. Other policies adopt the first interactive client's proposal.
   */
  initialGeometry: TerminalGrid;
  /** Whose size the session has. Default `latest`, the client in use. Change it with {@link TerminalSessionHost.setSizePolicy}. */
  policy?: SizePolicy;
  /**
   * How much history the session keeps for a client that attaches, reconnects or skips ahead, in rows. It is a target,
   * subject to whole-page eviction. Default 1,000; 0 keeps none, and those clients then start without any.
   */
  mirrorScrollback?: number;
  /** Additional native page budget for the mirror. Infinity by default. Zero keeps only the screen. */
  mirrorScrollbackBytes?: number;
  /**
   * How far behind a viewer may fall, in ms, before it skips ahead to the current screen. Default 2,000. `Infinity` sends
   * every viewer all output, however long it takes and however much memory that is.
   */
  maxLagMs?: number;
  /** How the mirror measures text: the clients' `graphemeWidthMethod`. Default `unicode`, as theirs. */
  graphemeWidthMethod?: "unicode" | "legacy";
  /**
   * The colors programs hear when they ask (OSC 4, 10, 11 and 12, and `CSI ? 996 n`). Defaults to the browser terminal's
   * theme. Change them with {@link TerminalSessionHost.setTheme}.
   */
  theme?: ITheme;
  /**
   * Allow at most one interactive client that cannot defer query replies. A second receives an error frame
   * and the session stays unchanged. Watchers never count. Default false for older clients.
   */
  limitLegacyInteractiveClients?: boolean;
  /** The engine to make the mirror from (`loadEngine`), for a server bundled without this package's files. */
  engine?: Engine;
}

/** An attached client: what it asked for, the viewer behind it, and what is still on its way there. */
interface Attachment {
  /** Frames through this position are already in the replay. Infinity while preparing it. */
  joinedAt: number;
  readonly client: TerminalClient;
  readonly viewer: Viewer;
  /** Its viewer has a name, so its frames are numbered (rule 6). */
  readonly named: boolean;
  readonly canScopeInput: boolean;
  readonly canReceiveBytes: boolean;
  /** Fixed on first attach. Revocation can only narrow what the client may do. */
  readonly watch: boolean;
  readonly canDeferQueries: boolean;
  readonly engine: string | undefined;
  readonly delivery: Delivery;
  viewport: TerminalGrid;
  cellPixels: CellPixels | undefined;
  /** The process exited while this viewer was behind, so it has not been told. */
  missedExit?: TerminalServerFrame;
}

type Broadcast = Exclude<TerminalServerFrame, { kind: "attached" | "error" | "control-revoked" }>;
type Update = Broadcast | ProcessOutput;

/** A write can change what the PTY expects without producing any terminal output. */
type InputBoundary = { readonly revision: TerminalRevision };

export class TerminalSessionHost implements ObservableTerminal {
  readonly sessionId: string;
  private readonly pty: SessionPty;
  private readonly maxLagMs: number;
  private readonly limitLegacyInteractiveClients: boolean;
  private readonly mirror: HeadlessTerminal;
  private readonly replies = new QueryReplies();
  /** Attached clients, in attach order. */
  private readonly clients = new Map<TerminalClient, Attachment>();
  private readonly viewers = new Viewers();
  private readonly controls = new Controls();
  private inputBoundary?: InputBoundary;
  private readonly output = new OutputStream();
  private policy: SizePolicy;
  private sizeDecision = 0;
  /** The number of the last frame sent to every client. */
  private position = 0;
  /** The program waits for its viewers, until this says that they take too long. */
  private paused = false;
  private patience: ReturnType<typeof setTimeout> | undefined;
  private readonly lifecycle = new SessionLifecycle();
  private readonly onClientError: TerminalSessionHostOptions["onClientError"];
  private broadcasting = false;
  private callbackDepth = 0;
  private readonly queued: { position: number; frame: Update; exclude?: TerminalClient | undefined }[] = [];
  private lostClient = false;

  private constructor(opts: TerminalSessionHostOptions<SessionPty>, mirror: HeadlessTerminal) {
    this.sessionId = opts.sessionId;
    this.pty = opts.pty;
    this.onClientError = opts.onClientError;
    this.policy = opts.policy ?? "latest";
    this.maxLagMs = opts.maxLagMs ?? 2_000;
    this.limitLegacyInteractiveClients = opts.limitLegacyInteractiveClients ?? false;
    this.mirror = mirror;
    mirror.onReply((bytes) => this.replies.add(bytes));
  }

  /** Create a host and its mirror engine. */
  static async create(opts: TerminalSessionHostOptions<SessionPty>): Promise<TerminalSessionHost> {
    const engine = opts.engine ?? await loadEngine();
    return new TerminalSessionHost(opts, engine.createTerminal({
      columns: opts.initialGeometry.cols,
      rows: opts.initialGeometry.rows,
      scrollback: opts.mirrorScrollback ?? 1_000,
      scrollbackBytes: opts.mirrorScrollbackBytes,
      graphemeWidthMethod: opts.graphemeWidthMethod,
      theme: opts.theme ?? {},
    }));
  }

  /** Observe the authoritative mirror without exposing its write path or sending retained output to viewers. */
  screen(options?: ScreenOptions) { return this.mirror.screen(options); }
  format(options?: FormatOptions) { return this.mirror.format(options); }
  formatBytes(options?: FormatOptions): Uint8Array { return this.mirror.formatBytes(options); }
  colors() { return this.mirror.colors(); }
  search(needle: string) { return this.mirror.search(needle); }
  get programs() { return this.mirror.programs; }
  get commands() { return this.mirror.commands; }

  trackCommands(options: Omit<CommandIndexOptions, "sessionId">) {
    return this.mirror.trackCommands({ ...options, sessionId: this.sessionId });
  }

  /** Follow the mirror locally. No viewer, geometry proposal or flow control. */
  observe(options?: ObserveOptions) { return this.mirror.observe(options); }

  until<C extends WaitCondition>(condition: C, options?: WaitOptions) {
    return this.mirror.until(condition, options);
  }

  /**
   * Give one writer revocable control of this session. Bind the result to its
   * TerminalClient connections or pass its sendInput function to a local task.
   * Other grants and the host's own input are independent.
   */
  grantControl(): SessionControl {
    return this.controls.create(
      (grant, action, allowUnsafe) => this.sendLocal(action, allowUnsafe, grant),
      (grant) => this.revoke(grant),
    );
  }

  /** The grant has already stopped every writer before the first callback here. */
  private revoke(grant: Control): void {
    const retired = [...this.clients.values()].filter(({ viewer }) => viewer.control === grant);
    if (!retired.length || !this.lifecycle.running) return;
    // Restore query ownership before a send can synchronously produce more output.
    // A failing resize policy cannot keep viewers from learning of revocation.
    try {
      this.rearbitrate();
    } finally {
      for (const attachment of retired) {
        const { client, viewer } = attachment;
        if (this.clients.get(client) !== attachment || attachment.joinedAt === Infinity) continue;
        this.send(client, { kind: "control-revoked", inputApplied: viewer.applied });
      }
    }
  }

  /**
   * Capture before reading the prompt for a delayed decision. The sender returns
   * `stale` after the mirror advances or the host attempts a PTY write, even
   * without echo. It never queues or retries. Unobserved changes in the program
   * or outside the session are beyond this check.
   */
  guardInput(): GuardedInput;
  /** Bind the sender to one grant. Foreign, missing and revoked grants cannot write. */
  guardInput(control: SessionControl): GuardedInput;
  guardInput(...scope: [] | [SessionControl]): GuardedInput {
    const grant = scope.length ? this.controls.lookup(scope[0]) : undefined;
    if (scope.length && (!grant || grant.revoked)) return () => ({ kind: "revoked" });
    if (!this.lifecycle.running) return () => ({ kind: "closed" });
    if (!this.inputBoundary?.revision.current) {
      this.inputBoundary = { revision: this.mirror.captureRevision() };
    }
    const boundary = this.inputBoundary;
    return (input, options?: { readonly allowUnsafe: boolean }) =>
      this.sendLocal(input, options?.allowUnsafe === true, grant, boundary);
  }

  private stale(boundary: InputBoundary): boolean {
    return boundary !== this.inputBoundary || !boundary.revision.current;
  }

  /** After confirming a refused paste, the owner may explicitly allow it. */
  sendInput(input: PasteInput, options: { readonly allowUnsafe: boolean }): HostedInputResult;
  /**
   * Send one local action in the program's current modes, even without viewers.
   * Coordinates are zero-based live cells. Calls share one pointer and logical focus.
   * No viewer is resized or credited for this input. Nothing is queued or retried.
   * Check the result before sending the next action, especially after an uncertain write.
   * @throws {RangeError} For invalid wheel coordinates or travel, as in HeadlessTerminal.encode.
   */
  sendInput(input: SessionInput): HostedInputResult;
  sendInput(input: SessionInput, options?: { readonly allowUnsafe: boolean }): ControlledInputResult {
    return this.sendLocal(input, options?.allowUnsafe === true);
  }

  private sendLocal(input: SessionInput, allowUnsafe: boolean, grant?: Control): ControlledInputResult;
  private sendLocal(input: SessionInput, allowUnsafe: boolean, grant: Control | undefined, boundary: InputBoundary): GuardedInputResult;
  private sendLocal(input: SessionInput, allowUnsafe: boolean, grant?: Control, boundary?: InputBoundary): GuardedInputResult {
    if (grant?.revoked) return { kind: "revoked" };
    if (!this.lifecycle.running) return { kind: "closed" };
    if (boundary && this.stale(boundary)) return { kind: "stale" };
    if (this.callbackDepth) return { kind: "busy" };
    return this.callback(() => {
      const bytes = input.type === "paste"
        ? this.mirror.paste(input.text, { allowUnsafe })
        : this.mirror.encode(input);
      if (bytes === null) return { kind: "refused" };
      if (!bytes.length) return { kind: "ignored" };
      try {
        return { kind: this.writeBytes(bytes, grant, boundary) };
      } catch (cause) {
        // Even resolving the adapter can throw. An uncertain attempt must
        // never leave a delayed approval available for an accidental retry.
        this.inputBoundary = undefined;
        return { kind: "uncertain", cause };
      }
    });
  }

  /** Local actions and raw mouse packets already have their exact encoding. */
  private writeBytes(bytes: Uint8Array, from?: Attachment | Control, boundary?: InputBoundary): "accepted" | "closed" | "unsupported" | "revoked" | "stale" {
    const write = this.pty.writeBytes;
    if (write) return this.writeToPty(write, bytes, from, boundary);
    const text = inputText(bytes);
    return text === undefined ? "unsupported" : this.writeToPty(this.pty.write!, text, from, boundary);
  }

  /** Viewer text and mirror replies keep using the text writer on dual adapters.
   * A byte writer gets the original reply or one UTF-8 encoding of viewer text. */
  private readonly writeText = (data: string | Uint8Array, from?: Attachment) => {
    const write = this.pty.write;
    if (write) return this.writeToPty(write, typeof data === "string" ? data : ptyString(data), from);
    return this.writeToPty(this.pty.writeBytes!, typeof data === "string" ? utf8.encode(data) : data, from);
  };

  private writable(attachment: Attachment): boolean {
    return !attachment.watch && this.clients.get(attachment.client) === attachment;
  }

  /** Resolve the writer before the last exit and control checks. A throw can follow a real
   * write, so never fall back to another writer after making the call. */
  private writeToPty<T>(write: (data: T) => void, data: T, from?: Attachment | Control, boundary?: InputBoundary): "accepted" | "closed" | "revoked" | "stale" {
    if (!this.lifecycle.running) return "closed";
    if (from && ("client" in from ? !this.writable(from) : from.revoked)) return "revoked";
    // Resolving a writer can reenter the host. Retire the decision before
    // invoking the adapter, including a write that may throw after delivery.
    if (boundary && this.stale(boundary)) return "stale";
    this.callPty(write, data);
    return "accepted";
  }

  /** No stable decision spans a write, resize or kill. An adapter may
   * reenter the host before it accepts the bytes or reports failure. */
  private callPty<Args extends unknown[]>(operation: (...args: Args) => void, ...args: Args): void {
    this.inputBoundary = undefined;
    try {
      Reflect.apply(operation, this.pty, args);
    } finally {
      this.inputBoundary = undefined;
    }
  }

  /** The decided grid — authoritative for the pty, the mirror, and all clients. */
  get geometry(): TerminalGrid {
    return { cols: this.mirror.columns, rows: this.mirror.rows };
  }

  /** Number of attached clients, watchers too. */
  get clientCount(): number {
    return this.clients.size;
  }

  /**
   * Change whose size the session has, and decide it again. Call it as well when your own policy would now answer
   * otherwise. A size of your choice, whoever watches, is `() => ({ cols: 120, rows: 40 })`.
   */
  setSizePolicy(policy: SizePolicy): void {
    if (this.lifecycle.disposed) return;
    this.policy = policy;
    this.rearbitrate();
  }

  /**
   * Change the session's colors, such as when the page turns dark. Programs hear the new ones when they ask, and one that
   * asked to be told of it (mode 2031) is told. What each client draws with is its own (`terminal.options.theme`).
   */
  setTheme(theme: ITheme): void {
    if (this.lifecycle.disposed) return;
    this.mirror.setTheme(theme);
    this.flushReplies();
  }

  /** The mirror's native storage, independent of the viewers and transport. */
  memoryUsage() { return this.mirror.memoryUsage(); }

  /** Change how much history the mirror can send on future joins and recovery. Viewers keep their own limits. */
  setMirrorScrollbackBytes(bytes: number): void {
    if (!this.lifecycle.disposed) this.mirror.setScrollbackBytes(bytes);
  }

  /**
   * Feed PTY output through the mirror and fan it out to clients. Strings are
   * UTF-8. Bytes may split a character or control sequence at any boundary.
   * The caller can reuse its buffer as soon as this method returns.
   *
   * The mirror advances before broadcast. A viewer joining inside send() already sees
   * this output in its replay, even if another viewer has yet to receive the frame.
   */
  ingest(data: string | Uint8Array): void {
    if (this.lifecycle.disposed) return;
    // A callback can reuse, transfer or grow the caller's buffer. The parser
    // and every projection of this packet must see the same bytes.
    const owned = typeof data === "string" ? data : new QueuedBytes(data);
    this.mirror.write(owned);
    this.broadcast(this.output.append(owned));
    this.flushReplies();
    this.pace();
  }

  /**
   * Attach a client with its geometry proposal, and send it the `attached`
   * frame containing the decided geometry and a serialized screen.
   *
   * The host sends the frame itself, which is what closes the
   * replay-vs-live-output interleaving window: registration and the snapshot
   * send happen in one uninterrupted step, so no `output` frame can land
   * between them.
   *
   * Pass the client's `canDeferQueries` and `cellPixels` in the last argument, or use `handle` with the whole frame.
   * A client that omits the capability keeps answering queries itself. With `viewer`, a reconnect replaces the client's
   * lost connection and learns which input the PTY adapter accepted, or that the run cannot be resumed.
   * Pass `canScopeInput` for a client that understands control revocation. Grants require this capability.
   * Pass `canReceiveBytes` only for clients that understand base64 output and VT replay.
   */
  attach(
    client: TerminalClient, viewport: TerminalGrid, watch = false, engine?: string,
    proposal: AttachProposal = {},
  ): void {
    if (this.lifecycle.disposed) return;
    const before = this.clients.get(client);
    // Only the server's client object can carry a grant. A frame can opt out of writing.
    const control = this.controls.bind(client, watch);
    if (!control) {
      this.send(client, { kind: "error", message: "This control grant is no longer valid for this session." });
      return;
    }
    const watching = control.kind === "watch";
    const canScopeInput = proposal.canScopeInput === true;
    if (control.kind === "granted" && !canScopeInput) {
      this.send(client, { kind: "error", message: "This client must support input scopes to take control." });
      return;
    }
    const canDeferQueries = proposal.canDeferQueries === true;
    if (this.lifecycle.running && this.limitLegacyInteractiveClients && !watching && !canDeferQueries) {
      // Check before registration so a refused attach cannot change the grid or an existing attachment.
      for (const [other, peer] of this.clients) {
        if (other === client || peer.watch || peer.canDeferQueries) continue;
        this.send(client, {
          kind: "error",
          message: "Another client already answers terminal queries. Upgrade this client or attach as a watcher.",
        });
        return;
      }
    }
    const connected = typeof proposal.viewer === "string" ? this.viewers.connect(proposal.viewer, client, control) : undefined;
    // The lost connection may take minutes to close. Until then it would hold the grid and get output nobody reads.
    if (connected?.replaced) this.clients.delete(connected.replaced);
    const attachment: Attachment = {
      joinedAt: Infinity,
      client, viewer: connected?.viewer ?? before?.viewer ?? this.viewers.meet(client, control), named: connected !== undefined,
      canScopeInput, canReceiveBytes: proposal.canReceiveBytes === true,
      get watch() { return watching || control.revoked; },
      canDeferQueries, engine, delivery: new Delivery(),
      viewport: { ...viewport }, cellPixels: proposal.cellPixels,
    };
    this.clients.set(client, attachment);
    // Re-arbitrate first: the replay must describe the screen at the geometry
    // the client is about to adopt, not the previous one. The newcomer is
    // excluded from the broadcast — its decided geometry rides the `attached`
    // frame below, and a `geometry` frame arriving *before* `attached` would be
    // the very out-of-order delivery this design exists to prevent.
    this.rearbitrate(client);
    if (this.clients.get(client) !== attachment) return;
    attachment.joinedAt = this.position;
    const exit = this.lifecycle.exit;
    this.show(attachment, connected?.resumeTyping === false ? null : attachment.viewer.applied);
    if (exit && this.clients.get(client) === attachment) this.send(client, exit);
    this.flushReplies();
    this.pace();
  }

  /** Send a client the terminal as it is now: the answer to its attach, and a viewer's way ahead when it fell behind. */
  private show(attachment: Attachment, inputApplied: number | null): void {
    const { client, viewer, named, watch, canScopeInput, canReceiveBytes, canDeferQueries, engine, delivery } = attachment;
    const { position } = this;
    const snapshot = engine === this.mirror.engineVersion && (canReceiveBytes || !this.output.partial) ? this.snapshot() : null;
    const frame = {
      kind: "attached" as const, sessionId: this.sessionId, geometry: this.geometry,
      ...(canDeferQueries ? { deferQueries: true } : {}),
      ...(canScopeInput ? { inputScope: watch ? { kind: "watch" as const } : viewer.inputScope } : {}),
      ...(named ? { position, inputApplied } : {}),
      ...(named && this.watchesPace ? { confirmEvery: CONFIRM_EVERY } : {}),
    };
    viewer.told = viewer.applied;
    delivery.screen(position, performance.now());
    if (snapshot !== null) this.send(client, { ...frame, snapshot: bytesToWire(snapshot) });
    else if (canReceiveBytes) this.send(client, { ...frame, replay: bytesToWire(this.serializeBytes()), encoding: "base64" });
    else this.send(client, { ...frame, replay: this.serialize() });
  }

  /**
   * The mirror's snapshot (`HeadlessTerminal.snapshot`), or null while it cannot make one: a write left an escape
   * sequence unfinished that is longer than the mirror keeps. The client then gets the replay.
   */
  private snapshot(): Uint8Array | null {
    try {
      return this.mirror.snapshot();
    } catch {
      return null;
    }
  }

  /** Detach a client and re-arbitrate (its proposal no longer constrains). */
  detach(client: TerminalClient): void {
    if (!this.clients.delete(client)) return;
    this.rearbitrate();
    this.pace();
  }

  /**
   * Handle a client frame. `viewport` is a proposal that may or may not become
   * the decision, unless it comes from a watcher. `input` and `kill` take
   * effect only from an attached client that is not a watcher; from any other
   * they are dropped (rule 5). A throw from a numbered PTY write propagates to
   * the caller. Close that connection so its viewer can reconnect and discard
   * uncertain typing. Never retry the failed frame directly.
   */
  handle(client: TerminalClient, frame: TerminalClientFrame): void {
    if (!this.lifecycle.accepts(frame.kind)) return;
    switch (frame.kind) {
      case "attach":
        this.attach(client, frame.viewport, frame.watch === true, frame.engine, frame);
        return;
      case "viewport": {
        const attached = this.clients.get(client);
        if (!attached || attached.watch) return; // proposals from detached clients and watchers never count
        attached.viewport = { ...frame.viewport };
        attached.cellPixels = frame.cellPixels ?? attached.cellPixels;
        this.viewers.use(attached.viewer);
        this.rearbitrate();
        return;
      }
      case "input": {
        const attached = this.clients.get(client);
        if (!attached || attached.watch) return;
        if (frame.binary) {
          // eslint-disable-next-line no-control-regex -- Binary mouse data represents one byte per code unit, including NUL.
          if (frame.seq !== undefined || typeof frame.data !== "string" || /[^\x00-\xff]/.test(frame.data)) return;
          const bytes = Uint8Array.from(frame.data, c => c.charCodeAt(0));
          if (this.callback(() => this.writeBytes(bytes, attached)) === "unsupported") {
            this.send(client, { kind: "error", message: "Legacy mouse coordinates require a PTY with writeBytes." });
          }
          return;
        }
        if (attached.named && frame.seq !== undefined) {
          this.writeNumbered(attached, frame.seq, frame.data);
          return;
        }
        // Older clients don't number their typing. Their mouse, focus and replies start with an escape.
        if ((frame.seq !== undefined || !frame.data.startsWith("\x1b")) && this.viewers.use(attached.viewer)) this.rearbitrate();
        if (this.lifecycle.running && this.writable(attached)) this.callback(() => this.writeText(frame.data, attached));
        return;
      }
      case "applied": {
        const attached = this.clients.get(client);
        if (!attached?.named) return;
        if (attached.viewer.typing === "reset" && frame.position >= attached.joinedAt) attached.viewer.typing = "ready";
        attached.viewer.confirms = true;
        attached.delivery.confirm(frame.position);
        if (attached.delivery.canSkip) this.skipAhead(attached);
        this.pace();
        return;
      }
      case "kill": {
        const attached = this.clients.get(client);
        if (!attached || attached.watch) return;
        this.callback(() => {
          const kill = this.pty.kill;
          if (this.lifecycle.running && this.writable(attached)) this.callPty(kill);
        });
        return;
      }
    }
  }

  /**
   * Serialize the current terminal as a self-contained sequence: the mirror's
   * {@link HeadlessTerminal.replay}. It starts with `RIS` (`ESC c`), so the
   * client's engine starts from a known state whatever it had before (the
   * property a raw scrollback slice can never offer), and it carries the modes
   * and the cursor as well as the cells, so a client attaching to an idle
   * full-screen program sees the cursor where and as the program left it.
   * Text omits a partial UTF-8 character. Use {@link serializeBytes} to
   * continue with the next raw chunk from the PTY.
   */
  serialize(): string {
    return this.mirror.replay();
  }

  /** A VT replay including an unfinished UTF-8 character. Continue it with the next process bytes. */
  serializeBytes(): Uint8Array {
    return this.mirror.replayBytes();
  }

  /**
   * Report EOF after the final PTY read. This closes ingestion independently
   * of process exit and viewer delivery. Further ingestion throws.
   */
  endOutput(): void {
    if (!this.lifecycle.disposed) this.mirror.endOutput();
  }

  /** Notify clients that the process exited. Ingest any trailing bytes before calling endOutput. */
  notifyExit(code: number | null): void {
    const exit = this.lifecycle.end(code);
    if (!exit) return;
    clearTimeout(this.patience);
    this.replies.close();
    this.mirror.endProgram();
    this.broadcast(exit);
  }

  /** Release the mirror engine. Does not kill the pty (the app owns lifetime). */
  dispose(): void {
    if (this.lifecycle.disposed) return;
    const running = this.lifecycle.running;
    this.lifecycle.dispose();
    this.replies.close();
    clearTimeout(this.patience);
    this.clients.clear();
    // A live PTY belongs to the app and must not be left paused on disposal.
    try {
      if (running && this.paused) this.pty.resume?.();
    } finally {
      this.mirror.dispose();
    }
  }

  /**
   * Recompute the decision from the proposals of the attached clients that are
   * not watchers and, if it changed,
   * write it to the pty (sole writer), the mirror engine, and every client.
   *
   * The client broadcast goes through the same ordered channel as `output`, so
   * each client applies the resize in the right position relative to the bytes
   * around it.
   *
   * @param exclude A client that must not receive the broadcast because it is
   *   mid-attach and will learn the decision from its `attached` frame.
   */
  private rearbitrate(exclude?: TerminalClient): void {
    if (!this.lifecycle.running) return;
    const active = [...this.clients.values()].filter((client) => !client.watch);
    // Old clients send answers and keystrokes in identical input frames. Let them answer until the last one leaves.
    this.replies.enabled = active.every((client) => client.canDeferQueries);
    // A proposal comes from another machine. One that is no terminal's size does not count, so it cannot stop the others.
    const proposing = active.filter(({ viewport }) => isTerminalSize(viewport.cols, viewport.rows))
      .sort((a, b) => a.viewer.used - b.viewer.used);
    // A custom policy can hand off control and cause a newer decision before it returns.
    const turn = ++this.sizeDecision;
    const decision = this.callback(() => decideSize(proposing, this.policy));
    if (!decision || turn !== this.sizeDecision || !this.lifecycle.running) return;

    const decided = decision.grid;
    const before = this.mirror.cellPixels;
    const cell = decision.cell ?? before;
    const changed = !gridEquals(decided, this.geometry);
    if (!changed && cell.width === before.width && cell.height === before.height) return;
    // The mirror first: a pty that answers a resize at once writes for the new size.
    this.mirror.resize(decided.cols, decided.rows, cell);
    if (changed) this.callback(() => this.callPty(this.pty.resize, decided));
    // Exit inside resize closes the PTY, but the mirror already has the new
    // grid. Viewers still need it for the last screen and any trailing output.
    if (changed && !this.lifecycle.disposed) this.broadcast({ kind: "geometry", geometry: this.geometry }, exclude);
    // During attach even a synchronous response to a size report must follow the newcomer's attached frame.
    if (!exclude) this.flushReplies();
  }

  /**
   * A resize or synchronous echo can bring another key, even from a new
   * connection of the same viewer. Queue only reentrant input. If the first
   * write fails, the rest of the run must never reach the PTY on its own.
   */
  private writeNumbered(attachment: Attachment, seq: number, data: string): void {
    const { viewer } = attachment;
    if (viewer.typing === "blocked") return;
    if (viewer.writing) {
      (viewer.deferred ??= []).push(() => this.writeNext(attachment, seq, data));
      return;
    }
    viewer.writing = true;
    try {
      this.writeNext(attachment, seq, data);
      if (viewer.deferred) for (const next of viewer.deferred) next();
    } finally {
      viewer.deferred = undefined;
      viewer.writing = false;
    }
  }

  private writeNext(attachment: Attachment, seq: number, data: string): void {
    const { viewer, client } = attachment;
    if (!this.lifecycle.running || !this.writable(attachment)) return;
    if (seq !== viewer.applied + 1) {
      if (seq > viewer.applied) this.send(client, { kind: "error", message: "Some input did not arrive. Reconnect to continue typing." });
      return;
    }
    // Resize before sending the key. A size decision may itself end the
    // process or replace this connection while delivering the new grid.
    if (this.viewers.use(viewer)) this.rearbitrate();
    if (!this.lifecycle.running || !this.writable(attachment)) return;
    try {
      if (this.callback(() => this.writeText(data, attachment)) !== "accepted") return;
    } catch (error) {
      // A throw before accepting input is indistinguishable from a throw after
      // accepting it. Neither replaying it nor sending the suffix is safe.
      viewer.typing = "blocked";
      if (this.clients.get(viewer.client)?.viewer === viewer) {
        this.send(viewer.client, { kind: "error", message: "The PTY may have received only part of your input. Reconnect before typing again." });
      }
      throw error;
    }
    viewer.applied = seq;
    viewer.typing = "ready";
  }

  /** An adapter or client can call back into the host synchronously. A local action
   * cannot overtake the write, resize or query response that triggered the callback. */
  private callback<T>(operation: () => T): T {
    this.callbackDepth++;
    try { return operation(); }
    finally { this.callbackDepth--; }
  }

  /** A failed transport loses only its own attachment. Defer geometry changes until every
   * surviving viewer has received the frame that caused the failure. */
  private send(client: TerminalClient, frame: TerminalServerFrame): void {
    const attached = this.clients.get(client);
    try {
      this.callback(() => client.send(frame));
    } catch (error) {
      if (attached && this.clients.get(client) === attached) {
        if (!this.broadcasting) this.detach(client);
        else {
          this.clients.delete(client);
          this.lostClient = true;
        }
      }
      const report = this.onClientError;
      if (report) queueMicrotask(() => report(client, error));
    }
  }

  private flushReplies(): void {
    if (!this.broadcasting && this.lifecycle.running) this.callback(() => this.replies.flush(this.writeText));
  }

  /** Only reentrant deliveries need queue entries. A viewer can end the process while
   * receiving output. Its peers must still receive that output before the exit. */
  private broadcast(frame: Update, exclude?: TerminalClient): void {
    const position = ++this.position;
    if (this.broadcasting) {
      this.queued.push({ position, frame, exclude });
      return;
    }
    this.broadcasting = true;
    try {
      this.deliver(position, frame, exclude);
      for (const next of this.queued) this.deliver(next.position, next.frame, next.exclude);
    } finally {
      this.queued.length = 0;
      this.broadcasting = false;
    }
    if (this.lostClient) {
      this.lostClient = false;
      this.rearbitrate(exclude);
      this.pace();
    }
  }

  private deliver(position: number, update: Update, exclude?: TerminalClient): void {
    // Each immutable representation is shared across viewers of that kind.
    const projected = update instanceof ProcessOutput;
    if (!projected) {
      if (update.kind === "geometry") Object.freeze(update.geometry);
      Object.freeze(update);
    }
    let numbered: Broadcast | undefined;
    let numberedBytes: Broadcast | undefined;
    const now = performance.now();
    for (const [client, attachment] of this.clients) {
      if (client === exclude || attachment.joinedAt >= position) continue;
      const { named, viewer, delivery, canReceiveBytes } = attachment;
      if (named && this.isBehind(attachment, now)) {
        if (!projected && update.kind === "exit") attachment.missedExit = update;
        continue;
      }
      const frame = projected ? update.frame(canReceiveBytes) : update;
      if (!named) {
        this.send(client, frame);
        continue;
      }
      if (frame.kind === "output") delivery.output(position, frame.data.length, now);
      if (viewer.told === viewer.applied) {
        if (canReceiveBytes && projected) this.send(client, numberedBytes ??= Object.freeze({ ...frame, position }));
        else this.send(client, numbered ??= Object.freeze({ ...frame, position }));
      } else {
        viewer.told = viewer.applied;
        this.send(client, Object.freeze({ ...frame, position, inputApplied: viewer.applied }));
      }
    }
  }

  /** Whether anything here depends on what the viewers confirm. */
  private get watchesPace(): boolean {
    return this.maxLagMs !== Infinity || this.pty.pause !== undefined;
  }

  /** A viewer that never confirmed anything is an older client, which gets everything. */
  private isBehind({ viewer, delivery }: Attachment, now: number): boolean {
    return viewer.confirms && delivery.judge(now, this.maxLagMs);
  }

  /** Everything sent has arrived at a viewer that was too far behind. It goes on from here. */
  private skipAhead(attachment: Attachment): void {
    this.show(attachment, attachment.viewer.applied);
    // Without a number: the screen has the last one, and this frame is for one viewer only.
    if (attachment.missedExit && this.clients.get(attachment.client) === attachment) this.send(attachment.client, attachment.missedExit);
    attachment.missedExit = undefined;
  }

  /**
   * Let the program wait while every viewer has enough to do, if the pty can. One that keeps up is reason enough to go on,
   * and so is a viewer whose pace is unknown. One that is too far behind is no reason to wait.
   */
  private pace(): void {
    const { pty } = this;
    if (!this.lifecycle.running || !pty.pause || !pty.resume) return;
    clearTimeout(this.patience);
    const reading = [...this.clients.values()].filter(({ delivery }) => !delivery.behind);
    const wait = reading.length > 0 && reading.every(({ viewer, delivery }) => viewer.confirms && delivery.isFull(this.paused));
    if (wait && this.maxLagMs !== Infinity) {
      // Nothing is sent while the program waits, so only a timer can tell that a viewer has gone.
      this.patience = setTimeout(() => {
        const now = performance.now();
        for (const attachment of this.clients.values()) this.isBehind(attachment, now);
        this.pace();
      }, this.maxLagMs);
    }
    if (wait === this.paused) return;
    this.paused = wait;
    this.callback(() => wait ? pty.pause!() : pty.resume!());
  }
}
