/**
 * What a person types, as one ordered stream from a viewer to the program.
 *
 * A stream with a hole in it is worse than one that stops: `rm draft-old.txt` that loses its middle is another command.
 * So typing reaches the program whole and once, or from the first lost key on not at all, and then the application is
 * told. The viewer numbers what is typed and keeps it until the host confirms it. After a reconnect the host says how far
 * it got, and the viewer sends the rest. VS Code's `PersistentProtocol` and Eternal Terminal's `BackedWriter` do the same.
 */

/** Typing that waited longer than this is not sent: the screen it was meant for is likely gone. */
export const TYPING_EXPIRES_MS = 30_000;

/** Keys closer together than this are one run. After a loss the rest of the run is lost too, or it would be a command's tail. */
export const TYPING_RUN_MS = 1_000;

/** What is kept to send again, in UTF-16 code units. */
export const TYPING_KEPT_MOST = 1 << 20;

/** A piece of typing and its number in the stream, from 1. */
export interface Typed {
  readonly seq: number;
  readonly data: string;
}

/** The viewer's end of the stream. */
export class TypedInput {
  /** Typed and not confirmed, oldest first. */
  private kept: (Typed & { readonly at: number })[] = [];
  private size = 0;
  private confirmed = 0;
  private last = 0;
  private lastAt = -Infinity;
  private lostAt = -Infinity;
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  /** Number and keep `data`. Null when it continues a run whose beginning was lost. */
  add(data: string): Typed | null {
    const at = this.now();
    if (at - this.lostAt < TYPING_RUN_MS) {
      this.lostAt = at;
      return null;
    }
    this.lastAt = at;
    const typed = { seq: ++this.last, data, at };
    this.kept.push(typed);
    this.size += data.length;
    while (this.size > TYPING_KEPT_MOST) this.dropOldest();
    return typed;
  }

  /** The host confirmed acceptance through `seq`. */
  confirm(seq: number): void {
    this.confirmed = Math.max(this.confirmed, seq);
    while (this.kept.length > 0 && this.kept[0]!.seq <= seq) this.dropOldest();
  }

  /**
   * Only a prefix of the same stream can confirm earlier keys. Return null
   * when unconfirmed typing would cross a handoff, leave a hole or arrive late.
   */
  resume(seq: number, sameStream: boolean): readonly Typed[] | null {
    if (sameStream) {
      this.confirm(seq);
      const whole = this.kept.length === this.last - seq;
      const oldest = this.kept[0];
      if (whole && (!oldest || this.now() - oldest.at <= TYPING_EXPIRES_MS)) return [...this.kept];
    }
    return this.restart(seq) ? null : [];
  }

  /** Give up what is not confirmed and number from `seq` on. True when something was lost. */
  restart(seq: number): boolean {
    const lost = this.last > this.confirmed;
    if (lost) this.lostAt = this.lastAt;
    this.kept = [];
    this.size = 0;
    this.last = this.confirmed = seq;
    return lost;
  }

  private dropOldest(): void {
    this.size -= this.kept.shift()!.data.length;
  }
}
