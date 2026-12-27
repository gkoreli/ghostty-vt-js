// Run with Bun and Bash on macOS or Linux from packages/ghostty-vt-js.
//   bun demo/no-viewers.ts
// The child owns a real PTY. No browser or WebSocket ever attaches.
import { TerminalSessionHost } from "../src/server/index.ts";

const grid = { cols: 80, rows: 24 };
const decoder = new TextDecoder();
const host: TerminalSessionHost = await TerminalSessionHost.create({
  sessionId: "no-viewers",
  initialGeometry: grid,
  pty: {
    writeBytes: data => proc.terminal!.write(data),
    resize: ({ cols, rows }) => proc.terminal!.resize(cols, rows),
    kill: () => proc.kill(),
  },
});

// Ask for the cursor position (CSI 6 n) and read through the reply's final R.
// Bash exits successfully only if the reply was CSI 1 ; 4 R. The timeout bounds a missing reply.
const proc = Bun.spawn(["bash", "-c", String.raw`
  stty raw -echo
  printf 'abc\033[6n'
  IFS= read -r -t 3 -d R position && [[ "$position" == $'\033[1;4' ]]
`], {
  terminal: {
    ...grid,
    data: (_, bytes) => host.ingest(decoder.decode(bytes, { stream: true })),
  },
});

const code = await proc.exited;
proc.terminal!.close();
host.dispose();
if (code !== 0) throw new Error("Missing or incorrect cursor reply");
console.log("Row 1, column 4. No browser connected.");
