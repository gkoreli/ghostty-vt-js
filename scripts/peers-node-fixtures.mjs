import { createHash } from "node:crypto";
import { packagePin } from "./benchmark-packages.mjs";
import { wtermRelease } from "./peers/wterm.mjs";

export function headlessPackages(wtermVersion, vt = "vt118") {
  if (vt !== "vt118" && vt !== "vt119") throw new Error("Unpinned VT.js release");
  const { name, version } = packagePin(vt);
  const { wcore, wasmSha256 } = wtermRelease(wtermVersion);
  return {
    [vt]: {
      name,
      version,
      surface: "/headless",
      wasmSha256: "88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b",
    },
    headless: { name: "@xterm/headless", version: "6.0.0", surface: "Terminal", wasmSha256: null },
    coder: {
      name: "ghostty-web",
      version: "0.4.0",
      surface: "Ghostty.createTerminal",
      wasmSha256: "d6f0326f1874ad2ce9f289e3a4a0c5f3507d4cb38d8747e4b287def470a0c60a",
    },
    wcore: {
      name: wcore.name,
      version: wcore.version,
      surface: "WasmBridge",
      wasmSha256,
    },
  };
}
export const packages = headlessPackages();
export const runtimes = { node: "24.22.2", bun: "1.5.0" };
export const grid = { columns: 100, rows: 24, scrollback: 640 };
export const panes = 12;
export const profiles = {
  full: { blockCount: 24, warmups: 3, bulkSamples: 7, agentSamples: 32 },
  smoke: { blockCount: 1, warmups: 1, bulkSamples: 1, agentSamples: 2 },
};
export const metrics = {
  plain: { label: "Plain log writes", unit: "MiB/s", scope: "bulk" },
  styled: { label: "SGR log writes", unit: "MiB/s", scope: "bulk" },
  unicode: { label: "UTF-8 log writes", unit: "MiB/s", scope: "bulk" },
  tui: { label: "Alternate-screen redraw writes", unit: "MiB/s", scope: "bulk" },
  sparse: { label: "One changed cell to UTF-8 viewport", unit: "µs", scope: "agent" },
  dense: { label: "Full redraw to UTF-8 viewport", unit: "µs", scope: "agent" },
  colored: { label: "Styled redraw to UTF-8 viewport", unit: "µs", scope: "agent" },
  history: { label: "Appended line to UTF-8 history and viewport", unit: "µs", scope: "agent" },
  memory: { label: "Incremental process RSS per populated pane", unit: "MiB/pane", scope: "memory" },
};

export function headlessMethod(vt) {
  return {
    order:
      "Fresh process for each library and runtime in every block. The full profile uses three cycles of an eight-treatment Williams design.",
    input:
      "Pre-encoded Uint8Array. Logs use complete records grouped into 24-line chunks. Redraws use one chunk per frame.",
    bulk: "From the first write to completion of the last chunk. Exact text, cursor and retained history verified afterward.",
    agent: "From write through serialization to bytes. Byte, cursor and style checks run after timing.",
    output: "Physical rows with trailing spaces trimmed, LF separators, and no final LF.",
    readers: {
      [vt]: "formatBytes in text mode",
      headless: "Public buffer lines with translateToString and UTF-8 encoding",
      coder: "Public viewport, scrollback and grapheme reads with UTF-8 encoding",
      wcore: "Public viewport and scrollback cell reads with UTF-8 encoding",
    },
    memory:
      "Same count of populated panes and retained lines. RSS delta after forced GC includes the runtime, allocators and WASM, and can include reuse of resident pages. Coder's populated panes share one Ghostty instance. Heap counters are diagnostics.",
    lifecycle:
      "Timing uses clean terminals. Coder's Ghostty loader runs outside the timer for each timed terminal. An untimed probe releases a terminal after plain logs, creates another through the same factory, and checks Unicode logs with a shorter last line.",
    summary:
      "Median and nearest-rank p95 across process medians. Raw samples are retained. Memory contributes one delta per block.",
    scope:
      "Headless only. No PTY, network or browser. Includes CJK and a combining mark. No complex emoji clusters, soft wrap, graphics, or synchronized rendering.",
    unsupported: {
      wcore: "WasmBridge has no explicit disposal method. The harness drops references and the process exits.",
    },
  };
}

const ansi = "\x1b[";
const encoder = new TextEncoder();
export const encode = (text) => encoder.encode(text);
export const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const rgb = [36, 148, 205];
const rgbColor = "#2494cd";
const foreground = `${ansi}38;2;${rgb.join(";")}m`;
const reset = `${ansi}0m`;
const fields = ["0123456789", "abcdefghij", "ABCDEFGHIJ", "9876543210", "klmnopqrst", "KLMNOPQRST"];
const ticket = (i) => String(i).padStart(5, "0");
const log = (i, sequence) => `[${ticket(sequence)}] build module-${i % 17} src/terminal/agent result=ready`;
const styledLog = (text) => `${foreground}${text.slice(0, 7)}${reset}${text.slice(7)}`;
const line = (frame, y) => `${ticket(frame)} pane ${ticket(y)} ${fields[(frame + y) % fields.length].repeat(5)} ok`;
const asciiPrompt = "terminal ready >";

