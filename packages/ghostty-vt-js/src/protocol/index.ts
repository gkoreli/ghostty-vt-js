/**
 * Terminal session wire protocol — the contract between a browser terminal and
 * whatever host owns its PTY.
 *
 * ## Why this lives in the library (the shared session-protocol design)
 *
 * The geometry authority model only holds if *both* endpoints implement it the
 * same way. When each consumer hand-rolls the frames, "who decides the size"
 * gets answered N times with N bugs — the dropped-resize frame that started
 * the geometry-authority design was exactly that. So the frame types and the authority rules ship
 * from here, and consumers re-export rather than mirror them.
 *
 * ## The authority rules encoded below
 *
 * 1. **The host decides geometry; clients propose.** `attach` and `viewport`
 *    carry a *proposal* (what the client's host box can hold). The host
 *    arbitrates across attached clients and answers with `geometry`, which is
 *    the only frame a client may apply to its engine (the geometry-authority design,
 *    following tmux: clients report, server decides, server is the sole writer
 *    of the pty `winsize`).
 * 2. **The proposal rides the attach frame.** Not a separate message sent
 *    "once connected" — that is precisely the frame that got dropped before a
 *    socket existed. One round trip, no window in which the host has to invent
 *    a default.
 * 3. **Geometry decisions travel in-band**, in the same ordered stream as
 *    `output`. A client applies frames in arrival order, so a resize lands
 *    exactly where it belongs relative to the bytes it applies to — no
 *    separate control channel to race the data.
 * 4. **Replay is state, not a byte fragment.** `attached` carries either an
 *    engine snapshot, the terminal's complete state, to a client that runs the
 *    host's libghostty-vt version and asked for one (`attach.engine`, ADR-032
 *    decision 4), or a `replay`, a self-contained VT sequence that rebuilds
 *    the screen on any terminal (the replay design). A raw scrollback slice can
 *    begin mid escape sequence and carries none of the mode/SGR/cursor state
 *    its discarded prefix established.
 * 5. **A watcher sees and never acts.** A client that attaches with `watch`
 *    receives the decided grid, the replay and every frame after them, and
 *    nothing it sends reaches the pty: its `input` and `kill` are dropped, and
 *    its proposals never count, even when it is the only client attached. The
 *    grid is decided by the attached clients that are not watchers; with none
 *    attached it stays as they last left it (the spawn size if none has
 *    attached yet). Zellij's watchers behave the same way (`zellij watch`,
 *    0.44.0), and tmux likewise keeps a window's size when no client counts
 *    (`resize.c`, `recalculate_size`).
 * 6. **Nothing goes missing unnoticed.** A client that names itself with
 *    `attach.viewer` keeps that name across connections. It numbers what is
 *    typed (`input.seq`). The host confirms each contiguous prefix after the
 *    PTY adapter accepts it (`inputApplied`). When acceptance is uncertain,
 *    a reconnect discards the unconfirmed run and reports the loss.
 *    The host numbers the session's frames for it (`position`), so a
 *    missing one shows. Its new connection replaces the lost one, which would
 *    otherwise still count as a viewer. Without `viewer` nothing changes.
 *    {@link SessionViewer} is the client's side of this rule, and the session
 *    host in `/server` is the other.
 * 7. **A viewer that falls behind skips ahead.** A socket hides how much is
 *    still on its way, so a viewer says what its terminal has applied
 *    (`applied`), as often as the host asks (`attached.confirmEvery`). For one
 *    that is too far behind the host stops sending, and once the rest has
 *    arrived it sends a new `attached` on the same connection: the screen as it
 *    is now. The other viewers never wait for it. tmux does the same for a
 *    terminal that can't keep up (`tty.c`, `tty_block_maybe`).
 * 8. **Typing belongs to one grant of control.** A named viewer resumes
 *    only within the same input scope. Leaving it retires any pending run.
 *    The host binds control to a connection outside the protocol.
 * 9. **Output is one ordered stream of bytes.** A client that can write raw
 *    bytes and replay VT bytes asks for both. Base64 keeps the frames JSON.
 *    Other clients receive a streaming UTF-8 projection. Never give one a
 *    snapshot containing the first half of a character it will receive whole.
 */

