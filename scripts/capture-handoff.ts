// Regenerate the small PTY trace used on GitHub Pages. Run from the repo root on Linux or macOS.
import { TerminalSessionHost } from "../packages/ghostty-vt-js/src/server/index.ts";

const grid = { cols: 40, rows: 10 };
const decoder = new TextDecoder();
let bytes = "";
const replies: string[] = [];
const host: TerminalSessionHost = await TerminalSessionHost.create({
  sessionId: "capture",
  initialGeometry: grid,
  policy: "manual",
  pty: {
    write(data) {
      replies.push(data);
      proc.terminal!.write(data);
    },
    resize() {},
    kill() {
      proc.kill();
    },
  },
});

// A compact test reporter. Restore a saved cursor to replace the status in place.
// The second batch cannot start until Bash receives the correct cursor position.
const proc = Bun.spawn(
  [
    "bash",
    "-c",
    String.raw`
  set -eu
  stty raw -echo
  run() {
    log=$(bun test "./test/$1" 2>&1)
    count=$(printf '%s\n' "$log" | awk '$2 == "pass" {print $1}')
    [[ "$count" =~ ^[0-9]+$ ]] || { echo "$log" >&2; exit 1; }
    total=$((total+count))
    printf '\033[38;2;117;239;182m  ✓ \033[0m%-26s%2s pass\r\n' "$1" "$count"
  }
  total=0
  printf '\033[?25l\033[38;2;159;180;255m  ❯ \033[0mbun test\r\n\r\n'
  printf '  \0337\033[38;2;255;199;103mRunning  1 / 3\033[0m\r\n\r\n'
  run snapshot-attach.test.ts
  printf '\033[38;2;160;173;195m  Waiting for cursor position…\033[0m\033[6n'
  IFS= read -r -t 5 -d R position
  [[ "$position" == $'\033[6;31' ]]
  printf '\r\033[2K'
  run snapshot-restore.test.mts
  run replay.test.mts
  printf '\r\n  \033[38;2;117;239;182m%s pass\033[0m   0 fail' "$total"
  printf '\0338\033[2K\033[38;2;117;239;182mComplete  3 / 3\033[0m'
`,
  ],
  {
    cwd: "packages/ghostty-vt-js",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    terminal: {
      ...grid,
      data(_, chunk) {
        const data = decoder.decode(chunk, { stream: true });
        bytes += data;
        host.ingest(data);
      },
    },
  },
);
const code = await proc.exited;
proc.terminal!.close();
host.dispose();
const query = "\x1b[6n";
const [before, after] = bytes.split(query);
if (code !== 0 || replies.length !== 1 || !after?.includes("Complete")) {
  throw new Error(JSON.stringify({ code, replies, bytes }));
}
await Bun.write(
  "packages/ghostty-vt-js/demo/handoff.json",
  JSON.stringify({ grid, before, query, reply: replies[0], after }, null, 2) + "\n",
);
