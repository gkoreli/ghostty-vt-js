// Portions originally derived from coder/ghostty-web (MIT — see ../browser-terminal/LICENSE):
//   https://github.com/coder/ghostty-web/blob/6a1a50df5b4f6b34d1b1de10fad3a0fc811bfbc0/lib/event-emitter.ts
// Substantially rewritten since; this file is ours and does not track that project.
// Modified: typed listeners and stable delivery across subscription changes.

/** What a subscription returns: `dispose()` ends it. */
export interface IDisposable {
  dispose(): void;
}

/** Subscribe a listener to one kind of event. */
export type IEvent<T> = (listener: (arg: T) => void) => IDisposable;

export class EventEmitter<T> {
  // Replace the list only on subscription changes. Each fire visits exactly the
  // registrations it started with, even when a listener fires another event.
  private listeners: readonly { listener: (arg: T) => void }[] = [];

  fire(arg: T): void {
    for (const { listener } of this.listeners) {
      listener(arg);
    }
  }

  event: IEvent<T> = (listener: (arg: T) => void) => {
    const entry = { listener };
    this.listeners = [...this.listeners, entry];
    return {
      dispose: () => {
        const index = this.listeners.indexOf(entry);
        if (index >= 0) {
          this.listeners = this.listeners.toSpliced(index, 1);
        }
      },
    };
  };

  dispose(): void {
    this.listeners = [];
  }
}
