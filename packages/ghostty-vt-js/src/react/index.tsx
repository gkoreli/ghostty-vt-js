/**
 * `<GhosttyTerminal />` — the batteries-included browser endpoint.
 *
 * ## Why this ships here (the shared session-protocol design)
 *
 * The geometry protocol only holds if both endpoints implement it correctly.
 * When every consumer hand-rolls the socket, the fit loop, reconnect, and the
 * resize mirroring, "who decides the size" gets answered once per consumer —
 * and the bug that started the geometry-authority design was exactly that: a resize frame sent before
 * the socket existed, dropped by a `readyState` guard, leaving the PTY at its
 * spawn size forever. Consumers should not be able to write that code.
 *
 * This component owns: engine init, socket lifecycle with reconnect, the
 * geometry proposal/decision loop, and teardown. It owns **no product
 * decisions** — no chrome, no status UI, no styling beyond filling its host.
 *
 * ## The protocol rules it enforces
 *
 * - The measured viewport rides the **attach** frame, so the host never has to
 *   invent a default and there is no window in which a proposal can be dropped.
 * - Local measurements are only ever **proposals** (`onProposal` → `viewport`
 *   frame). The engine resizes exclusively on the host's `geometry` decision
 *   (or the `attached` frame's geometry), applied via `applyGeometry`.
 * - Frames are applied in arrival order, which is what keeps a resize
 *   positioned correctly relative to the output bytes around it.
 *
 * React is a `peerDependency` and only this entry point needs it; the core
 * (`./browser-terminal`, `./geometry`, `./protocol`) stays framework-free.
 */

import { useEffect, useRef } from 'react';

import { init, Terminal, type ITerminalOptions, type TerminalProgress } from '../browser-terminal/index.ts';
import type { RendererFailure } from '../browser-terminal/interfaces.ts';
import type {
  TerminalClientFrame,
  TerminalGrid,
  TerminalServerFrame,
} from '../protocol/index.ts';
import { applyServerFrame } from './server-frame.ts';
import { reconnectDelay, reconnectsAfter, type TerminalSocketClose } from './socket-close.ts';

export { reconnectDelay, reconnectsAfter, type TerminalSocketClose } from './socket-close.ts';

export interface GhosttyTerminalProps {
  /** Session to attach to. Changing it tears down and re-attaches. */
  sessionId: string;
  /** WebSocket URL, or a path resolved against the current origin. */
  url: string;
  /** Passed through to the host element. */
  className?: string;
  /**
   * Merged into the host element's style, after the fill defaults. Only needed
   * if you must override how the host sizes itself — see the note on
   * {@link GhosttyTerminal} about why the host must not be content-sized.
   */
  style?: React.CSSProperties;
  /** Terminal appearance/behavior. Geometry is NOT configurable here — the host decides it. */
  options?: Omit<ITerminalOptions, 'cols' | 'rows' | 'deferQueries'>;
  /**
   * Attach as a watcher (the protocol's rule 5): the engine takes no input (`disableStdin`), and after its attach
   * the client sends nothing. The host enforces the same rule, so a modified client gains nothing. Changing it
   * re-attaches. Default false.
   */
  watch?: boolean;
  /**
   * A fixed wait before each reconnect, in ms; 0 turns reconnecting off. Default: backoff with jitter
   * ({@link reconnectDelay}), the first reconnect within 100 ms, and at once when the browser comes back online.
   */
  reconnectDelayMs?: number;
  /**
   * Whether to reconnect after the socket closes. Default: always. Return false for a close that says trying again is
   * useless, such as an application's refusal (codes 4000 to 4999, RFC 6455 §7.4.2). react-use-websocket's option of the
   * same name.
   */
  shouldReconnect?: (close: TerminalSocketClose) => boolean;
  /** The socket closed, with its code and reason, before any reconnect. Not called when the component unmounts. */
  onClose?: (close: TerminalSocketClose) => void;
  /**
   * The host attached this client and its screen is drawn: after the first connect and after each reconnect. A caller
   * that says the terminal is away (closed with a code that reconnects) can say it is back here.
   */
  onAttach?: () => void;
  /** The session's process exited. */
  onExit?: (code: number | null) => void;
  /** OSC 0/2 title changes. */
  onTitleChange?: (title: string) => void;
  /** The progress to show changed (OSC 9;4; see `Terminal.onProgress`). */
  onProgress?: (progress: TerminalProgress) => void;
  /** Protocol/session errors, already rendered into the terminal as well. */
  onError?: (message: string) => void;
  /** Active renderer failed to recover; remount the component to fall back. */
  onRendererFailure?: (failure: RendererFailure) => void;
  /**
   * The terminal this component made, once it is open and before it attaches, and undefined when it goes, before it is
   * disposed: when the component unmounts, and before a change of `sessionId`, `url`, `reconnectDelayMs` or `watch` makes a new one. Use
   * it for what the props don't carry: the selection and its events, search, scrolling, `cellClientRect`. A callback
   * rather than a ref: it works on React 18 and 19, and the terminal is made after the engine loads, after the mount.
   */
  onTerminal?: (terminal: Terminal | undefined) => void;
}

