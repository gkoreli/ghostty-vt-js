/**
 * The engine's shell integration event (`GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT`, `GhosttyTerminalSemanticPrompt` in
 * `terminal.h`) read into a {@link ShellStep} (`../../domain/shell.ts`, ADR-035). The engine parses OSC 133, decodes
 * the command line the shell sends, and marks every cell before it calls; the event and its strings are only valid
 * during the call, so this copies them out (vt/effects.ts rule 4).
 */

import { GhosttySemanticPromptKind, GhosttySemanticPromptPromptKind } from "../../wasm/abi.ts";
import { offsetOf, readI32, readU8, readU32, type FieldName } from "../../wasm/memory.ts";
import type { PromptKind, ShellStep } from "../../domain/shell.ts";

const promptKinds = new Map<number, PromptKind>(
  Object.entries(GhosttySemanticPromptPromptKind).map(([name, value]) => [value, name.toLowerCase() as PromptKind]),
);

/** The UTF-8 `GhosttyString` at `pointer`, copied, or null when it is empty. */
function readString(memory: WebAssembly.Memory, pointer: number): string | null {
  const data = readU32(memory, pointer + offsetOf("GhosttyString", "ptr"));
  const length = readU32(memory, pointer + offsetOf("GhosttyString", "len"));
  if (length === 0 || data === 0) return null;
  return new TextDecoder().decode(new Uint8Array(memory.buffer, data, length));
}

/** Read the `GhosttyTerminalSemanticPrompt` at `pointer`; null for a kind this module doesn't know. */
export function readShellStep(memory: WebAssembly.Memory, pointer: number): ShellStep | null {
  const field = (name: FieldName<"GhosttyTerminalSemanticPrompt">) => pointer + offsetOf("GhosttyTerminalSemanticPrompt", name);
  switch (readU32(memory, field("kind"))) {
    case GhosttySemanticPromptKind.PROMPT_START:
      return { kind: "prompt", prompt: promptKinds.get(readU32(memory, field("prompt_kind"))) ?? "primary" };
    case GhosttySemanticPromptKind.INPUT_START:
      return { kind: "input" };
    case GhosttySemanticPromptKind.OUTPUT_START:
      return { kind: "output", commandLine: readString(memory, field("command")) };
    case GhosttySemanticPromptKind.COMMAND_END:
      return {
        kind: "end",
        exitCode: readU8(memory, field("has_exit_code")) !== 0 ? readI32(memory, field("exit_code")) : null,
        error: readString(memory, field("error")),
      };
    default:
      return null;
  }
}
