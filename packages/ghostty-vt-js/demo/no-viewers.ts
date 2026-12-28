// Run with Bun and Bash on macOS or Linux from packages/ghostty-vt-js.
//   bun demo/no-viewers.ts
// The child owns a real PTY. No browser or WebSocket ever attaches.
import { TerminalSessionHost } from "../src/server/index.ts";
import { outputDrained } from "../src/headless/index.ts";

const grid = { cols: 80, rows: 24 };
const host: TerminalSessionHost = await TerminalSessionHost.create({
  sessionId: "no-viewers",
  initialGeometry: grid,
  pty: {
    writeBytes: data => proc.terminal!.write(data),
    resize: ({ cols, rows }) => proc.terminal!.resize(cols, rows),
    kill: () => proc.kill(),
  },
});

const read = new AbortController();
// Ask for the cursor position (CSI 6 n) and read through the reply's final R.
// Bash exits successfully only if the reply was CSI 1 ; 4 R. The timeout bounds a missing reply.
const proc = Bun.spawn(["bash", "-c", String.raw`
  stty raw -echo
  printf 'abc\033[6n'
  IFS= read -r -t 3 -d R position && [[ "$position" == $'\033[1;4' ]]
`], {
  terminal: {
    ...grid,
    data: (_, bytes) => host.ingest(bytes),
    // This status belongs to the PTY reader. The process reports its own exit below.
    exit: (_, status) => {
      if (status === 0) host.endOutput();
      else read.abort(new Error("The PTY read failed"));
    },
  },
});

try {
  const [code, output] = await Promise.all([
    proc.exited.then(code => { host.notifyExit(code); return code; }),
    host.until(outputDrained(), { signal: read.signal, timeout: 5_000 }),
  ]);
  if (code !== 0) throw new Error("Missing or incorrect cursor reply");
  if (output.continuation !== "none") throw new Error("Incomplete terminal output");
  console.log("Row 1, column 4. No browser connected.");
} finally {
  proc.terminal!.close();
  host.dispose();
}
