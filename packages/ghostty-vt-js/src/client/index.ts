/**
 * `@gkoreli/ghostty-vt-js/client`: a terminal attached to a session on a server, from the first connection to the last.
 *
 * ```ts
 * const terminal = new Terminal();
 * terminal.open(document.getElementById('terminal')!);
 * const attached = attachTerminal(terminal, { sessionId: 'main', url: '/ws' });
 * ```
 *
 * It connects and reconnects, proposes the terminal's size and takes the host's, delivers what is typed whole and once,
 * notices lost output, and says how far the terminal is so that a slow one can skip ahead. It has no React and no page
 * in it, and shows nothing itself. `<GhosttyTerminal>` is a terminal, an element and this.
 *
 * It is made of parts to use on their own: a {@link SessionTransport} carries the frames, and `SessionViewer` from
 * `/protocol` keeps the session's rules without a terminal or a socket.
 */

import { SessionViewer, type CellPixels, type TerminalGrid, type TerminalServerFrame, type ViewerInputSource } from '../protocol/index.ts';
import { applyServerFrame, canReceiveBytes, type FrameTarget } from './frames.ts';
import { reconnectDelay, reconnectsAfter } from './reconnect.ts';
import {
  webSocketTransport, type SessionTransport, type SocketAddress, type TerminalSocketClose, type TransportConnection,
} from './transport.ts';

export { reconnectDelay, reconnectsAfter } from './reconnect.ts';
export {
  webSocketTransport,
  type SessionTransport,
  type SocketAddress,
  type TerminalSocketClose,
  type TransportConnection,
  type TransportEvents,
} from './transport.ts';

interface Subscription {
  dispose(): void;
}

/** What a session needs of a terminal. The browser `Terminal` has it, once it is open. */
export interface SessionTerminal extends FrameTarget {
  /** The grid that fits its box. */
  readonly proposal: TerminalGrid;
  /** The libghostty-vt version whose snapshots it restores. */
  readonly engineVersion: string;
  cellPixels(): CellPixels;
  onProposal(listener: (viewport: TerminalGrid) => void): Subscription;
  onPtyData(listener: (event: { readonly data: string; readonly source: ViewerInputSource; readonly binary?: true }) => void): Subscription;
}

interface AttachOptionsBase {
  readonly sessionId: string;
  /**
   * See the session and never act (the protocol's rule 5): what is typed goes nowhere, and the terminal's size does not
   * count. Set the terminal's `disableStdin` as well, so that it looks like it. Default false.
   */
  readonly watch?: boolean;
  /**
   * A fixed wait before each reconnect, in ms; 0 turns reconnecting off. Default: backoff with jitter
   * ({@link reconnectDelay}), the first reconnect within 100 ms, and at once when the browser comes back online.
   */
  readonly reconnectDelayMs?: number | undefined;
  /**
   * Whether to reconnect after a close. Default: always. Return false for a close that says trying again is useless, such
   * as an application's refusal (codes 4000 to 4999, RFC 6455 §7.4.2).
   */
  readonly shouldReconnect?: (close: TerminalSocketClose) => boolean;
  /** The terminal shows the session's screen, after a connect or a reconnect. */
  readonly onAttach?: () => void;
  /** The connection has ended, before any reconnect. Also with code 1006 when output was lost on the way. Not after `detach`. */
  readonly onClose?: (close: TerminalSocketClose) => void;
  /** The session's process exited. */
  readonly onExit?: (code: number | null) => void;
  /** An error of the session, which the terminal shows as well. */
  readonly onError?: (message: string) => void;
  /** Typing was lost or uncertain. After `onAttach` on reconnect, or when the host revokes control. */
  readonly onTypingLost?: () => void;
}

/** Where the session is: a WebSocket's address, or a transport of your own. */
export type AttachOptions = AttachOptionsBase & (
  | { readonly url: SocketAddress; readonly transport?: undefined }
  | { readonly transport: SessionTransport; readonly url?: undefined }
);

/** A terminal's hold on a session. */
export interface TerminalAttachment {
  /** Let go of the session, which goes on without this terminal. Call it before you dispose the terminal. */
  detach(): void;
}

/** A connection that lasts this long before it loses output is not part of a row of bad ones. */
const STEADY_MS = 10_000;

