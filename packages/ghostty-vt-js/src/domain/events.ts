/**
 * What a program tells its terminal besides text, as values (ADR-033 decision 2). The engine hears each one while it
 * parses; `HeadlessTerminal.onEvent` passes it on.
 */
import type { NotificationRequest, ProgramStatus } from "./program.ts";
import type { TerminalProgress } from "./progress.ts";
import type { Command, ShellStep } from "./shell.ts";

export type TerminalEvent =
  /** The title changed (OSC 0 and 2). A full reset clears it. */
  | { readonly type: "title"; readonly title: string }
  /** The raw directory report changed (OSC 7, 9;9 or 1337). Empty when cleared, including by RIS. */
  | { readonly type: "working-directory"; readonly workingDirectory: string }
  | { readonly type: "bell" }
  /** OSC 7501 as sent, before any parent application name is inherited. */
  | { readonly type: "program-status"; readonly status: ProgramStatus }
  /** OSC 9 / 777. The host decides whether to display anything. */
  | { readonly type: "notification"; readonly notification: NotificationRequest }
  /** OSC 9;4, each report as sent. `ProgressIndicator` decides from them what to show, and for how long. */
  | { readonly type: "progress"; readonly progress: TerminalProgress }
  /** The shell reached another step of a command (OSC 133). */
  | { readonly type: "shell-step"; readonly step: ShellStep }
  /** A command ended. It comes after the step that ended it. */
  | { readonly type: "command"; readonly command: Command };
