// A session, its viewers and the network between them, for tests: every frame waits until the test delivers it.
import { applyServerFrame } from "../src/client/frames.ts";
import { loadEngine, type HeadlessTerminal } from "../src/headless/index.ts";
import {
  SessionViewer, type TerminalClientFrame, type TerminalGrid, type TerminalServerFrame, type ViewerConnection,
} from "../src/protocol/index.ts";
import { TerminalSessionHost, type TerminalClient, type TerminalSessionHostOptions } from "../src/server/index.ts";

export const GRID: TerminalGrid = { cols: 40, rows: 8 };
export const CELL = { width: 8, height: 16 };

export const engine = await loadEngine();

/** A program that repeats its input on the screen when `echo` is on, and notes what it got. */
export async function program(echo = true, options: Partial<TerminalSessionHostOptions> = {}) {
  const got: string[] = [];
  const at = { got, echo, host: undefined! as TerminalSessionHost };
  at.host = await TerminalSessionHost.create({
    sessionId: "s", engine, initialGeometry: GRID,
    ...options,
    pty: { write: (data) => { got.push(data); if (at.echo) at.host.ingest(data); }, resize() {}, kill() {}, ...options.pty },
  });
  return at;
}

/** One connection: two lines of frames, delivered when the test says so. */
export class Connection {
  readonly up: string[] = [];
  readonly down: string[] = [];
  /** Takes frames and delivers none, and neither end knows. */
  dead = false;
  shown = false;
  readonly client: TerminalClient = { send: (frame) => { if (!this.dead) this.down.push(JSON.stringify(frame)); } };
}

/** A page: a viewer and the terminal it keeps up to date. */
export class Page {
  connection: Connection | null = null;
  attachment: ViewerConnection | null = null;
  lost = 0;
  /** Whole screens it was sent, those of them that took the place of output it was too slow for, and the exits it was told of. */
  screens = 0;
  skips = 0;
  readonly exits: (number | null)[] = [];
  clock = 0;
  readonly screen: HeadlessTerminal = engine.createTerminal({ columns: GRID.cols, rows: GRID.rows, scrollback: 1_000 });
  readonly viewer = new SessionViewer({
    sessionId: "s",
    onTypingLost: () => { this.lost += 1; },
    now: () => this.clock,
  });
  host: TerminalSessionHost;
  /** The engine it says it runs, to be sent snapshots. */
  readonly engine: string | undefined;

  constructor(host: TerminalSessionHost, engine?: string) {
    this.host = host;
    this.engine = engine;
  }

  connect(viewport = GRID, canReceiveBytes = false): void {
    const connection = this.connection = new Connection();
    this.attachment = this.viewer.connect((frame) => { if (!connection.dead) connection.up.push(JSON.stringify(frame)); });
    this.attachment.attach({ viewport, cellPixels: CELL, canDeferQueries: true, engine: this.engine,
      ...(canReceiveBytes ? { canReceiveBytes } : {}) });
  }
  cut(): void {
    this.connection = null;
    this.attachment?.detach();
  }
  type(data: string): void { this.viewer.input(data, "keyboard"); }
  up(): void {
    const frame = this.connection?.up.shift();
    if (frame) this.host.handle(this.connection!.client, JSON.parse(frame) as TerminalClientFrame);
  }
  /** False when the page gave the connection up. */
  down(): boolean {
    const text = this.connection?.down.shift();
    if (!text) return true;
    const frame = JSON.parse(text) as TerminalServerFrame;
    const attachment = this.attachment!;
    const connection = this.connection!;
    if (!attachment.receive(frame)) {
      this.connection = null;
      return false;
    }
    const show = (apply: () => void, applied?: () => void) => {
      this.screens += 1;
      if (connection.shown) this.skips += 1;
      connection.shown = true;
      apply();
      applied?.();
    };
    applyServerFrame(frame, {
      applyGeometry: ({ cols, rows }) => this.screen.resize(cols, rows, CELL),
      write: (data, applied) => { this.screen.write(data); applied?.(); },
      showAttachment: (data, applied) => show(() => {
        if (typeof data === "string") this.screen.write(data);
        else this.screen.restore(data);
      }, applied),
      showReplay: (bytes, applied) => show(() => this.screen.write(bytes), applied),
    }, { onExit: (code) => { this.exits.push(code); } }, () => attachment.applied(frame));
    return true;
  }
  settle(): void {
    for (let i = 0; i < 10_000 && this.connection && this.connection.up.length + this.connection.down.length > 0; i++) {
      this.up();
      this.down();
    }
  }
}

/** Mulberry32: the same faults on every run. */
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
