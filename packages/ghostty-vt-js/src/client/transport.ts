/**
 * How a session's frames travel. A transport opens one connection each time it is called. The WebSocket one sends each
 * frame as JSON text. Write your own to add tickets, to share one socket among many sessions, or to use something else.
 */

import type { TerminalClientFrame, TerminalServerFrame } from '../protocol/index.ts';

/** A connection's close: a WebSocket's code and reason (RFC 6455 §7.1.5, §7.1.6), or what stands for them. */
export interface TerminalSocketClose {
  readonly code: number;
  readonly reason: string;
}

/** What a connection reports, each after the call that opened it has returned. */
export interface TransportEvents {
  /** It can carry frames now. */
  open(): void;
  /** A frame from the host, in the order the host sent them. */
  frame(frame: TerminalServerFrame): void;
  /** It has ended, or it never opened. Once, and last. */
  close(close: TerminalSocketClose): void;
}

/** One connection to a session's host. */
export interface TransportConnection {
  send(frame: TerminalClientFrame): void;
  /** Give the connection up. Nothing it reports afterwards counts. */
  close(): void;
}

/** Opens a connection to a session's host. */
export type SessionTransport = (events: TransportEvents) => TransportConnection;

/** A WebSocket's address: absolute, or relative to the page. A function is asked before each connection, for a new ticket. */
export type SocketAddress = string | (() => string | Promise<string>);

/** Frames as JSON text over a WebSocket. */
export function webSocketTransport(address: SocketAddress, protocols?: string | string[]): SessionTransport {
  return (events) => {
    let socket: WebSocket | undefined;
    let ended = false;
    const open = (to: string): void => {
      if (ended) return;
      socket = new WebSocket(socketUrl(to), protocols);
      socket.onopen = () => events.open();
      socket.onmessage = ({ data }) => {
        const frame = parseFrame(String(data));
        if (frame) events.frame(frame);
      };
      socket.onclose = ({ code, reason }) => events.close({ code, reason });
    };
    if (typeof address === 'string') open(address);
    // An address that can't be had is a connection that can't be made, and the next attempt asks again.
    else void (async () => open(await address()))().catch((error) => events.close({ code: 1006, reason: String(error) }));
    return {
      send: (frame) => socket?.send(JSON.stringify(frame)),
      close: () => {
        ended = true;
        socket?.close();
      },
    };
  };
}

function socketUrl(address: string): string {
  if (/^wss?:/.test(address)) return address;
  const url = new URL(address, globalThis.location?.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

function parseFrame(text: string): TerminalServerFrame | undefined {
  try {
    return JSON.parse(text) as TerminalServerFrame;
  } catch {
    return undefined;
  }
}