export function getOrder(block, participants) {
  const treatments = Object.keys(runtimes).flatMap((runtime) =>
    Object.keys(participants).map((id) => ({ runtime, id })),
  );
  // Williams design for eight treatments. Rotate the order of the eight rows across repeats.
  const first = [0, 1, 7, 2, 6, 3, 5, 4];
  const index = ((block % treatments.length) + Math.floor(block / treatments.length)) % treatments.length;
  return first.map((offset) => treatments[(index + offset) % treatments.length]);
}

function chunksOf(lines) {
  const chunks = [];
  for (let at = 0; at < lines.length; at += 24) {
    const text = lines.slice(at, at + 24).join("\r\n");
    chunks.push(encode(at + 24 < lines.length ? text + "\r\n" : text));
  }
  return chunks;
}

function frame(lines, styled) {
  return `${ansi}H` + lines.map((text) => (styled ? `${foreground}${text}${reset}` : text)).join("\r\n");
}

function expectation(
  lines,
  { column = lines.at(-1).length, row = grid.rows - 1, alternate = false, foreground = null } = {},
) {
  return {
    bytes: encode(lines.join("\n")),
    cursor: [column, row],
    depth: Math.max(0, lines.length - grid.rows),
    alternate,
    foreground,
  };
}

function logs(kind, count, sequenceOffset = 0) {
  const suffix = kind === "unicode" ? " 日本語 café e\u0301" : "";
  const text = Array.from({ length: count }, (_, i) => log(i, i + sequenceOffset) + suffix);
  if (kind === "unicode") text[text.length - 1] = asciiPrompt;
  const stream = kind === "styled" ? text.map(styledLog) : text;
  return {
    prepare: [],
    chunks: chunksOf(stream),
    expected: expectation(text, { foreground: kind === "styled" ? rgbColor : null }),
  };
}

export const memoryFixtures = Array.from({ length: panes }, (_, i) => logs("styled", 384, i * 384));
export const reuseProbe = { before: logs("plain", 384), after: logs("unicode", 384) };

function tui() {
  const chunks = [encode(`${ansi}?1049h`)];
  let text;
  for (let i = 0; i < 64; i++) {
    text = Array.from({ length: grid.rows }, (_, y) => line(i, y));
    chunks.push(encode(frame(text, false)));
  }
  return { prepare: [], chunks, expected: expectation(text, { alternate: true }) };
}

function agentUpdates(kind, warmups, repeats) {
  const seed = Array.from({ length: kind === "history" ? 128 : grid.rows }, (_, y) => line(0, y));
  const prepare = chunksOf(seed);
  let text = seed;
  return Array.from({ length: warmups + repeats }, (_, i) => {
    let update;
    let options;
    if (kind === "sparse") {
      const char = String((i + 1) % 10);
      update = `${ansi}1;1H${char}`;
      text = [char + seed[0].slice(1), ...seed.slice(1)];
      options = { column: 1, row: 0 };
    } else if (kind === "history") {
      const appended = line(i + 1, 0);
      update = "\r\n" + appended;
      text = [...text, appended];
    } else {
      text = Array.from({ length: grid.rows }, (_, y) => line(i + 1, y));
      update = frame(text, kind === "colored");
      options = { foreground: kind === "colored" ? rgbColor : null };
    }
    return { prepare: i === 0 ? prepare : [], chunks: [encode(update)], expected: expectation(text, options) };
  });
}

export function jobs(profile) {
  const { warmups, bulkSamples, agentSamples } = profiles[profile];
  return {
    plain: Array(warmups + bulkSamples).fill(logs("plain", 384)),
    styled: Array(warmups + bulkSamples).fill(logs("styled", 384)),
    unicode: Array(warmups + bulkSamples).fill(logs("unicode", 384)),
    tui: Array(warmups + bulkSamples).fill(tui()),
    sparse: agentUpdates("sparse", warmups, agentSamples),
    dense: agentUpdates("dense", warmups, agentSamples),
    colored: agentUpdates("colored", warmups, agentSamples),
    history: agentUpdates("history", warmups, agentSamples),
  };
}

export function addProof(hash, { bytes, cursor, depth, alternate, foreground }) {
  hash.update(JSON.stringify([bytes.length, cursor, depth, alternate, foreground]));
  hash.update(bytes);
}

