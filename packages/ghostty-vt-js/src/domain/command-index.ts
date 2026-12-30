import type { CommandOutput } from './command-output.ts';
import type { Command, CommandState, ShellStep } from './shell.ts';

export type { CommandOutput } from './command-output.ts';

/** One continuous observation of a shell. The owner must supply a fresh epoch after any gap. */
export interface CommandIndexOptions {
  readonly sessionId: string;
  readonly epoch: string;
  /** Maximum number of past commands, in addition to the running command. */
  readonly capacity: number;
  /** Maximum UTF-16 code units per shell-reported command line or error. Default 0 omits both. */
  readonly maxTextLength?: number;
  /** Keep this many UTF-16 units of the rendered output tail per command. Default 0 disables capture. */
  readonly maxOutputLength?: number;
}

/** Ordinals count OSC 133 output starts from one, including starts that never receive an end. */
export interface CommandId {
  readonly sessionId: string;
  readonly epoch: string;
  readonly ordinal: number;
}

/** A missing record and a running command require different decisions. */
export type CommandUnavailableReason = 'not-tracked' | 'other-session' | 'other-epoch' | 'not-observed' | 'evicted';
export type CommandLookup = IndexedCommand | 'running' | CommandUnavailableReason;

/** Freeze a caller's copy before using the identity across an asynchronous boundary. */
export function commandIdentity(id: CommandId): CommandId {
  if (!id) throw new TypeError('Expected a command ID');
  const { sessionId, epoch, ordinal } = id;
  if (typeof sessionId !== 'string' || !sessionId.trim() || typeof epoch !== 'string' || !epoch.trim()) {
    throw new TypeError('A command ID needs a sessionId and epoch');
  }
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new RangeError('Invalid command ordinal');
  return Object.freeze({ sessionId, epoch, ordinal });
}

export interface RunningCommand {
  readonly id: CommandId;
  readonly startedAt: number;
  /** Null when the shell omitted the line or the owner chose not to keep it. */
  readonly commandLine: string | null;
}

/** An interruption means the command lost its end through replacement, RIS or exit. No status or end time is inferred. */
export interface IndexedCommand extends RunningCommand {
  readonly outcome: 'succeeded' | 'failed' | 'unknown' | 'interrupted';
  readonly exitCode: number | null;
  readonly endedAt: number | null;
  readonly error: string | null;
  readonly output: CommandOutput;
}

/** A command's local identity and timing without shell text, error strings or output. */
export interface CommandStatus {
  readonly id: CommandId;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly exitCode: number | null;
  readonly outcome: IndexedCommand['outcome'] | 'running';
}

export interface CommandHistory {
  readonly running: RunningCommand | undefined;
  /** The latest retained statuses in observation order. The running command counts toward the limit. */
  recentStatuses(limit: number): readonly CommandStatus[];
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
  readonly maxOutputLength: number;
  private readonly records: IndexedCommand[] = [];
  private current?: RunningCommand;
  private ordinal = 0;
  private state: 'recording' | 'ended' | 'disposed' = 'recording';