export function GhosttyTerminal({
  sessionId,
  url,
  className,
  options,
  reconnectDelayMs,
  watch = false,
  style,
  onExit,
  onTitleChange,
  onProgress,
  onError,
  onRendererFailure,
  shouldReconnect,
  onClose,
  onAttach,
  onTerminal,
}: GhosttyTerminalProps): React.ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // Callbacks live in refs so re-renders never tear down the session.
  const callbacks = useRef({ onExit, onTitleChange, onProgress, onError, onRendererFailure, shouldReconnect, onClose, onAttach, onTerminal });
  callbacks.current = { onExit, onTitleChange, onProgress, onError, onRendererFailure, shouldReconnect, onClose, onAttach, onTerminal };
  const optionsRef = useRef(options);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let terminal: Terminal | null = null;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    // Reconnects in a row since the last attach: the backoff's attempt, back to 0 once a session attaches.
    let attempts = 0;

    const send = (frame: TerminalClientFrame): void => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
    };

    const connect = (): void => {
      retryTimer = null;
      if (disposed || !terminal) return;
      const absolute = /^wss?:/.test(url)
        ? url
        : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${url}`;
      const connection = new WebSocket(absolute);
      socket = connection;
      const frameCallbacks = {
        onAttach: () => {
          // The write queue can outlive this socket. Never announce a connection that has already closed.
          if (!disposed && connection === socket && connection.readyState === WebSocket.OPEN) callbacks.current.onAttach?.();
        },
        onExit: (code: number | null) => callbacks.current.onExit?.(code),
        onError: (message: string) => callbacks.current.onError?.(message),
      };

      socket.onopen = () => {
        // The proposal rides the attach frame — the whole point. There is no
        // "send dimensions once connected" step left to drop.
        // The engine version asks for a snapshot, which a host of the same version sends (ADR-032 decision 4).
        send({
          kind: 'attach', sessionId, viewport: terminal!.proposal, engine: terminal!.engineVersion,
          canDeferQueries: true, cellPixels: terminal!.cellPixels(), ...(watch ? { watch: true } : {}),
        });
      };
      socket.onmessage = (event) => {
        let frame: TerminalServerFrame;
        try {
          frame = JSON.parse(String(event.data)) as TerminalServerFrame;
        } catch {
          return;
        }
        if (terminal && !disposed && applyServerFrame(frame, terminal, frameCallbacks)) attempts = 0;
      };
      socket.onclose = (event) => {
        if (disposed) return;
        const close: TerminalSocketClose = { code: event.code, reason: event.reason };
        callbacks.current.onClose?.(close);
        if (!reconnectsAfter(close, reconnectDelayMs, callbacks.current.shouldReconnect)) return;
        attempts += 1;
        retryTimer = setTimeout(connect, reconnectDelayMs ?? reconnectDelay(attempts));
      };
    };

    // Back online, a waiting reconnect goes now rather than when its wait ends.
    const reconnectNow = (): void => {
      if (!retryTimer) return;
      clearTimeout(retryTimer);
      connect();
    };
    window.addEventListener('online', reconnectNow);

    void (async () => {
      await init();
      if (disposed) return;

      terminal = new Terminal({ ...optionsRef.current, ...(watch ? { disableStdin: true } : {}) });
      terminal.open(host);

      if (!watch) {
        // User input, plus query responses only when the host did not take them over.
        terminal.onData((data) => send({ kind: 'input', data }));
        // Measurements are proposals, never applied locally.
        terminal.onProposal((viewport: TerminalGrid) => send({ kind: 'viewport', viewport, cellPixels: terminal!.cellPixels() }));
      }
      terminal.onTitleChange((title) => callbacks.current.onTitleChange?.(title));
      terminal.onProgress((progress) => callbacks.current.onProgress?.(progress));
      terminal.onRendererFailure((failure) => callbacks.current.onRendererFailure?.(failure));
      callbacks.current.onTerminal?.(terminal);

      connect();
    })();

    return () => {
      disposed = true;
      window.removeEventListener('online', reconnectNow);
      if (retryTimer) clearTimeout(retryTimer);
      // Detach, never kill: the session outlives this component.
      socket?.close();
      if (terminal) callbacks.current.onTerminal?.(undefined);
      terminal?.dispose();
    };
  }, [sessionId, url, reconnectDelayMs, watch]);

  return (
    <div
      ref={hostRef}
      className={className}
      // The host MUST be given a size by the consumer (className or style):
      // the terminal fills whatever box this element has, and an unsized host
      // is 0×0 — the library warns loudly in that case rather than guessing.
      //
      // Deliberately NO inline width/height here: inline styles beat classes,
      // so a default `height:'100%'` would silently override the consumer's
      // own sizing (e.g. Tailwind `h-64`) — exactly the sort of cross-boundary
      // style mutation the library-owned-subtree design removes. Before the
      // canvas moved out of the layout flow this collision was masked by the
      // canvas giving the host content height; now it would surface as a
      // 0-height host.
      //
      // `position: relative` because the terminal mounts absolutely-positioned
      // children into this element. Without a positioned ancestor those anchor
      // to the page instead.
      style={{ display: 'block', position: 'relative', ...style }}
    />
  );
}
