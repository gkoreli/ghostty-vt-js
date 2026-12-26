import type { TerminalClientFrame, TerminalServerFrame } from "../protocol/index.ts";

type Exit = Extract<TerminalServerFrame, { kind: "exit" }>;

/** An exit closes the process side exactly once. The mirror may still receive trailing bytes
 * and viewers may still acknowledge, reconnect and inspect it until the host is disposed. */
export class SessionLifecycle {
  private state: "running" | Exit | "disposed" = "running";

  get running(): boolean { return this.state === "running"; }
  get disposed(): boolean { return this.state === "disposed"; }
  get exit(): Exit | undefined { return typeof this.state === "object" ? this.state : undefined; }

  accepts(kind: TerminalClientFrame["kind"]): boolean {
    return this.running || (!this.disposed && (kind === "attach" || kind === "applied"));
  }

  end(code: number | null): Exit | undefined {
    if (!this.running) return;
    return this.state = Object.freeze({ kind: "exit", code });
  }

  dispose(): void { this.state = "disposed"; }
}
