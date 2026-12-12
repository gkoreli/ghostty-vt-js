/**
 * How `<GhosttyTerminal>` applies a host's frame, apart from React and the socket so it can be tested: the host's grid
 * first, then the screen it replays, then what the caller is told. Frames are applied in arrival order, which keeps a
 * resize where it belongs among the bytes around it.
 */

import { snapshotFromWire, type TerminalGrid, type TerminalServerFrame } from '../protocol/index.ts';

/** The part of a terminal a frame acts on. */
export interface ServerFrameTarget {
  readonly options?: { deferQueries: boolean };
  applyGeometry(geometry: TerminalGrid): void;
  write(data: string): void;
  showAttachment(data: string | Uint8Array, onAttach?: () => void): void;
}

/** What the caller of `<GhosttyTerminal>` is told of a frame. */
export interface ServerFrameCallbacks {
  readonly onAttach?: (() => void) | undefined;
  readonly onExit?: ((code: number | null) => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
}

/**
 * Return true as soon as the host accepts the attach so the reconnect backoff can reset. The terminal calls
 * onAttach later, when it has actually applied the host's screen.
 */
export function applyServerFrame(frame: TerminalServerFrame, terminal: ServerFrameTarget, callbacks: ServerFrameCallbacks): boolean {
  switch (frame.kind) {
    case 'attached':
      // Before even a resize, which can generate a mode 2048 report. Older hosts still need our replies.
      if (terminal.options) terminal.options.deferQueries = frame.deferQueries === true;
      // The host's decision wins over our proposal, always.
      terminal.applyGeometry(frame.geometry);
      // The host's terminal, exactly (a snapshot), or its screen rebuilt (a RIS-prefixed replay); never a byte fragment.
      terminal.showAttachment(frame.snapshot !== undefined ? snapshotFromWire(frame.snapshot) : frame.replay, callbacks.onAttach);
      return true;
    case 'geometry':
      terminal.applyGeometry(frame.geometry);
      return false;
    case 'output':
      terminal.write(frame.data);
      return false;
    case 'exit':
      callbacks.onExit?.(frame.code);
      return false;
    case 'error':
      terminal.write(`\r\n\x1b[31m${frame.message}\x1b[0m\r\n`);
      callbacks.onError?.(frame.message);
      return false;
  }
}