export {
  SessionViewer,
  type AttachRequest,
  type SessionViewerOptions,
  type ViewerConnection,
  type ViewerInputSource,
} from './viewer.ts';

/** A cell grid. Only rows and columns participate in geometry arbitration. */
export interface TerminalGrid {
  readonly cols: number;
  readonly rows: number;
}

/**
 * How a host reconciles proposals when several clients are attached to one
 * session. The names and their meaning are tmux's `window-size` option's.
 */
export type GeometryPolicy =
  /** The client in use wins: the last one opened, typed in or resized. tmux's default, and ours. */
  | 'latest'
  /** Smallest proposal wins, the only policy under which every client shows the whole grid. */
  | 'smallest'
  /** Largest proposal wins; smaller clients see a cropped view. */
  | 'largest'
  /** Ignore proposals; geometry is set out of band. */
  | 'manual';

/** One measured cell in device pixels, for size reports only. */
export interface CellPixels {
  readonly width: number;
  readonly height: number;
}

/** A client that can leave replies to the session asks on attach, and waits for confirmation in `attached`. */
export interface QueryProposal {
  readonly canDeferQueries?: boolean;
  readonly cellPixels?: CellPixels;
}

/** A remembered typing sequence. Its label can only be compared across screens. It conveys no permission. */
export type InputScope =
  | { readonly kind: 'watch' }
  | { readonly kind: 'shared' | 'granted'; readonly id: string };

/** Client → host. */
export type TerminalClientFrame =
  /**
   * Attach to a session, carrying the client's geometry proposal. The
   * proposal is mandatory: a host must never have to invent a default
   * (rule 2 above). `watch` attaches a watcher (rule 5), whose proposal
   * never counts. A client's first attach fixes it, so attaching again cannot
   * make a watcher type. `engine` is the libghostty-vt version the client
   * restores snapshots with (`Terminal.engineVersion`); a host that runs the
   * same one answers with a snapshot (rule 4).
   */
  | (QueryProposal & {
      readonly kind: 'attach';
      readonly sessionId: string;
      readonly viewport: TerminalGrid;
      readonly watch?: boolean;
      readonly engine?: string;
      /** The client's own name, random and the same on each of its connections (rule 6). */
      readonly viewer?: string;
      /** Understands input scopes and live revocation (rule 8). Required for a grant of control. */
      readonly canScopeInput?: boolean;
      /** Accepts base64 VT replays and output as well as text (rule 9). */
      readonly canReceiveBytes?: boolean;
    })
  /** A new proposal (host box resized, font changed). Still only a proposal. */
  | { readonly kind: 'viewport'; readonly viewport: TerminalGrid; readonly cellPixels?: CellPixels }
  /** User input and query responses. The host writes text as UTF-8 unless the producer marks raw bytes. */
  | {
      readonly kind: 'input';
      readonly data: string;
      /** Legacy mouse input only. One byte per character. Never numbered or replayed. */
      readonly binary?: true;
      /** The number of this piece of typing, from 1 (rule 6). Mouse and focus reports have none: they are not worth sending late. */
      readonly seq?: number;
    }
  /** The client's terminal has applied every frame up to `position` (rule 7). Only for a host that asked (`confirmEvery`). */
  | { readonly kind: 'applied'; readonly position: number }
  /** Terminate the session's process. */
  | { readonly kind: 'kill' };

/** What a frame of the session tells a client that sent `viewer` (rule 6). An application that merges or drops frames omits both. */
interface Numbered {
  /** The frame's number in the session, one more than the frame before it. `attached` has the last one its screen includes. */
  readonly position?: number;
  /** Last contiguous `input.seq` accepted by the PTY adapter, when it changed. */
  readonly inputApplied?: number;
}

/** In `attached`, null means there is no safe input position to resume.
 * On reconnect discard pending typing and restart numbering at one.
 * This includes a new session, a forgotten viewer and an uncertain PTY write. */
interface Attached extends Omit<Numbered, 'inputApplied'> {
  readonly inputApplied?: number | null;
  /** Compare with the previous screen before resuming typing. Absent on older hosts. */
  readonly inputScope?: InputScope;
  /**
   * Send `applied` for this frame, and then each time this many UTF-16 code units of output have been applied since the
   * last one (rule 7).
   */
  readonly confirmEvery?: number;
}

