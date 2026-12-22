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
 */

import { TypedInput, type Typed } from './typed-input.ts';
import type { CellPixels, TerminalClientFrame, TerminalGrid, TerminalServerFrame } from './index.ts';

/** An attach frame as the caller makes it: the viewer adds who it is. */
export type AttachRequest = Omit<Extract<TerminalClientFrame, { kind: 'attach' }>, 'kind' | 'viewer'>;

export interface SessionViewerOptions {
  /** Send a frame on the current connection. Called only between {@link SessionViewer.attach} and {@link SessionViewer.disconnected}. */
  readonly send: (frame: TerminalClientFrame) => void;
  /** Something typed did not reach the program and never will. Once per loss. */
  readonly onTypingLost: () => void;
  readonly now?: () => number;
}

export class SessionViewer {
  /** The same on every connection, so the host knows a reconnect from another viewer. */
  private readonly id = newViewerId();
  private readonly send: (frame: TerminalClientFrame) => void;
  private readonly onTypingLost: () => void;
  private readonly typed: TypedInput;
  private state: 'away' | 'attaching' | 'attached' = 'away';
  private attachedBefore = false;
  /** Whether this host confirms typing. An older one does not. */
  private confirms = false;
  /** The number of the session's last frame. Undefined with an older host, which numbers none. */
  private position: number | undefined;
  private proposal: { readonly viewport: TerminalGrid; readonly cellPixels: CellPixels } | null = null;

  constructor({ send, onTypingLost, now = Date.now }: SessionViewerOptions) {
    this.send = send;
    this.onTypingLost = onTypingLost;
    this.typed = new TypedInput(now);
  }

  /** A connection is open. */
  attach(request: AttachRequest): void {
    this.state = 'attaching';
    this.position = undefined;
    this.proposal = null;
    this.send({ kind: 'attach', ...request, viewer: this.id });
  }

  /** The connection is gone, or given up. */
  disconnected(): void {
    this.state = 'away';
  }

  /** Something the terminal sends to the program, by where it came from (`PtyData.source`). */
  input(data: string, source: string): void {
    if (source === 'keyboard' || source === 'paste') {
      const typed = this.typed.add(data);
      if (typed && this.state === 'attached') this.sendTyped(typed);
    } else if (this.state === 'attached') {
      this.send({ kind: 'input', data });
    }
  }

  /** The terminal's box can hold another grid. */
  propose(viewport: TerminalGrid, cellPixels: CellPixels): void {
    if (this.state === 'attached') this.send({ kind: 'viewport', viewport, cellPixels });
    else this.proposal = { viewport, cellPixels };
  }

  /**
   * Take note of a frame before it is applied. False when frames before it are missing: do not apply it, and connect
   * again.
   */
  receive(frame: TerminalServerFrame): boolean {
    if (frame.kind === 'error') return true;
    if (frame.kind === 'attached') {
      this.position = frame.position;
      this.welcome(frame.inputApplied);
      return true;
    }
    if (this.position !== undefined && frame.position !== undefined) {
      if (frame.position !== this.position + 1) return false;
      this.position = frame.position;
    }
    if (frame.inputApplied !== undefined) this.typed.confirm(frame.inputApplied);
    return true;
  }

  /** The host has attached this viewer. `applied` is null when it had not met it, and undefined from an older host. */
  private welcome(applied: number | null | undefined): void {
    this.state = 'attached';
    this.confirms = applied !== undefined;
    if (this.proposal) this.send({ kind: 'viewport', ...this.proposal });
    this.proposal = null;

    // The first attach takes what was typed while connecting. Later, a host that does not know this viewer runs another
    // session than the one the typing was meant for, and an older host cannot tell.
    let lost: boolean;
    if (typeof applied === 'number' || !this.attachedBefore) {
      const waiting = this.typed.resume(applied ?? 0);
      waiting?.forEach((typed) => this.sendTyped(typed));
      lost = waiting === null;
    } else {
      lost = this.typed.restart(0);
    }
    this.attachedBefore = true;
    if (lost) this.onTypingLost();
  }

  /** An older host confirms nothing, so what it was sent counts as arrived: sending it twice would be worse. */
  private sendTyped({ seq, data }: Typed): void {
    if (this.confirms) {
      this.send({ kind: 'input', data, seq });
    } else {
      this.send({ kind: 'input', data });
      this.typed.confirm(seq);
    }
  }
}

/** Random, and not `crypto.randomUUID`, which a page served over plain HTTP does not have. */
function newViewerId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join('-');
}
