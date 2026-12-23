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
 * This component owns: engine init, the terminal and its element, and teardown.
 * The session is `attachTerminal`'s from `/client`: sockets and reconnects, the
 * size, delivery and pace. It owns **no product decisions** — no chrome, no
 * status UI, no styling beyond filling its host.
 *
 * React is a `peerDependency` and only this entry point needs it; the core
 * (`./browser-terminal`, `./client`, `./protocol`) stays framework-free.
 */

import { useEffect, useRef } from 'react';

import { init, Terminal, type ITerminalOptions, type TerminalProgress } from '../browser-terminal/index.ts';
import type { RendererFailure } from '../browser-terminal/interfaces.ts';
import { attachTerminal, type TerminalAttachment, type TerminalSocketClose } from '../client/index.ts';
import { applyChanges } from './live-options.ts';

export { reconnectDelay, reconnectsAfter, type TerminalSocketClose } from '../client/index.ts';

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
  /**
   * Terminal appearance/behavior. Geometry is NOT configurable here — the host decides it. What differs at a later render
   * goes to the open terminal, without another attach: the theme, the font, the cursor. `renderer`, `padding` and the
   * options of the engine, such as `scrollback`, count from the next terminal on.
   */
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
  /**
   * The socket closed, with its code and reason, before any reconnect. Also called, with code 1006, when output was lost
   * on the way and the component gives the connection up. Not called when the component unmounts.
   */
  onClose?: (close: TerminalSocketClose) => void;
  /**
   * The initial screen has parsed after a connect or reconnect. Visible terminals paint it before this
   * callback. A hidden terminal paints on reveal. Use onRender to wait for pixels.
   */
  onAttach?: () => void;
  /** The session's process exited. */
  onExit?: (code: number | null) => void;
  /** OSC 0/2 title changes. */
  onTitleChange?: (title: string) => void;
  /** The progress to show changed (OSC 9;4; see `Terminal.onProgress`). */
  onProgress?: (progress: TerminalProgress) => void;
  /**
   * Errors of the session, which the terminal shows as well, and typing that a lost connection kept from the program,
   * which it does not. The second comes after `onAttach`.
   */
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
  // What the terminal has, or will be made with.
  const given = useRef(options);
  const current = useRef<Terminal | undefined>(undefined);

  // Before the effect that makes the terminal, so that one made in the same commit is made with these.
  useEffect(() => {
    if (current.current) applyChanges(current.current, given.current, watch ? { ...options, disableStdin: given.current?.disableStdin } : options);
    given.current = options;
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let terminal: Terminal | undefined;
    let attachment: TerminalAttachment | undefined;

    void (async () => {
      await init();
      if (disposed) return;

      terminal = new Terminal({ ...given.current, ...(watch ? { disableStdin: true } : {}) });
      terminal.open(host);
      current.current = terminal;
      terminal.onTitleChange((title) => callbacks.current.onTitleChange?.(title));
      terminal.onProgress((progress) => callbacks.current.onProgress?.(progress));
      terminal.onRendererFailure((failure) => callbacks.current.onRendererFailure?.(failure));
      attachment = attachTerminal(terminal, {
        sessionId, url, watch, reconnectDelayMs,
        shouldReconnect: (close) => callbacks.current.shouldReconnect?.(close) !== false,
        onAttach: () => callbacks.current.onAttach?.(),
        onClose: (close) => callbacks.current.onClose?.(close),
        onExit: (code) => callbacks.current.onExit?.(code),
        onError: (message) => callbacks.current.onError?.(message),
        onTypingLost: () => callbacks.current.onError?.('The connection was lost. Some of what was typed may not have reached the program.'),
      });
      callbacks.current.onTerminal?.(terminal);
    })();

    return () => {
      disposed = true;
      // Detach, never kill: the session outlives this component.
      attachment?.detach();
      current.current = undefined;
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
