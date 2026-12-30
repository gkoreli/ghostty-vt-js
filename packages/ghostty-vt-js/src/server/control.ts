import type { PasteInput } from "../domain/input.ts";
import type { TerminalClient } from "./index.ts";
import type { HostedInputResult, SessionInput } from "./input.ts";

/** A revoked grant cannot write, even when the session is still running. */
export type ControlledInputResult = HostedInputResult | { readonly kind: "revoked" };

/** A stale decision sends nothing. Inspect the new situation before deciding again. */
export type GuardedInputResult = ControlledInputResult | { readonly kind: "stale" };

/** A local sender for one observed moment. A PTY write attempt retires all senders for that moment. */
export interface GuardedInput {
  (input: PasteInput, options: { readonly allowUnsafe: boolean }): GuardedInputResult;
  (input: SessionInput): GuardedInputResult;
}

/**
 * One grant of control on one host. Keep it across a writer's reconnects.
 * Give a local caller just its sendInput function, or bind it to a TerminalClient.
 * The application decides when control ends and whether grants may overlap.
 */
export interface SessionControl {
  sendInput(input: PasteInput, options: { readonly allowUnsafe: boolean }): ControlledInputResult;
  sendInput(input: SessionInput): ControlledInputResult;
  /** Permanently stop this grant's input. Attached clients keep watching. Safe to repeat. */
  revoke(): void;
}

/** The host compares grants by identity. No part of a grant comes from a frame. */
export interface Control {
  readonly kind: "shared" | "watch" | "granted";
  readonly revoked: boolean;
}

const shared: Control = Object.freeze({ kind: "shared", revoked: false });
const watcher: Control = Object.freeze({ kind: "watch", revoked: false });

/** A connection can lose its grant, never acquire another one. A new grant needs a new connection. */
export class Controls {
  private readonly grants = new WeakMap<SessionControl, Control>();
  private readonly connections = new WeakMap<TerminalClient, Control>();

  lookup(grant: SessionControl): Control | undefined {
    return this.grants.get(grant);
  }

  create(
    input: (grant: Control, action: SessionInput, allowUnsafe: boolean) => ControlledInputResult,
    revoke: (grant: Control) => void,
  ): SessionControl {
    const grant = { kind: "granted" as const, revoked: false };
    const control: SessionControl = {
      sendInput: (action, options?: { readonly allowUnsafe: boolean }) =>
        input(grant, action, options?.allowUnsafe === true),
      revoke: () => {
        if (grant.revoked) return;
        grant.revoked = true;
        revoke(grant);
      },
    };
    this.grants.set(control, grant);
    return Object.freeze(control);
  }

  /** Undefined rejects a foreign or retired grant before it can displace a live viewer. */
  bind(client: TerminalClient, watch: boolean): Control | undefined {
    const bound = this.connections.get(client);
    if (bound) return bound.revoked ? undefined : bound;

    // An empty lookup in a control table must never fall back to shared input.
    const { control } = client;
    const authority = control == null ? ("control" in client ? watcher : shared) : this.lookup(control);
    if (!authority || authority.revoked) return;
    const effective = watch ? watcher : authority;
    this.connections.set(client, effective);
    return effective;
  }
}
