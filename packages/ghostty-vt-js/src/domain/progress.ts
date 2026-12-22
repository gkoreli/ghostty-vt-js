/**
 * Progress a program reports with OSC 9;4, ConEmu's sequence, which Ghostty, Windows Terminal and many CLIs use
 * (https://conemu.github.io/en/AnsiEscapeCodes.html#ConEmu_specific_OSC).
 *
 * A report is a state and, for some states, a percentage. `ESC ] 9 ; 4 ; 1 ST` without a value is `set` at 0, and
 * values above 100 are 100.
 *
 * What to show is {@link ProgressIndicator}'s job. It follows the Ghostty app (`src/apprt/gtk/class/surface.zig`,
 * `setProgressReport`): every report shows until the next one, and a program that sends none for 15 seconds loses
 * its progress, so a program that stalled or exited without removing it leaves nothing behind.
 */

/**
 * `remove` hides the progress. `set` shows `value`. `error` shows that the work failed, at `value` if given.
 * `indeterminate` shows work with no measure. `pause` shows paused work, at `value` if given.
 */
export type ProgressState = "remove" | "set" | "error" | "indeterminate" | "pause";

/** One progress report, as the program sent it. */
export interface TerminalProgress {
  readonly state: ProgressState;
  /** Percent, 0 through 100, or null when the program gave none. */
  readonly value: number | null;
}

/** No progress shown. */
export const NO_PROGRESS: TerminalProgress = Object.freeze({ state: "remove", value: null });

/** How long progress shows without a report: the Ghostty app's `progress_bar_timeout_seconds`. */
export const PROGRESS_TIMEOUT_MS = 15_000;

/** The progress a terminal shows. `onChange` hears each change, not each report. */
export class ProgressIndicator {
  private shown: TerminalProgress = NO_PROGRESS;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onChange: (progress: TerminalProgress) => void;

  constructor(onChange: (progress: TerminalProgress) => void) {
    this.onChange = onChange;
  }

  /** What shows now. */
  get current(): TerminalProgress {
    return this.shown;
  }

  /** A report from the program. Any report but `remove` shows for {@link PROGRESS_TIMEOUT_MS}. */
  report(progress: TerminalProgress): void {
    clearTimeout(this.timer);
    this.timer = progress.state === "remove" ? undefined : setTimeout(() => this.show(NO_PROGRESS), PROGRESS_TIMEOUT_MS);
    this.show(progress);
  }

  /** Show nothing, as after a reset. */
  clear(): void {
    this.report(NO_PROGRESS);
  }

  /** Stop the timer without telling anyone. */
  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private show(progress: TerminalProgress): void {
    if (progress.state === this.shown.state && progress.value === this.shown.value) return;
    this.shown = progress;
    this.onChange(progress);
  }
}
