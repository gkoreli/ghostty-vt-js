/**
 * A viewer's end of a session, from the first connection to the last, apart from the socket that carries it.
 *
 * A socket is a poor place to keep a session's rules. It drops what is sent before it opens and after it dies, says
 * nothing about it, and may look open long after the network is gone. The viewer outlives its sockets and knows what it
 * sent, what arrived and what is missing:
 *
 * - **Typing** arrives whole and once, or the application is told ({@link TypedInput}).
 * - **Everything else a person or the terminal sends** (the mouse, focus, answers to the program) belongs to the moment.
 *   Without a session to receive it, it is dropped.
 * - **The size** is a proposal, so only the newest counts. It goes once the host can hear it.
 * - **The session's frames** are numbered. A missing one means the screen is wrong, and a new attach puts it right.
 * - **The terminal** can be slower than the session. The viewer says how far it is, and the host skips ahead for one that
 *   is too far behind.
 */

import { TypedInput, type Typed } from './typed-input.ts';
import type { CellPixels, TerminalClientFrame, TerminalGrid, TerminalServerFrame } from './index.ts';

/** What a connection tells the host of its terminal when it attaches: the `attach` frame without what the viewer adds. */
export type AttachRequest = Omit<Extract<TerminalClientFrame, { kind: 'attach' }>, 'kind' | 'sessionId' | 'watch' | 'viewer'>;

/** Where input comes from, as `Terminal.onPtyData` says it. What a program types for a person is `keyboard` or `paste`. */
export type ViewerInputSource = 'keyboard' | 'paste' | 'mouse' | 'focus' | 'reply';

export interface SessionViewerOptions {
  /** The session to view. Typing is meant for one session, so another one needs another viewer. */
  readonly sessionId: string;
  /** See the session and never act (the protocol's rule 5): {@link SessionViewer.input} and `propose` do nothing. Default false. */
  readonly watch?: boolean;
  /**
   * Something typed did not reach the program and never will, or an older host cannot say whether it did. Called once per
   * loss, inside the {@link ViewerConnection.receive} of an `attached` frame, so before its screen is shown.
   */
  readonly onTypingLost: () => void;
  /** The time in ms, for tests. Default `Date.now`. */
  readonly now?: () => number;
}

/**
 * One connection of a {@link SessionViewer}. It ends with `detach()`, when it misses a frame, and when the viewer makes
 * another. From then on it does nothing, so the late events of an old socket are harmless.
 */
export interface ViewerConnection {
  /** Attach to the session. Call it when the connection can carry frames, such as in a socket's `onopen`. */
  attach(request: AttachRequest): void;
  /**
   * Take note of a frame from the host. Apply it to the terminal only if this returns true. False means that frames before
   * it are missing, or that this connection has ended: close its socket, and connect again for the right screen.
   */
  receive(frame: TerminalServerFrame): boolean;
  /**
   * The terminal has applied a frame that `receive` let through, such as in the callback of `Terminal.write`. Call it for
   * every frame, in order. The host then knows a viewer that can't keep up, and skips ahead for it. Without it the host
   * keeps sending, and everything waits its turn.
   */
  applied(frame: TerminalServerFrame): void;
  /** The connection is gone, or you give it up. It does not close your socket. */
  detach(): void;
}

/** What the viewer knows of the connection it uses now. */
interface Link {
  readonly send: (frame: TerminalClientFrame) => void;
  attached: boolean;
  /** Whether this host confirms typing. An older one does not. */
  confirms: boolean;
  /** The number of the session's last frame. Undefined before the host's answer, and with an older host, which numbers none. */
  position: number | undefined;
  /** How much output the host wants confirmed at once. Undefined when it asked for nothing. */
  confirmEvery: number | undefined;
  /** Output applied since the last confirmation. */
  unconfirmed: number;
  /** The newest size measured since the attach request, until the host can hear it. */
  proposal: Extract<TerminalClientFrame, { kind: 'viewport' }> | null;
}

/**
 * A client of one session, for as long as someone looks at it. Make one per terminal, and call {@link connect} for each
 * socket. `<GhosttyTerminal>` is built on it. It needs no React, DOM or WebSocket itself.
 */
export class SessionViewer {
  /** The same on every connection, so the host knows a reconnect from another viewer. */
  private readonly id = newViewerId();
  private readonly sessionId: string;
  private readonly watch: boolean;
  private readonly onTypingLost: () => void;
  private readonly typed: TypedInput;
  private link: Link | null = null;
  private attachedBefore = false;

  constructor({ sessionId, watch = false, onTypingLost, now = Date.now }: SessionViewerOptions) {
    this.sessionId = sessionId;
    this.watch = watch;
    this.onTypingLost = onTypingLost;
    this.typed = new TypedInput(now);
  }

