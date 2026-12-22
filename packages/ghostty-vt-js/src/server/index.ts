/**
 * Terminal session host — the PTY-side endpoint of the session protocol.
 *
 * ## What this owns (the geometry-authority design)
 *
 * - **Geometry authority.** It is the *only* writer of the pty's size. Clients
 *   send proposals; this class arbitrates them under a {@link GeometryPolicy}
 *   and pushes the decision to the pty and to every attached client
 *   (Decision 1, tmux model).
 * - **A mirror engine.** Every byte the pty emits is also fed to a headless VT
 *   engine, so the host knows the *current screen*, not just a byte log.
 * - **The terminal as a value.** On attach, a client that runs the host's
 *   libghostty-vt version gets the mirror's snapshot, its complete state
 *   (ADR-032 decision 4); any other gets the screen serialized to a
 *   self-contained escape sequence (Decision 4 of ADR-027). Neither replays a
 *   raw scrollback slice, which can start mid-sequence and carries none of the
 *   state its discarded prefix established.
 * - **Send ordering.** The host performs the sends, so the `attached` frame
 *   cannot be overtaken by live output — the interleaving window is closed by
 *   construction rather than by a lock.
 *
 * ## What this deliberately does NOT own
 *
 * Session *policy* stays with the application: the session registry, spawn
 * command/cwd resolution, scope keys, retention, capacity limits, auth. This
 * class takes an already-spawned {@link PtyHandle} so it stays runtime-agnostic
 * (Bun, node-pty, ssh, a test double) and product-agnostic.
 */

import {
  arbitrateGeometry,
  gridEquals,
  snapshotToWire,
  type GeometryPolicy,
  type QueryProposal,
  type TerminalClientFrame,
  type TerminalGrid,
  type TerminalServerFrame,
} from "../protocol/index.ts";
import { isTerminalSize } from "../domain/size.ts";
import type { ITheme } from "../domain/theme.ts";
import { loadEngine, type Engine } from "../headless/engine.ts";
import type { HeadlessTerminal } from "../headless/terminal.ts";
import { QueryReplies } from "./queries.ts";
import { Viewers, type Viewer } from "./viewers.ts";

/** The pty this host drives. Implemented by the app (Bun, node-pty, ssh, …). */
export interface PtyHandle {
  /** Write client input or a mirror reply to the pty. */
  write(data: string): void;
  /** Apply a new `winsize`. Called ONLY by this host (single writer). */
  resize(size: TerminalGrid): void;
  /** Terminate the process. */
  kill(): void;
}

/** An attached client. `send` must deliver frames in call order. */
export interface TerminalClient {
  send(frame: TerminalServerFrame): void;
}

export interface TerminalSessionHostOptions {
  sessionId: string;
  pty: PtyHandle;
  /**
   * The pty's size at spawn. Pass the same value here to keep the mirror in sync. Under `manual` the grid stays
   * at this size. Other policies adopt the first interactive client's proposal.
   */
  initialGeometry: TerminalGrid;
  /** Arbitration policy across attached clients. Default `latest`. */
  policy?: GeometryPolicy;
  /** Mirror history target in physical rows, subject to whole-page eviction. Default 0 disables history. */
  mirrorScrollback?: number;
  /** How the mirror measures text: the clients' `graphemeWidthMethod`. Default `unicode`, as theirs. */
  graphemeWidthMethod?: "unicode" | "legacy";
  /** Session colors for OSC color queries and CSI ? 996 n. Defaults to the browser terminal's theme. */
  theme?: ITheme;
  /**
   * Allow at most one interactive client that cannot defer query replies. A second receives an error frame
   * and the session stays unchanged. Watchers never count. Default false for older clients.
   */
  limitLegacyInteractiveClients?: boolean;
  /** The engine to make the mirror from (`loadEngine`), for a server bundled without this package's files. */
  engine?: Engine;
}

/** An attached client: its latest proposal, whether its first attach made it a watcher, and who it says it is. */
interface Attachment extends QueryProposal {
  readonly viewport: TerminalGrid;
  readonly watch: boolean;
  readonly viewer: Viewer | undefined;
}

export class TerminalSessionHost {
  readonly sessionId: string;
  private readonly pty: PtyHandle;
  private readonly policy: GeometryPolicy;
  private readonly limitLegacyInteractiveClients: boolean;
  private readonly mirror: HeadlessTerminal;
  private readonly replies = new QueryReplies();
  /** Attached clients, in attach order. */
  private readonly clients = new Map<TerminalClient, Attachment>();
  private readonly viewers = new Viewers();
  /** The number of the last frame sent to every client. */
  private position = 0;
  private disposed = false;