/** Host → client. */
export type TerminalServerFrame =
  /**
   * Attach accepted. `geometry` is the decided grid (already applied to the
   * pty); `snapshot` or `replay` is the current terminal (rule 4). Both are
   * authoritative — the client adopts `geometry` even if it disagrees with
   * its own proposal. Another one on the same connection replaces the screen
   * of a client that fell behind (rule 7).
   */
  | (Attached & {
      readonly kind: 'attached';
      /** Leave program queries to the session. Absent on older hosts. */
      readonly deferQueries?: boolean;
      readonly sessionId: string;
      readonly geometry: TerminalGrid;
      /** A VT sequence that rebuilds the screen, for a client that did not ask for a snapshot or runs another engine. */
      readonly replay: string;
      /** Absent for text. A base64 replay contains VT bytes, including any unfinished code point. */
      readonly encoding?: 'base64';
      readonly snapshot?: undefined;
    })
  | (Attached & {
      readonly kind: 'attached';
      /** Leave program queries to the session. Absent on older hosts. */
      readonly deferQueries?: boolean;
      readonly sessionId: string;
      readonly geometry: TerminalGrid;
      /** Ghostty's snapshot of the host's terminal, base64 ({@link snapshotFromWire}), for `Terminal.restore`. */
      readonly snapshot: string;
      readonly replay?: undefined;
      readonly encoding?: undefined;
    })
  /**
   * The decided grid changed (this client's proposal was accepted, another
   * client attached, or policy re-arbitrated). Ordered with `output`.
   */
  | (Numbered & { readonly kind: 'geometry'; readonly geometry: TerminalGrid })
  /** PTY output. Absent encoding means text. Count `data.length` on the wire for pacing in either form. */
  | (Numbered & { readonly kind: 'output'; readonly data: string; readonly encoding?: 'base64' })
  /** The process exited. */
  | (Numbered & { readonly kind: 'exit'; readonly code: number | null })
  /** This connection now watches. Only this viewer receives the last accepted prefix. Its screen stays put. */
  | { readonly kind: 'control-revoked'; readonly inputApplied: number }
  /** Protocol or session error; the client may surface it in-band. */
  | { readonly kind: 'error'; readonly message: string };

/**
 * Arbitrate a decided grid from the currently attached clients' proposals.
 *
 * @param proposals Proposals of every attached client, in the order the clients
 *   were last used (the last entry is the one in use).
 * @param policy Defaults to `latest`.
 * @returns The decided grid, or `null` for manual geometry or no proposals.
 */
export function arbitrateGeometry(
  proposals: readonly TerminalGrid[],
  policy: GeometryPolicy = 'latest',
): TerminalGrid | null {
  if (policy === 'manual' || proposals.length === 0) return null;
  if (proposals.length === 1) return { ...proposals[0] };

  switch (policy) {
    case 'largest':
      return {
        cols: Math.max(...proposals.map((p) => p.cols)),
        rows: Math.max(...proposals.map((p) => p.rows)),
      };
    case 'latest':
      return { ...proposals.at(-1)! };
    case 'smallest':
      return {
        cols: Math.min(...proposals.map((p) => p.cols)),
        rows: Math.min(...proposals.map((p) => p.rows)),
      };
  }
}

type Base64Bytes = { toBase64?: () => string };
type Base64Decoder = { fromBase64?: (text: string) => Uint8Array };

/** Encode bytes as base64 so the frame stays JSON. */
export function bytesToWire(bytes: Uint8Array): string {
  const native = (bytes as Base64Bytes).toBase64;
  if (typeof native === 'function') return native.call(bytes);
  let binary = '';
  // In chunks: String.fromCharCode takes its bytes as arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Decode the bytes of a snapshot, VT replay or output packet. */
export function bytesFromWire(text: string): Uint8Array {
  const native = (Uint8Array as Base64Decoder).fromBase64;
  if (typeof native === 'function') return native(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export { bytesToWire as snapshotToWire, bytesFromWire as snapshotFromWire };

/** True when two grids are the same size. */
export function gridEquals(a: TerminalGrid | null, b: TerminalGrid | null): boolean {
  if (!a || !b) return a === b;
  return a.cols === b.cols && a.rows === b.rows;
}