  /**
   * Use a new connection, in place of the last one. `send` carries a frame to the host, from `attach` on. It must return
   * before the host's answer goes to `receive`, which every socket does.
   */
  connect(send: (frame: TerminalClientFrame) => void): ViewerConnection {
    const link: Link = {
      send, attached: false, confirms: false, position: undefined, confirmEvery: undefined, unconfirmed: 0, proposal: null,
    };
    this.link = link;
    return {
      attach: (request) => { if (this.link === link) this.attach(link, request); },
      receive: (frame) => this.link === link && this.receive(link, frame),
      applied: (frame) => { if (this.link === link) this.applied(link, frame); },
      detach: () => { if (this.link === link) this.link = null; },
    };
  }

  /**
   * Something the terminal sends to the program. Call it for everything `Terminal.onPtyData` reports, connected or not:
   * typing is kept until it can go, and the rest is dropped.
   */
  input(data: string, source: ViewerInputSource, binary?: true): void {
    if (this.watch) return;
    const { link } = this;
    if (source === 'keyboard' || source === 'paste') {
      const typed = this.typed.add(data);
      if (typed && link?.attached) this.sendTyped(link, typed);
    } else if (link?.attached) {
      link.send(binary && source === 'mouse' ? { kind: 'input', data, binary } : { kind: 'input', data });
    }
  }

  /** The terminal's box can hold another grid (`Terminal.onProposal`). Before an attach the request carries the size. */
  propose(viewport: TerminalGrid, cellPixels?: CellPixels): void {
    const { link } = this;
    if (!link || this.watch) return;
    link.proposal = { kind: 'viewport', viewport, ...(cellPixels ? { cellPixels } : {}) };
    if (link.attached) this.sendProposal(link);
  }

  private attach(link: Link, request: AttachRequest): void {
    link.attached = false;
    link.proposal = null;
    link.send({ kind: 'attach', sessionId: this.sessionId, ...request, ...(this.watch ? { watch: true } : {}), viewer: this.id });
  }

  private receive(link: Link, frame: TerminalServerFrame): boolean {
    if (frame.kind === 'error') return true;
    if (frame.kind === 'attached') {
      link.position = frame.position;
      link.confirmEvery = frame.confirmEvery;
      // On a connection that is attached already it is a newer screen, and what is typed goes on as before.
      if (link.attached && typeof frame.inputApplied === 'number') this.typed.confirm(frame.inputApplied);
      else this.welcome(link, frame.inputApplied);
      return true;
    }
    if (frame.position !== undefined) {
      // The host numbers frames only for a client it has attached. One without a predecessor means that its answer, or
      // what came between, was lost.
      if (link.position === undefined || frame.position !== link.position + 1) {
        this.link = null;
        return false;
      }
      link.position = frame.position;
    }
    if (frame.inputApplied !== undefined) this.typed.confirm(frame.inputApplied);
    return true;
  }

  /** The host counts the same units in the same frames, so it knows which ones this confirms (the protocol's rule 7). */
  private applied(link: Link, frame: TerminalServerFrame): void {
    if (link.confirmEvery === undefined || frame.kind === 'error' || frame.position === undefined) return;
    if (frame.kind === 'output') link.unconfirmed += frame.data.length;
    if (frame.kind !== 'attached' && link.unconfirmed < link.confirmEvery) return;
    link.unconfirmed = 0;
    link.send({ kind: 'applied', position: frame.position });
  }

  /** The host has attached this viewer. `applied` is null when it had not met it, and undefined from an older host. */
  private welcome(link: Link, applied: number | null | undefined): void {
    link.attached = true;
    link.confirms = applied !== undefined;
    this.sendProposal(link);

    // The first attach takes what was typed while connecting. Later, a host that does not know this viewer runs another
    // session than the one the typing was meant for, and an older host cannot tell.
    let lost: boolean;
    if (typeof applied === 'number' || !this.attachedBefore) {
      const waiting = this.typed.resume(applied ?? 0);
      waiting?.forEach((typed) => this.sendTyped(link, typed));
      lost = waiting === null;
    } else {
      lost = this.typed.restart(0);
    }
    this.attachedBefore = true;
    if (lost) this.onTypingLost();
  }

  private sendProposal(link: Link): void {
    const { proposal } = link;
    link.proposal = null;
    if (proposal) link.send(proposal);
  }

  /** An older host confirms nothing, so what it was sent counts as arrived: sending it twice would be worse. */
  private sendTyped(link: Link, { seq, data }: Typed): void {
    if (link.confirms) {
      link.send({ kind: 'input', data, seq });
    } else {
      link.send({ kind: 'input', data });
      this.typed.confirm(seq);
    }
  }
}

/** Random, and not `crypto.randomUUID`, which a page served over plain HTTP does not have. */
function newViewerId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join('-');
}