  private constructor(opts: TerminalSessionHostOptions, mirror: HeadlessTerminal) {
    this.sessionId = opts.sessionId;
    this.pty = opts.pty;
    this.policy = opts.policy ?? "latest";
    this.limitLegacyInteractiveClients = opts.limitLegacyInteractiveClients ?? false;
    this.mirror = mirror;
    mirror.onReply((bytes) => this.replies.add(bytes));
  }

  /** Create a host and its mirror engine. */
  static async create(opts: TerminalSessionHostOptions): Promise<TerminalSessionHost> {
    const engine = opts.engine ?? await loadEngine();
    return new TerminalSessionHost(opts, engine.createTerminal({
      columns: opts.initialGeometry.cols,
      rows: opts.initialGeometry.rows,
      scrollback: opts.mirrorScrollback ?? 0,
      graphemeWidthMethod: opts.graphemeWidthMethod,
      theme: opts.theme ?? {},
    }));
  }

  /** The decided grid — authoritative for the pty, the mirror, and all clients. */
  get geometry(): TerminalGrid {
    return { cols: this.mirror.columns, rows: this.mirror.rows };
  }

  /** Number of attached clients (arbitration degrades to `smallest` above 1). */
  get clientCount(): number {
    return this.clients.size;
  }

  /**
   * Feed pty output through the mirror engine and fan it out to clients.
   *
   * Ordering: the mirror is updated *before* the broadcast, so a client that
   * attaches during this call (impossible today — single-threaded — but true of
   * any future async transport) can never receive a replay that lags the bytes
   * its peers already have.
   */
  ingest(data: string): void {
    if (this.disposed) return;
    this.mirror.write(data);
    this.broadcast({ kind: "output", data });
    this.replies.flush(this.pty);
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
   * lost connection and learns how much of its typing arrived.
   */
  attach(client: TerminalClient, viewport: TerminalGrid, watch = false, engine?: string, proposal: QueryProposal & { readonly viewer?: string } = {}): void {
    if (this.disposed) return;
    // Whether a client watches is its first attach's: attaching again cannot make a watcher type (rule 5).
    const watching = this.clients.get(client)?.watch ?? watch;
    const canDeferQueries = proposal.canDeferQueries === true;
    if (this.limitLegacyInteractiveClients && !watching && !canDeferQueries) {
      // Check before registration so a refused attach cannot change the grid or an existing attachment.
      for (const [other, peer] of this.clients) {
        if (other === client || peer.watch || peer.canDeferQueries) continue;
        client.send({
          kind: "error",
          message: "Another client already answers terminal queries. Upgrade this client or attach as a watcher.",
        });
        return;
      }
    }
    const connected = typeof proposal.viewer === "string" ? this.viewers.connect(proposal.viewer, client) : undefined;
    // The lost connection may take minutes to close. Until then it would hold the grid and get output nobody reads.
    if (connected?.replaced) this.clients.delete(connected.replaced);
    this.clients.set(client, {
      viewport: { ...viewport }, watch: watching, canDeferQueries, cellPixels: proposal.cellPixels, viewer: connected?.viewer,
    });
    // Re-arbitrate first: the replay must describe the screen at the geometry
    // the client is about to adopt, not the previous one. The newcomer is
    // excluded from the broadcast — its decided geometry rides the `attached`
    // frame below, and a `geometry` frame arriving *before* `attached` would be
    // the very out-of-order delivery this design exists to prevent.
    this.rearbitrate(client);
    const snapshot = engine === this.mirror.engineVersion ? this.snapshot() : null;
    const frame = {
      kind: "attached" as const, sessionId: this.sessionId, geometry: this.geometry,
      ...(canDeferQueries ? { deferQueries: true } : {}),
      ...(connected ? { position: this.position, inputApplied: connected.known ? connected.viewer.applied : null } : {}),
    };
    if (connected) connected.viewer.told = connected.viewer.applied;
    client.send(snapshot === null ? { ...frame, replay: this.serialize() } : { ...frame, snapshot: snapshotToWire(snapshot) });
    this.replies.flush(this.pty);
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
  }

  /**
   * Handle a client frame. `viewport` is a proposal that may or may not become
   * the decision, unless it comes from a watcher. `input` and `kill` take
   * effect only from an attached client that is not a watcher; from any other
   * they are dropped (rule 5).
   */
  handle(client: TerminalClient, frame: TerminalClientFrame): void {
    if (this.disposed) return;
    switch (frame.kind) {
      case "attach":
        this.attach(client, frame.viewport, frame.watch === true, frame.engine, frame);
        return;
      case "viewport": {
        const attached = this.clients.get(client);
        if (!attached || attached.watch) return; // proposals from detached clients and watchers never count
        this.clients.set(client, {
          ...attached, viewport: { ...frame.viewport }, cellPixels: frame.cellPixels ?? attached.cellPixels,
        });
        this.rearbitrate();
        return;
      }
      case "input":
        if (this.mayAct(client) && this.isNext(client, frame.seq)) this.pty.write(frame.data);
        return;
      case "kill":
        if (this.mayAct(client)) this.pty.kill();
        return;
    }
  }

  /**
   * Serialize the current terminal as a self-contained sequence: the mirror's
   * {@link HeadlessTerminal.replay}. It starts with `RIS` (`ESC c`), so the
   * client's engine starts from a known state whatever it had before (the
   * property a raw scrollback slice can never offer), and it carries the modes
   * and the cursor as well as the cells, so a client attaching to an idle
   * full-screen program sees the cursor where and as the program left it.
   */
  serialize(): string {
    return this.mirror.replay();
  }

  /** Notify clients that the process exited. */
  notifyExit(code: number | null): void {
    this.broadcast({ kind: "exit", code });
  }

  /** Release the mirror engine. Does not kill the pty (the app owns lifetime). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clients.clear();
    this.mirror.dispose();
  }

  /** Whether `client`'s input and kill reach the pty: it is attached, and not a watcher. */
  private mayAct(client: TerminalClient): boolean {
    const attached = this.clients.get(client);
    return attached !== undefined && !attached.watch;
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
    const active = [...this.clients.values()].filter((client) => !client.watch);
    // Old clients send answers and keystrokes in identical input frames. Let them answer until the last one leaves.
    this.replies.enabled = active.every((client) => client.canDeferQueries);
    // A proposal comes from another machine. One that is no terminal's size does not count, so it cannot stop the others.
    const proposing = active.filter(({ viewport }) => isTerminalSize(viewport.cols, viewport.rows));
    const decided = arbitrateGeometry(proposing.map((client) => client.viewport), this.policy);
    if (!decided) return;

    // Prefer a client whose proposal won. When independent minima/maxima combine grids, use the column winner.
    const owner = proposing.find((client) => gridEquals(client.viewport, decided))
      ?? proposing.find((client) => client.viewport.cols === decided.cols);
    const before = this.mirror.cellPixels;
    const cell = owner?.cellPixels ?? before;
    const changed = !gridEquals(decided, this.geometry);
    if (!changed && cell.width === before.width && cell.height === before.height) return;
    // The mirror first: a pty that answers a resize at once writes for the new size.
    this.mirror.resize(decided.cols, decided.rows, cell);
    if (changed) this.pty.resize(decided);
    if (changed) this.broadcast({ kind: "geometry", geometry: this.geometry }, exclude);
    // During attach even a synchronous response to a size report must follow the newcomer's attached frame.
    if (!exclude) this.replies.flush(this.pty);
  }

  /**
   * Whether typing with this number is the viewer's next, and note it if so. An earlier number has reached the program
   * already. A later one means the application dropped a frame, and typing with a hole in it must not run.
   */
  private isNext(client: TerminalClient, seq: number | undefined): boolean {
    const viewer = this.clients.get(client)?.viewer;
    if (!viewer || seq === undefined) return true;
    if (seq === viewer.applied + 1) {
      viewer.applied = seq;
      return true;
    }
    if (seq > viewer.applied) client.send({ kind: "error", message: "Some input did not arrive. Reconnect to continue typing." });
    return false;
  }

  private broadcast(frame: Exclude<TerminalServerFrame, { kind: "attached" | "error" }>, exclude?: TerminalClient): void {
    this.position += 1;
    const numbered = { ...frame, position: this.position };
    for (const [client, { viewer }] of this.clients) {
      if (client === exclude) continue;
      if (!viewer) {
        client.send(frame);
      } else if (viewer.told === viewer.applied) {
        client.send(numbered);
      } else {
        viewer.told = viewer.applied;
        client.send({ ...numbered, inputApplied: viewer.applied });
      }
    }
  }
}
