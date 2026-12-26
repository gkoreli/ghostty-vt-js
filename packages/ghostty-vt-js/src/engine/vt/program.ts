import type { NotificationRequest, ProgramStatus } from "../../domain/program.ts";
import {
  GhosttyTerminalDesktopNotificationLayout,
  GhosttyTerminalProgramStatusLayout,
  GhosttyProgramStatusKind,
  GhosttyProgramStatusState,
} from "../../wasm/abi.ts";
import { readString, readU32 } from "../../wasm/memory.ts";

const states = new Map<number, ProgramStatus["state"]>(Object.entries(GhosttyProgramStatusState).map(([key, n]) => [n, key.toLowerCase() as ProgramStatus["state"]]));
const kinds = new Map<number, ProgramStatus["kind"]>(Object.entries(GhosttyProgramStatusKind).map(([key, n]) => [n, key.toLowerCase() as ProgramStatus["kind"]]));

/** Ghostty has already validated and decoded the report. All seven fields are borrowed. */
export function readProgramStatus(memory: WebAssembly.Memory, pointer: number): ProgramStatus | null {
  const field = (name: keyof typeof GhosttyTerminalProgramStatusLayout.offset) => pointer + GhosttyTerminalProgramStatusLayout.offset[name];
  const state = states.get(readU32(memory, field("state")));
  const kind = kinds.get(readU32(memory, field("kind")));
  if (!state || !kind) return null;
  const progress = new DataView(memory.buffer).getInt8(field("progress"));
  return Object.freeze({
    state, kind, progress: progress < 0 ? null : progress,
    id: readString(memory, field("id")), app: readString(memory, field("app")),
    title: readString(memory, field("title")), message: readString(memory, field("message")),
  });
}

export function readNotification(memory: WebAssembly.Memory, pointer: number): NotificationRequest {
  return Object.freeze({
    title: readString(memory, pointer + GhosttyTerminalDesktopNotificationLayout.offset.title),
    body: readString(memory, pointer + GhosttyTerminalDesktopNotificationLayout.offset.body),
  });
}
