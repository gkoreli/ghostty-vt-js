import { randomId } from "../protocol/identity.ts";
import type { InputScope } from "../protocol/index.ts";
import type { Control } from "./control.ts";
import type { TerminalClient } from "./index.ts";

/** What the host knows of one viewer. A viewer with a name keeps it across its connections. */
export interface Viewer {
  /** The connection it uses now. */
  client: TerminalClient;
  readonly control: Control;
  /** A fresh label survives a lost reset frame. Never reuse one after forgetting an accepted prefix. */
  readonly inputScope: InputScope;
  /** Last contiguous sequence accepted by the PTY adapter. */
  applied: number;
  /** Last sequence acknowledged to the viewer. */
  told: number;
  /** A failed write blocks the current run. A new attachment must discard it before resuming. */
  typing: "ready" | "blocked" | "reset";
  /** Only a synchronous callback can add input while a numbered write is in progress. */
  writing: boolean;
  deferred?: (() => void)[];
  /** When it was last used, counted in uses of the session. */
  used: number;
  /** It says what its terminal has applied. An older client never does, so its pace is unknown. */
  confirms: boolean;
}

/** How many viewers are remembered. One that was forgotten is told that the session does not know it. */
const REMEMBERED_MOST = 256;

/** The viewers of a session by the names they give themselves (the protocol's rule 6), and the order they were used in. */
export class Viewers {
  private readonly byName = new Map<string, Viewer>();
  private uses = 0;

  /** Opening a viewer counts as use. Starting a fresh typing sequence keeps its place. */
  meet(client: TerminalClient, control: Control, previous?: Viewer): Viewer {
    const inputScope: InputScope = control.kind === "watch"
      ? { kind: "watch" }
      : { kind: control.kind, id: randomId() };
    return {
      client, control, applied: 0, told: 0, typing: "ready", writing: false,
      inputScope: Object.freeze(inputScope),
      used: previous?.used ?? ++this.uses, confirms: previous?.confirms ?? false,
    };
  }

  /** Remember the latest connection. Even a known viewer can have an unsafe typing run. */
  connect(name: string, client: TerminalClient, control: Control): { viewer: Viewer; resumeTyping: boolean; replaced: TerminalClient | undefined } {
    const known = this.byName.get(name);
    // Preserve geometry priority and delivery history across a handoff. Give the new
    // writer its own sequence so an old write returning later cannot advance it.
    const blocked = known?.control === control && known.typing === "blocked";
    const viewer = known?.control === control && !blocked ? known : this.meet(client, control, known);
    const replaced = known?.client === client ? undefined : known?.client;
    viewer.client = client;
    // A throw cannot tell us whether the PTY took the bytes. Use the existing
    // "no resumable input" handshake. If that frame is lost, repeat it on the
    // next connection until a viewer confirms the screen or starts fresh typing.
    if (blocked) viewer.typing = "reset";
    // To the end of the map: its order is by the last connection.
    this.byName.delete(name);
    this.byName.set(name, viewer);
    if (this.byName.size > REMEMBERED_MOST) this.byName.delete(this.byName.keys().next().value!);
    return { viewer, resumeTyping: known === viewer && viewer.typing !== "reset", replaced };
  }

  /** Someone uses this viewer now. False when it was the last one used already. */
  use(viewer: Viewer): boolean {
    if (viewer.used === this.uses && this.uses > 0) return false;
    viewer.used = ++this.uses;
    return true;
  }
}
