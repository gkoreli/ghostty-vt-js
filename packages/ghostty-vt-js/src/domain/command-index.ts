import type { Command, CommandState, ShellStep } from './shell.ts';

/** One continuous observation of a shell. The owner must supply a fresh epoch after any gap. */
export interface CommandIndexOptions {
  readonly sessionId: string;
  readonly epoch: string;
  /** Maximum number of past commands, in addition to the running command. */
  readonly capacity: number;
  /** Maximum UTF-16 code units per shell-reported command line or error. Default 0 omits both. */
  readonly maxTextLength?: number;
}

/** Ordinals count OSC 133 output starts from one, including starts that never receive an end. */
export interface CommandId {
  readonly sessionId: string;
  readonly epoch: string;
  readonly ordinal: number;
}

export interface RunningCommand {
  readonly id: CommandId;
  readonly startedAt: number;
  /** Null when the shell omitted the line or the owner chose not to keep it. */
  readonly commandLine: string | null;
}

/** An interruption means another command started without an end for this one. No exit or end time is inferred. */
export interface IndexedCommand extends RunningCommand {
  readonly outcome: 'succeeded' | 'failed' | 'unknown' | 'interrupted';
  readonly exitCode: number | null;
  readonly endedAt: number | null;
  readonly error: string | null;
  /** Shell metadata alone cannot establish a safe range. This index never captures screen or PTY output. */
  readonly output: { readonly kind: 'unavailable'; readonly reason: 'not-captured' };
}

export interface CommandHistory {
  readonly running: RunningCommand | undefined;
  /** The last past command, or the last with a particular outcome, in observation order. */
  last(filter?: { outcome: IndexedCommand['outcome'] }): IndexedCommand | undefined;
  /** A retained past command. An expired or foreign ID never resolves to the occupant of a recycled slot. */
  get(id: CommandId): IndexedCommand | undefined;
  /** Release all indexed metadata and stop observing this epoch. */
  dispose(): void;
}

const NO_OUTPUT = Object.freeze({ kind: 'unavailable', reason: 'not-captured' } as const);

/**
 * Store bounded facts from the existing nextCommand reduction (ADR-035). No coordinates, engine, clock or
 * callbacks. The ID survives reflow and removal of the physical rows. The host owns the observation epoch.
 */
export class CommandIndex implements CommandHistory {
  private readonly sessionId: string;
  private readonly epoch: string;
  private readonly capacity: number;
  private readonly maxTextLength: number;
  private readonly records: IndexedCommand[] = [];
  private current?: RunningCommand;
  private ordinal = 0;
  private closed = false;

  constructor({ sessionId, epoch, capacity, maxTextLength = 0 }: CommandIndexOptions) {
    if (!sessionId?.trim() || !epoch?.trim()) throw new TypeError('Command tracking needs a sessionId and epoch');
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 0xffff_ffff) throw new RangeError('Invalid command capacity');
    if (!Number.isSafeInteger(maxTextLength) || maxTextLength < 0) throw new RangeError('Invalid command text limit');
    this.sessionId = sessionId;
    this.epoch = epoch;
    this.capacity = capacity;
    this.maxTextLength = maxTextLength;
  }

  get active(): boolean { return !this.closed; }
  get running(): RunningCommand | undefined { return this.current; }

  last(filter?: { outcome: IndexedCommand['outcome'] }): IndexedCommand | undefined {
    const latest = this.current ? this.ordinal - 1 : this.ordinal;
    for (let i = 0; i < this.records.length; i++) {
      const record = this.records[(latest - i - 1) % this.capacity];
      if (!filter || record.outcome === filter.outcome) return record;
    }
    return undefined;
  }

  get({ sessionId, epoch, ordinal }: CommandId): IndexedCommand | undefined {
    if (sessionId !== this.sessionId || epoch !== this.epoch) return undefined;
    const record = this.records[(ordinal - 1) % this.capacity];
    return record?.id.ordinal === ordinal ? record : undefined;
  }

  /** Called exactly once per reduction. Tracking can begin mid-command, so only pair an observed start. */
  observe(kind: ShellStep['kind'], state: CommandState, ended: Command | null): void {
    if (this.closed) return;
    if (kind === 'output' && state.running) {
      if (this.ordinal === Number.MAX_SAFE_INTEGER) return this.dispose();
      if (this.current) this.finish(this.current, null);
      const id = Object.freeze({ sessionId: this.sessionId, epoch: this.epoch, ordinal: ++this.ordinal });
      this.current = Object.freeze({ id, startedAt: state.running.startedAt, commandLine: this.keep(state.running.commandLine) });
    } else if (ended && this.current) {
      this.finish(this.current, ended);
    }
  }

  dispose(): void {
    this.closed = true;
    this.records.length = 0;
    this.current = undefined;
  }

  private keep(text: string | null): string | null {
    return this.maxTextLength > 0 && text !== null && text.length <= this.maxTextLength ? text : null;
  }

  private finish(start: RunningCommand, end: Command | null): void {
    const exitCode = end?.exitCode ?? null;
    const outcome = !end ? 'interrupted' : exitCode === null ? 'unknown' : exitCode === 0 ? 'succeeded' : 'failed';
    this.records[(start.id.ordinal - 1) % this.capacity] = Object.freeze({
      ...start, outcome, exitCode, endedAt: end?.endedAt ?? null, error: this.keep(end?.error ?? null), output: NO_OUTPUT,
    });
    this.current = undefined;
  }
}