export function expectedEvidence(profile) {
  const records = {};
  for (const [key, list] of Object.entries(jobs(profile))) {
    const output = createHash("sha256");
    const input = createHash("sha256");
    let timedInputBytes = 0;
    for (const [i, job] of list.entries()) {
      for (const bytes of [...job.prepare, ...job.chunks]) {
        input.update(`${bytes.length}:`).update(bytes);
      }
      if (i >= profiles[profile].warmups) timedInputBytes += job.chunks.reduce((sum, bytes) => sum + bytes.length, 0);
      addProof(output, job.expected);
    }
    records[key] = { timedInputBytes, inputSha256: input.digest("hex"), outputSha256: output.digest("hex") };
  }
  const occupied = createHash("sha256");
  for (const { expected } of memoryFixtures) addProof(occupied, expected);
  records.memory = { outputSha256: occupied.digest("hex") };
  const { bytes, cursor, depth, alternate } = reuseProbe.after.expected;
  records.reuse = { outputSha256: sha256(bytes), bytes: bytes.length, cursor, depth, alternate };
  return records;
}

export const steadyProfiles = {
  steady: { blockCount: 24, messages: 128, targetMessageBytes: 65536 },
  "steady-smoke": { blockCount: 1, messages: 3, targetMessageBytes: 65536 },
};

export const steadyWorkloads = {
  plain: "Plain logs",
  styled: "Styled logs",
  unicode: "UTF-8 logs",
  tui: "Full-screen redraws",
};

export const steadyMethod = {
  order:
    "Fresh timing worker for each library and runtime per block, with three Williams cycles in the full profile. Separate fresh RSS workers run after the timing phase.",
  bulk: "Time from submitting the first message through public completion of the last message. The short control sends one message. The long trial starts with the same message and continues to the configured count. Each timed terminal opens on the alternate screen before timing and gets its own instance. Each workload gets a separate one-message warmup.",
  evidence:
    "Check all rows, cursor coordinates, alternate-screen state and zero scrollback after each timed trial. Check that primary history is empty after leaving the alternate screen. Check the foreground cell on the styled logs.",
  memory:
    "Collect RSS in a fresh worker before and after opening and populating the panes, with forced garbage collection at both points. Coder shares one instance for its concurrently open panes. This reports incremental process RSS, including allocator and lazy initialization effects.",
  summary:
    "Median and nearest-rank p95 across independent block observations. The amortization ratio divides long-trial throughput by short-trial throughput within the same block.",
};

function steadyLogMessage(kind, i, target) {
  const text = Array.from({ length: grid.rows }, (_, y) => {
    const content = log(y, i * grid.rows + y);
    return kind === "unicode" ? content + " 日本語 café e\u0301" : content;
  });
  const wire = (kind === "styled" ? text.map(styledLog) : text).join("\r\n");
  const copies = Math.floor(target / (encode(wire).length + 2));
  const chunk = encode((i ? "\r\n" : "") + (wire + "\r\n").repeat(copies - 1) + wire);
  const expected = expectation(text, {
    alternate: true,
    column: text.at(-1).length + (kind === "unicode" ? 2 : 0),
    foreground: kind === "styled" ? rgbColor : null,
  });
  return { chunk, expected };
}

function steadyTuiMessage(i, target) {
  const size = encode(
    frame(
      Array.from({ length: grid.rows }, (_, y) => line(0, y)),
      false,
    ),
  ).length;
  const count = Math.floor(target / size);
  const frames = [];
  let text;
  for (let frameIndex = 0; frameIndex < count; frameIndex++) {
    text = Array.from({ length: grid.rows }, (_, y) => line(i * count + frameIndex, y));
    frames.push(frame(text, false));
  }
  return { chunk: encode(frames.join("")), expected: expectation(text, { alternate: true }) };
}

export function steadyJobs(profile, kind) {
  const { messages, targetMessageBytes: target } = steadyProfiles[profile];
  const stream = Array.from({ length: messages }, (_, i) =>
    kind === "tui" ? steadyTuiMessage(i, target) : steadyLogMessage(kind, i, target),
  );
  const prepare = [encode(`${ansi}?1049h`)];
  return {
    short: { prepare, chunks: [stream[0].chunk], expected: stream[0].expected },
    long: { prepare, chunks: stream.map(({ chunk }) => chunk), expected: stream.at(-1).expected },
  };
}

export function steadyInput(chunks) {
  const input = createHash("sha256");
  let inputBytes = 0;
  for (const bytes of chunks) {
    input.update(`${bytes.length}:`).update(bytes);
    inputBytes += bytes.length;
  }
  return { inputSha256: input.digest("hex"), inputBytes, messages: chunks.length };
}

export function steadyEvidence(profile) {
  const result = {};
  for (const kind of Object.keys(steadyWorkloads)) {
    result[kind] = {};
    for (const [size, { chunks, expected }] of Object.entries(steadyJobs(profile, kind))) {
      const hash = createHash("sha256");
      addProof(hash, expected);
      result[kind][size] = { ...steadyInput(chunks), outputSha256: hash.digest("hex"), primaryDepth: 0 };
    }
  }
  const occupied = createHash("sha256");
  for (const { expected } of memoryFixtures) addProof(occupied, expected);
  return { workloads: result, memory: occupied.digest("hex") };
}

export function steadyOrder(block) {
  const keys = Object.keys(steadyWorkloads);
  const offset = block % keys.length;
  return keys.slice(offset).concat(keys.slice(0, offset));
}
