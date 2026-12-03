/**
 * Progress a program reports with OSC 9;4, ConEmu's sequence, which Ghostty, Windows Terminal and many CLIs use
 * (https://conemu.github.io/en/AnsiEscapeCodes.html#ConEmu_specific_OSC).
 *
 * The engine parses it (`src/terminal/osc/parsers/osc9.zig`) and calls the PROGRESS_REPORT effect with a
 * `GhosttyTerminalProgressReport` (`terminal.h`): a state, and a value from 0 through 100 or -1 when the program gave
 * none. `ESC ] 9 ; 4 ; 1 ST` without a value is `set` at 0, and values above 100 are 100.
 *
 * What to show is {@link ProgressIndicator}'s job. It follows the Ghostty app (`src/apprt/gtk/class/surface.zig`,
 * `setProgressReport`): every report shows until the next one, and a program that sends none for 15 seconds loses
 * its progress, so a program that stalled or exited without removing it leaves nothing behind.
 */

import { GhosttyTerminalProgressState } from "../../wasm/abi.ts";
import { offsetOf, readU8, readU32 } from "../../wasm/memory.ts";

/**
 * `remove` hides the progress. `set` shows `value`. `error` shows that the work failed, at `value` if given.
 * `indeterminate` shows work with no measure. `pause` shows paused work, at `value` if given.
 */
export type ProgressState = Lowercase<keyof typeof GhosttyTerminalProgressState>;

/** One progress report, as the program sent it. */
export interface TerminalProgress {
  readonly state: ProgressState;
  /** Percent, 0 through 100, or null when the program gave none. */
  readonly value: number | null;
}

/** No progress shown. */
export const NO_PROGRESS: TerminalProgress = Object.freeze({ state: "remove", value: null });

const stateNames = new Map<number, ProgressState>(
  Object.entries(GhosttyTerminalProgressState).map(([name, value]) => [value, name.toLowerCase() as ProgressState]),
);

/** Read the `GhosttyTerminalProgressReport` at `pointer`; null for a state this module doesn't know. */
export function readProgressReport(memory: WebAssembly.Memory, pointer: number): TerminalProgress | null {
  const state = stateNames.get(readU32(memory, pointer + offsetOf("GhosttyTerminalProgressReport", "state")));
  if (!state) return null;
  const progress = (readU8(memory, pointer + offsetOf("GhosttyTerminalProgressReport", "progress")) << 24) >> 24;
  return { state, value: progress < 0 ? null : progress };
}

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