  constructor({ sessionId, epoch, capacity, maxTextLength = 0, maxOutputLength = 0 }: CommandIndexOptions) {
    if (!sessionId?.trim() || !epoch?.trim()) throw new TypeError('Command tracking needs a sessionId and epoch');
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 0xffff_ffff) throw new RangeError('Invalid command capacity');
    if (!Number.isSafeInteger(maxTextLength) || maxTextLength < 0) throw new RangeError('Invalid command text limit');
    if (!Number.isSafeInteger(maxOutputLength) || maxOutputLength < 0) throw new RangeError('Invalid command output limit');
    this.maxOutputLength = maxOutputLength;
    this.sessionId = sessionId;
    this.epoch = epoch;
    this.capacity = capacity;
    this.maxTextLength = maxTextLength;
  }

  get active(): boolean { return this.state !== 'disposed'; }
  get running(): RunningCommand | undefined { return this.current; }

  recentStatuses(limit: number): readonly CommandStatus[] {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid command status limit');
    const statuses: CommandStatus[] = [];
    if (!limit) return statuses;
    const completed = this.current ? this.ordinal - 1 : this.ordinal;
    const count = Math.min(this.records.length, this.current ? limit - 1 : limit);
    for (let i = count; i > 0; i--) {
      const { id, startedAt, endedAt, exitCode, outcome } = this.records[(completed - i) % this.capacity]!;
      statuses.push({ id, startedAt, endedAt, exitCode, outcome });
    }
    if (this.current) {
      const { id, startedAt } = this.current;
      statuses.push({ id, startedAt, endedAt: null, exitCode: null, outcome: 'running' });
    }
    return statuses;
  }

  last(filter?: { outcome: IndexedCommand['outcome'] }): IndexedCommand | undefined {
    const latest = this.current ? this.ordinal - 1 : this.ordinal;
    for (let i = 0; i < this.records.length; i++) {
      const record = this.records[(latest - i - 1) % this.capacity];
      if (!filter || record.outcome === filter.outcome) return record;
    }
    return undefined;
  }

  get(id: CommandId): IndexedCommand | undefined {
    const result = this.lookup(id);
    return typeof result === 'string' ? undefined : result;
  }

  /** Only an ID already issued for the running command can still settle.
   * Ordinals are contiguous, so an older absent record has been evicted. */
  lookup({ sessionId, epoch, ordinal }: CommandId): CommandLookup {
    if (!this.active) return 'not-tracked';
    if (sessionId !== this.sessionId) return 'other-session';
    if (epoch !== this.epoch) return 'other-epoch';
    if (!Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > this.ordinal) return 'not-observed';
    if (ordinal === this.current?.id.ordinal) return 'running';
    const record = this.records[(ordinal - 1) % this.capacity];
    return record?.id.ordinal === ordinal ? record : 'evicted';
  }

  /** Called exactly once per reduction. Tracking can begin mid-command, so only pair an observed start. */
  observe(kind: ShellStep['kind'], state: CommandState, ended: Command | null, output: CommandOutput = NO_OUTPUT): void {
    if (this.state !== 'recording') return;
    if (kind === 'output' && state.running) {
      if (this.ordinal === Number.MAX_SAFE_INTEGER) return this.dispose();
      this.interrupt();
      const id = Object.freeze({ sessionId: this.sessionId, epoch: this.epoch, ordinal: ++this.ordinal });
      this.current = Object.freeze({ id, startedAt: state.running.startedAt, commandLine: this.keep(state.running.commandLine) });
    } else if (ended && this.current) {
      this.finish(this.current, ended, output);
    }
  }

  interrupt(): void {
    if (this.current) this.finish(this.current, null, this.maxOutputLength
      ? Object.freeze({ kind: 'unavailable', reason: 'interrupted' }) : NO_OUTPUT);
  }

  /** Reject marks still queued for delivery. The owner may inspect completed records until disposal. */
  end(): void {
    if (this.state !== 'recording') return;
    this.interrupt();
    this.state = 'ended';
  }

  dispose(): void {
    this.state = 'disposed';
    this.records.length = 0;
    this.current = undefined;
  }

  private keep(text: string | null): string | null {
    return this.maxTextLength > 0 && text !== null && text.length <= this.maxTextLength ? text : null;
  }

  private finish(start: RunningCommand, end: Command | null, output: CommandOutput): void {
    const exitCode = end?.exitCode ?? null;
    const outcome = !end ? 'interrupted' : exitCode === null ? 'unknown' : exitCode === 0 ? 'succeeded' : 'failed';
    this.records[(start.id.ordinal - 1) % this.capacity] = Object.freeze({
      ...start, outcome, exitCode, endedAt: end?.endedAt ?? null, error: this.keep(end?.error ?? null), output,
    });
    this.current = undefined;
  }
}
