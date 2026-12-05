/**
 * Shell integration as values (ADR-035): the steps a shell reports with OSC 133 (`terminal.h`,
 * `GhosttyTerminalSemanticPrompt`), and the commands they make. The engine parses the sequences, marks every cell as
 * prompt, input or output, and reports each step; this module only gives the steps a shape and assembles commands.
 * No engine, no DOM, no clock: the time of each step comes in with it.
 */

/** Which prompt a shell starts drawing (`GhosttySemanticPromptPromptKind`). */
export type PromptKind = 'primary' | 'right' | 'continuation' | 'secondary';

/**
 * One step of a command, as the shell reports it. Each command goes through four, in order: the prompt starts
 * (OSC 133 A), input starts (B), output starts (C), the command ends (D). Shells differ in what they send: many send
 * no command line or exit code, some skip steps, and a shell may start the same prompt again when it redraws it.
 */
export type ShellStep =
  | { readonly kind: 'prompt'; readonly prompt: PromptKind }
  | { readonly kind: 'input' }
  /** The command started running; `commandLine` is what the shell sent of it, decoded, or null. */
  | { readonly kind: 'output'; readonly commandLine: string | null }
  /** The command finished; `exitCode` is null when the shell sent none (an exit code can be negative). */
  | { readonly kind: 'end'; readonly exitCode: number | null; readonly error: string | null };

/** A command that ran and ended: its command line, how it ended, and when, in the caller's milliseconds. */
export interface Command {
  readonly commandLine: string | null;
  readonly exitCode: number | null;
  readonly error: string | null;
  readonly startedAt: number;
  readonly endedAt: number;
}

/** The command running now, if any. A value: {@link nextCommand} returns a new one. */
export interface CommandState {
  readonly running: { readonly commandLine: string | null; readonly startedAt: number } | null;
}

/** No command running. */
export const NO_COMMAND: CommandState = { running: null };

/**
 * The command state after a step at `time`, and the command it ended, if it ended one.
 *
 * - An output step starts a command. One that was running and never reported its end is dropped: the shell skipped
 *   a step, and there is no end to report for it.
 * - An end step ends the running command. With nothing running it ends nothing: the shell ran no command, as when
 *   the person pressed Enter on an empty line or cancelled at the prompt (the spec's D without C).
 * - Prompt and input steps change nothing: a prompt may be drawn again for the same command line.
 */
export function nextCommand(state: CommandState, step: ShellStep, time: number): { readonly state: CommandState; readonly ended: Command | null } {
  switch (step.kind) {
    case 'output':
      return { state: { running: { commandLine: step.commandLine, startedAt: time } }, ended: null };
    case 'end': {
      const running = state.running;
      if (!running) return { state, ended: null };
      return {
        state: NO_COMMAND,
        ended: { commandLine: running.commandLine, exitCode: step.exitCode, error: step.error, startedAt: running.startedAt, endedAt: time },
      };
    }
    default:
      return { state, ended: null };
  }
}
