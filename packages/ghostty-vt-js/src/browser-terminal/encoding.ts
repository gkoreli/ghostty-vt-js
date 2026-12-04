/**
 * Bytes bound for the pty, as the string `onData` carries.
 *
 * `onData` carries a JavaScript string that the host writes to the pty as UTF-8, as xterm.js's does; our server writes
 * `frame.data` with `pty.write`. So the engine's output that is UTF-8 (a paste, a key, a title report) decodes as
 * UTF-8, and the pty receives the bytes the engine wrote. Output that is not UTF-8, which only an X10 mouse report past
 * column 95 makes, keeps one char per byte (latin1); xterm.js sends those through `onBinary`, which this terminal does
 * not have yet (NEXT.md).
 */

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The `onData` string for bytes bound for the pty. */
export function ptyString(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]!);
    return out;
  }
}
