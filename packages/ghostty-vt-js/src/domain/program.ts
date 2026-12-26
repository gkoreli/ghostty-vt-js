/** OSC 7501. IDs are scoped to a program, independent of command IDs. All strings are untrusted. */
export interface ProgramStatus {
  /** Empty for the root. A clear removes the record and its descendants. */
  readonly id: string;
  readonly state: "idle" | "working" | "blocked" | "done" | "error" | "clear";
  readonly kind: "none" | "permission" | "question" | "auth";
  /** A percentage or null if unknown. */
  readonly progress: number | null;
  readonly app: string;
  readonly title: string;
  readonly message: string;
}

/** A request for attention, never permission to show a system notification. */
export interface NotificationRequest {
  readonly title: string;
  readonly body: string;
}

/**
 * Current program records in update order (terminal.h, GhosttyTerminalProgramStatusFn).
 * Replace whole reports. Resolve inheritance on read so changing a parent also changes its children.
 */
export class ProgramStatuses {
  private readonly records = new Map<string, ProgramStatus>();

  report(status: ProgramStatus): void {
    const { id } = status;
    this.records.delete(id);
    if (status.state === "clear") {
      if (!id) this.records.clear();
      else for (const key of this.records.keys()) if (key.startsWith(id + "/")) this.records.delete(key);
      return;
    }
    this.records.set(id, status);
    if (this.records.size > 256) this.records.delete(this.records.keys().next().value!);
  }

  /** The shell regained control or the process exited. Completed results remain available. */
  end(): void {
    for (const [id, status] of this.records) {
      if (status.state === "working" || status.state === "blocked") this.records.delete(id);
    }
  }

  values(): readonly ProgramStatus[] {
    return Array.from(this.records.values(), (status) => {
      if (status.app) return status;
      let id = status.id;
      while (id) {
        id = id.substring(0, id.lastIndexOf("/"));
        const app = this.records.get(id)?.app;
        if (app) return Object.freeze({ ...status, app });
      }
      return status;
    });
  }
}
