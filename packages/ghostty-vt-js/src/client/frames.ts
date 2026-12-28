/**
 * How a host's frame changes the terminal: the host's grid first, then its screen, then what the application is told.
 * Frames are applied in arrival order, which keeps a resize where it belongs among the bytes around it.
 */

import { bytesFromWire, type TerminalGrid, type TerminalServerFrame } from '../protocol/index.ts';

/** The part of a terminal that a frame acts on. */
export interface FrameTarget {
  readonly options?: { deferQueries: boolean };
  applyGeometry(geometry: TerminalGrid): void;
  /** `applied` runs once the output has been parsed. */
  write(data: string, applied?: () => void): void;
  /** Finish the process after all earlier writes have been parsed. Optional for existing frame targets. */
  endProgram?(applied: () => void): void;
  /** Show a session's whole screen in place of this one, from a replay (text) or a snapshot (bytes). */
  showAttachment(data: string | Uint8Array, applied?: () => void): void;
  /** Implement this and accept bytes in `write` to opt into exact PTY output. A byte replay is VT input. */
  showReplay?(data: Uint8Array, applied?: () => void): void;
}

interface ByteTarget extends FrameTarget {
  write(data: string | Uint8Array, applied?: () => void): void;
  showReplay(data: Uint8Array, applied?: () => void): void;
}

/** Byte replay and live bytes must work together across a join or a skipped screen. */
export function canReceiveBytes(terminal: FrameTarget): terminal is ByteTarget {
  return typeof terminal.showReplay === 'function';
}

/** What the application is told of a frame. */
export interface FrameEvents {
  readonly onExit?: ((code: number | null) => void) | undefined;
  readonly onError?: ((message: string) => void) | undefined;
}

/** Apply `frame`, and call `applied` when the terminal shows what it says. */
export function applyServerFrame(frame: TerminalServerFrame, terminal: FrameTarget, events: FrameEvents, applied: () => void): void {
  switch (frame.kind) {
    case 'control-revoked':
      // SessionViewer has already retired pending input. Nothing on screen changed.
      return applied();
    case 'attached':
      // Before even a resize, which can generate a mode 2048 report. Older hosts still need our replies.
      if (terminal.options) terminal.options.deferQueries = frame.deferQueries === true;
      // The host's decision wins over our proposal, always.
      terminal.applyGeometry(frame.geometry);
      // The host's terminal, exactly (a snapshot), or its screen rebuilt (a RIS-prefixed replay); never a byte fragment.
      if (frame.snapshot !== undefined) terminal.showAttachment(bytesFromWire(frame.snapshot), applied);
      else if (frame.encoding === 'base64') {
        if (!canReceiveBytes(terminal)) throw new Error('This terminal cannot apply a byte replay.');
        terminal.showReplay(bytesFromWire(frame.replay), applied);
      } else terminal.showAttachment(frame.replay, applied);
      return;
    case 'geometry':
      terminal.applyGeometry(frame.geometry);
      return applied();
    case 'output':
      if (frame.encoding === 'base64') {
        if (!canReceiveBytes(terminal)) throw new Error('This terminal cannot apply byte output.');
        terminal.write(bytesFromWire(frame.data), applied);
      } else terminal.write(frame.data, applied);
      return;
    case 'exit': {
      const finish = () => {
        try { events.onExit?.(frame.code); }
        finally { applied(); }
      };
      return terminal.endProgram ? terminal.endProgram(finish) : finish();
    }
    case 'error':
      terminal.write(`\r\n\x1b[31m${frame.message}\x1b[0m\r\n`);
      events.onError?.(frame.message);
      return applied();
  }
}
