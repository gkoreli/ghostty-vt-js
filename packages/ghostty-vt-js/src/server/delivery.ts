/**
 * How far one viewer's terminal is behind the session.
 *
 * A socket cannot say. It takes whatever it is given, and what it has not sent yet sits in the server's memory, in the
 * network and in the page's queue. So the viewer says itself what its terminal has applied (the protocol's rule 7), and
 * this counts what is still on the way.
 *
 * It judges a viewer by time first, as tmux's `pause-after` does, because the right amount depends on the link: what a
 * fast one has under way at any moment would keep a slow one busy for a minute. The amount only has a ceiling.
 */

/** How much output goes out between two confirmations, in UTF-16 code units. */
export const CONFIRM_EVERY = 1 << 16;

/** Confirmations owed by a viewer that has enough to do. The program waits here, if it can (512 Ki units). */
const ENOUGH = 8;

/**
 * Confirmations owed at most, late or not (1 Mi units). It bounds what one viewer takes of the server's memory, and how
 * long Ctrl+C at a flood seems to do nothing on a link so fast that only the page is slow. It is about as much as fills
 * a terminal's default history, so most of what a skip leaves out would have scrolled away.
 */
const MOST = 16;

/** What one connection of a viewer was sent and has not confirmed. */
export class Delivery {
  /** The positions whose confirmation is owed, and when they went out. Oldest first. */
  private owed: { readonly position: number; readonly at: number }[] = [];
  /** Output sent since the last of them. */
  private since = 0;
  private late = false;

  /** A whole screen goes out. It is confirmed by itself, and the count starts again from it. */
  screen(position: number, at: number): void {
    this.late = false;
    this.owed = [{ position, at }];
    this.since = 0;
  }

  /** Output goes out. The viewer counts the same units, so both know which frame is confirmed. */
  output(position: number, units: number, at: number): void {
    this.since += units;
    if (this.since < CONFIRM_EVERY) return;
    this.since = 0;
    this.owed.push({ position, at });
  }

  confirm(position: number): void {
    while (this.owed.length > 0 && this.owed[0]!.position <= position) this.owed.shift();
  }

  /**
   * Too far behind for more output to be worth sending, until the next {@link screen}. {@link judge} decides it.
   */
  get behind(): boolean {
    return this.late;
  }

  /**
   * Whether the viewer is too far behind: it owes something for longer than `most` ms, with more after it. One
   * confirmation that takes long is only a slow link, where a new screen would take as long.
   */
  judge(at: number, most: number): boolean {
    if (most !== Infinity && !this.late) {
      this.late = (this.owed.length > 1 && at - this.owed[0]!.at > most) || this.owed.length > MOST;
    }
    return this.late;
  }

  /**
   * Behind, with little left on the way: the time for a new screen. Sooner, the link would carry both. Later, it would
   * have nothing to do for a round trip.
   */
  get canSkip(): boolean {
    return this.late && this.owed.length <= 1;
  }

  /** Whether the viewer has enough to do. A program that waits for it goes on at half of that, not at each confirmation. */
  isFull(waiting: boolean): boolean {
    return this.owed.length >= (waiting ? ENOUGH / 2 : ENOUGH);
  }
}
