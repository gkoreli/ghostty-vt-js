/**
 * The engine's shell integration event (`GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT`, `GhosttyTerminalSemanticPrompt` in
 * `terminal.h`) read into a {@link ShellStep} (`../../domain/shell.ts`, ADR-035). The engine parses OSC 133, decodes
 * the command line the shell sends, and marks every cell before it calls; the event and its strings are only valid
 * during the call, so this copies them out (vt/effects.ts rule 4).
 */

import { GhosttyTerminalSemanticPromptLayout, GhosttySemanticPromptKind, GhosttySemanticPromptPromptKind } from "../../wasm/abi.ts";
import { readI32, readString, readU8, readU32 } from "../../wasm/memory.ts";
import type { PromptKind, ShellStep } from "../../domain/shell.ts";

const promptKinds = new Map<number, PromptKind>(
  Object.entries(GhosttySemanticPromptPromptKind).map(([name, value]) => [value, name.toLowerCase() as PromptKind]),
);

/** Read the `GhosttyTerminalSemanticPrompt` at `pointer`; null for a kind this module doesn't know. */
export function readShellStep(memory: WebAssembly.Memory, pointer: number): ShellStep | null {
  const field = (name: keyof typeof GhosttyTerminalSemanticPromptLayout.offset) => pointer + GhosttyTerminalSemanticPromptLayout.offset[name];
  switch (readU32(memory, field("kind"))) {
    case GhosttySemanticPromptKind.PROMPT_START:
      return { kind: "prompt", prompt: promptKinds.get(readU32(memory, field("prompt_kind"))) ?? "primary" };
    case GhosttySemanticPromptKind.INPUT_START:
      return { kind: "input" };
    case GhosttySemanticPromptKind.OUTPUT_START:
      return { kind: "output", commandLine: readString(memory, field("command")) || null };
    case GhosttySemanticPromptKind.COMMAND_END:
      return {
        kind: "end",
        exitCode: readU8(memory, field("has_exit_code")) !== 0 ? readI32(memory, field("exit_code")) : null,
        error: readString(memory, field("error")) || null,
      };
    default:
      return null;
  }
}
