/**
 * What the browser terminal does with a program's clipboard write (OSC 52, OSC 1337 Copy, OSC 5522; `vt/clipboard.ts`).
 *
 * The page decides, through `ITerminalOptions.allowClipboardWrite`; without it, no write happens. Ghostty's
 * guide asks embedders to ask the person unless a grant exists (`guides/effects.md`, "Clipboard writes"), but the engine
 * needs its answer before the callback returns and a browser can't block on a prompt. So the decision may be a promise:
 * the program is answered `denied` at once (only OSC 5522 hears it, as EPERM) and the value is written when the
 * promise resolves true. A click that resolves it is the user activation Firefox and Safari require for a write
 * (https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText#security_considerations).
 *
 * A browser has one clipboard, so writes to the X11 `selection` and `primary` are `unsupported`, and so is every
 * write in a page without `navigator.clipboard` (an insecure context). Representations other than the Clipboard API's
 * mandatory types, text/plain, text/html and image/png (https://w3c.github.io/clipboard-apis/#mandatory-data-types-x),
 * are left out; a write with none of them is `unsupported`.
 */

import type { ClipboardContent, ClipboardWrite, ClipboardWriteResult } from "../domain/clipboard.ts";

/** A clipboard write, as the page is asked about it. */
export interface ClipboardWriteRequest {
  /** Every representation of the value. Empty asks to clear the clipboard. */
  readonly contents: readonly ClipboardContent[];
  /** The text/plain representation as text, or null when there is none. */
  readonly text: string | null;
  /** The writing program's name when the protocol carries one (OSC 5522 can), else "". */
  readonly program: string;
}

/**
 * The page's decision on a clipboard write: true to write now, false to refuse, or a promise to decide later (a
 * prompt). It is called while the engine waits, so it must return at once and must not write to the terminal.
 */
export type AllowClipboardWrite = (request: ClipboardWriteRequest) => boolean | Promise<boolean>;

/** The part of `navigator.clipboard` a write uses. */
export type SystemClipboard = Pick<Clipboard, "write" | "writeText">;

const MANDATORY_TYPES = new Set(["text/plain", "text/html", "image/png"]);

/** A MIME type without its parameters, lowercase: "text/plain;charset=utf-8" is "text/plain". */
function essence(mime: string): string {
  return mime.split(";")[0]!.trim().toLowerCase();
}

/** The page's clipboard, or undefined where there is none (outside a browser, or an insecure context). */
export function systemClipboard(): SystemClipboard | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.clipboard;
}

/** Decide a write and start it, answering the engine at once. */
export function decideClipboardWrite(
  write: ClipboardWrite,
  allow: AllowClipboardWrite | undefined,
  clipboard: SystemClipboard | undefined,
): ClipboardWriteResult {
  if (!allow || !clipboard || write.location !== "standard") return "unsupported";
  const contents = write.contents.filter((content) => MANDATORY_TYPES.has(essence(content.mime)));
  if (write.contents.length > 0 && contents.length === 0) return "unsupported";
  const plain = contents.find((content) => essence(content.mime) === "text/plain");
  const request: ClipboardWriteRequest = { contents, text: plain ? new TextDecoder().decode(plain.data) : null, program: write.program };

  const decision = allow(request);
  if (decision === true) {
    void writeToClipboard(clipboard, request.contents);
    return "success";
  }
  if (decision !== false) {
    void Promise.resolve(decision).then(
      (allowed) => (allowed ? writeToClipboard(clipboard, request.contents) : undefined),
      (error: unknown) => console.warn("browser-terminal: allowClipboardWrite failed", error),
    );
  }
  return "denied";
}

/**
 * Write every representation of one value together: text alone through writeText, more through one ClipboardItem,
 * none as a clear. A failure is a warning: the program or the person has nobody else to tell.
 */
export async function writeToClipboard(clipboard: SystemClipboard, contents: readonly ClipboardContent[]): Promise<void> {
  try {
    if (contents.length === 0) return await clipboard.writeText("");
    if (contents.length === 1 && essence(contents[0]!.mime) === "text/plain") return await clipboard.writeText(new TextDecoder().decode(contents[0]!.data));
    const item = Object.fromEntries(contents.map((content) => {
      const type = essence(content.mime);
      return [type, new Blob([content.data as Uint8Array<ArrayBuffer>], { type })];
    }));
    await clipboard.write([new ClipboardItem(item)]);
  } catch (error) {
    console.warn("browser-terminal: clipboard write failed", error);
  }
}
