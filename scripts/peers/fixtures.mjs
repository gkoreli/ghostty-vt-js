import { burstCases, logBatch } from "../canvas-workloads.mjs";
import { workloadNames } from "./profiles.mjs";

const encode = (text) => new TextEncoder().encode(text);
export const commands = {
  a: "echo",
  p: "plain",
  s: "styled",
  u: "unicode",
  t: "redraw",
  m: "updates",
  b: "background",
};
export const number = (n) => String(n).padStart(4, "0");
export const report = "\x1b[20;75R";
// Give each full-duplex trial a distinct expected response. Restore the
// marker cursor before the next input. The direct write test uses report.
export function expectedReply(id) {
  if (!Number.isSafeInteger(id) || id < 0 || id >= 80 * 20) throw Error("Unknown PTY transaction");
  return "\x1b[" + (1 + Math.floor(id / 80)) + ";" + (1 + (id % 80)) + "R";
}
export function question(id) {
  return expectedReply(id).slice(0, -1) + "H\x1b[6n\x1b[20;75H";
}
export const packetSize = 16384;
export const banner =
  "\x1b[?25l\x1b[2J\x1b[H" +
  Array.from({ length: 19 }, (_, i) => "\x1b[32m✓\x1b[0m build module " + number(i) + " complete\r\n").join("");

// A 16-bit signature in the terminal's own last row. Adjacent samples
// carry distinct visible sequence numbers. No DOM indicator or clock overlay.
export function code(id) {
  if (!Number.isInteger(id) || id < 0 || id >= 1024) throw Error("Marker outside 10-bit range");
  return 0xa000 | (id << 3) | ((id ^ (id >> 3) ^ (id >> 6) ^ (id >> 9)) & 7);
}
export function label(id) {
  return "DONE-" + number(id);
}
export function signature(id, width) {
  const bits = code(id).toString(2);
  const cells = " ".repeat(width);
  return Array.from(bits, (b) => "\x1b[48;2;" + (b === "1" ? "0;240;64" : "240;0;208") + "m" + cells).join("");
}
export function marker(id, query = false) {
  const cells = signature(id, 4);
  return encode("\x1b[20;1H" + cells + "\x1b[0m " + label(id) + "\x1b[K" + (query ? "\x1b[6n" : ""));
}

export function update(id, rows = 17, suffix = "") {
  let s = "\x1b[?2026h\x1b[H";
  for (let i = 0; i < rows; i++)
    s +=
      "\x1b[" +
      (i + 1) +
      ";1H\x1b[3" +
      ((i % 7) + 1) +
      "m" +
      number(id) +
      "\x1b[0m task " +
      number(i) +
      " " +
      "=".repeat((id + i) % 24) +
      "\x1b[K";
  return s + suffix + "\x1b[?2026l";
}

// Hold a single copy of each corpus. The PTY uses the same bytes as the
// direct browser test, with a visible status instead of a cursor query.
export function corpora() {
  return burstCases(Array.from({ length: 32 }, (_, i) => logBatch(i + 1).chunk));
}

export function program(ask = false) {
  const fixtures = corpora();
  const large = Object.fromEntries(
    workloadNames.map((name) => [name, Buffer.concat([...fixtures[name], Buffer.from("\r\n")])]),
  );
  return (key, id) => {
    const name = commands[key];
    if (key === "b") return Buffer.from(update(id) + "\x1b[20;75H");
    const body =
      key === "!"
        ? banner
        : key === "a"
          ? "\x1b[19;1H$ a " + number(id) + "\x1b[K"
          : key === "m"
            ? update(id)
            : large[name];
    if (!body) throw Error("Unknown PTY command");
    return Buffer.concat([Buffer.from(body), marker(id), ...(ask ? [Buffer.from(question(id))] : [])]);
  };
}