/**
 * One frame after the other. Taking a frame can send some, and a host in the same page may answer before that returns:
 * its answer waits, or the terminal would show it before what it answers.
 */
function inOrder(take: (frame: TerminalServerFrame) => void): (frame: TerminalServerFrame) => void {
  const waiting: TerminalServerFrame[] = [];
  let taking = false;
  return (frame) => {
    waiting.push(frame);
    if (taking) return;
    taking = true;
    try {
      for (let next = waiting.shift(); next; next = waiting.shift()) take(next);
    } finally {
      taking = false;
    }
  };
}

/** Attach an open terminal to a session. For another session, detach and attach again. */
export function attachTerminal(terminal: SessionTerminal, options: AttachOptions): TerminalAttachment {
  const { sessionId, watch = false, reconnectDelayMs } = options;
  const transport = options.transport ?? webSocketTransport(options.url);
  let typingLost = false;
  const viewer = new SessionViewer({ sessionId, watch, onTypingLost: () => { typingLost = true; } });

  let detached = false;
  let current: TransportConnection | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  // Reconnects in a row since the last attach: the backoff's attempt, back to 0 once a session attaches.
  let attempts = 0;
  // Connections in a row that lost output soon after they attached. A network that can't keep up gets longer waits.
  let gaps = 0;
  let attachedAt = 0;

  const connect = (): void => {
    retry = undefined;
    // On one connection only the first screen is an attach. Another one is newer output for a terminal that fell behind.
    let attached = false;
    const wire = transport({
      // The proposal rides the attach frame, so there is no "send the size once connected" step to drop.
      // The engine version asks for a snapshot, which a host of the same version sends (ADR-032 decision 4).
      open: () => connection.attach({
        viewport: terminal.proposal, engine: terminal.engineVersion, canDeferQueries: true, cellPixels: terminal.cellPixels(),
        ...(canReceiveBytes(terminal) ? { canReceiveBytes: true } : {}),
      }),
      frame: inOrder((frame) => {
        if (current !== wire) return;
        if (!connection.receive(frame)) {
          // Everything still on its way here is older than the screen a new connection gets.
          gaps = performance.now() - attachedAt < STEADY_MS ? gaps + 1 : 1;
          lose({ code: 1006, reason: 'Output was lost on the way.' });
          wire.close();
          return;
        }
        const first = frame.kind === 'attached' && !attached;
        if (first) {
          attached = true;
          attempts = 0;
          attachedAt = performance.now();
        }
        applyServerFrame(frame, terminal, options, () => {
          connection.applied(frame);
          // The write queue can outlive this connection. Never announce one that has already ended.
          if (current !== wire) return;
          if (first) options.onAttach?.();
          if (frame.kind === 'attached' || frame.kind === 'control-revoked') announceLoss();
        });
      }),
      close: (close) => {
        connection.detach();
        if (current === wire) lose(close);
      },
    });
    const connection = viewer.connect((frame) => wire.send(frame));
    current = wire;
  };

  const announceLoss = (): void => {
    if (!typingLost) return;
    typingLost = false;
    options.onTypingLost?.();
  };

  /** Arrange the next connection after the current one, which closed or missed a frame. */
  const lose = (close: TerminalSocketClose): void => {
    current = null;
    options.onClose?.(close);
    if (detached || !reconnectsAfter(close, reconnectDelayMs, options.shouldReconnect)) return;
    attempts += 1;
    retry = setTimeout(connect, reconnectDelayMs ?? reconnectDelay(Math.max(attempts, gaps)));
  };

  // Back online, a waiting reconnect goes now rather than when its wait ends.
  const online = (): void => {
    if (retry === undefined) return;
    clearTimeout(retry);
    connect();
  };
  globalThis.addEventListener?.('online', online);

  const listening = watch ? [] : [
    // User input, plus query responses only when the host did not take them over.
    terminal.onPtyData(({ data, source, binary }) => viewer.input(data, source, binary)),
    // Measurements are proposals, never applied locally.
    terminal.onProposal((viewport) => viewer.propose(viewport, terminal.cellPixels())),
  ];
  connect();

  return {
    detach() {
      if (detached) return;
      detached = true;
      globalThis.removeEventListener?.('online', online);
      clearTimeout(retry);
      for (const subscription of listening) subscription.dispose();
      const wire = current;
      current = null;
      // Never kill: the session outlives its terminals.
      wire?.close();
    },
  };
}
