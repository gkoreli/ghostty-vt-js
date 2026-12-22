// The size of the frame that joins a viewer to a session, counted on the connection: as it is, and compressed by the
// WebSocket (permessage-deflate). Run in packages/ghostty-vt-js: bun scripts/bench-join.ts [--json <file>]
// The session shows this repository's own history as git prints it, which needs a full clone.
import { connect } from "node:net";
import { parseArgs } from "node:util";
import { TerminalSessionHost } from "../src/server/index.ts";
import type { TerminalServerFrame } from "../src/protocol/index.ts";
import { loadEngine } from "../src/headless/index.ts";

const { values } = parseArgs({ options: { json: { type: "string" } } });
const git = Bun.spawnSync(["git", "log", "-p", "--color=always", "-n", "60", "67a58cf", "--", "src"], { maxBuffer: 1 << 28 });
if (!git.success) throw new Error(git.stderr.toString());
const output = git.stdout.toString().slice(0, 3_000_000).replaceAll("\n", "\r\n");
const geometry = { cols: 160, rows: 48 };
const engine = (await loadEngine()).createTerminal().engineVersion;

/** Bytes after the handshake, and how long the server's `send` took. */
async function measure(json: string, compress: boolean): Promise<{ bytes: number; sendMs: number }> {
  let sendMs = 0;
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response(null, { status: 400 })),
    websocket: {
      perMessageDeflate: compress,
      message() {},
      open(ws) {
        const start = performance.now();
        ws.send(json, compress);
        sendMs = performance.now() - start;
        ws.close();
      },
    },
  });
  const received = await new Promise<Buffer>((resolve, reject) => {
    const parts: Buffer[] = [];
    const socket = connect(server.port!, "127.0.0.1", () => socket.write([
      "GET / HTTP/1.1", "Host: localhost", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits", "", "",
    ].join("\r\n")));
    socket.on("data", (part) => { parts.push(part); }).on("end", () => { socket.end(); resolve(Buffer.concat(parts)); }).on("error", reject);
  });
  const body = received.indexOf("\r\n\r\n") + 4;
  if (/permessage-deflate/i.test(received.subarray(0, body).toString()) !== compress) throw new Error("The server did not agree to what was asked");
  return { bytes: received.length - body, sendMs };
}

const results = [];
for (const history of [0, 1_000, 10_000]) {
  const pty = { write() {}, resize() {}, kill() {} };
  const host = await TerminalSessionHost.create({ sessionId: "join", pty, initialGeometry: geometry, mirrorScrollback: history });
  host.ingest(output);
  for (const how of ["snapshot", "replay"] as const) {
    const frames: TerminalServerFrame[] = [];
    const client = { send: (frame: TerminalServerFrame) => { frames.push(frame); } };
    host.handle(client, { kind: "attach", sessionId: "join", viewport: geometry, canDeferQueries: true, ...(how === "snapshot" ? { engine } : {}) });
    const attached = frames.find((frame) => frame.kind === "attached");
    if (!attached || (attached.snapshot !== undefined) !== (how === "snapshot")) throw new Error(`No ${how} came`);
    const json = JSON.stringify(attached);
    await measure(json, true);
    const [plain, compressed] = [await measure(json, false), await measure(json, true)];
    const seconds = (bytes: number) => Number((bytes * 8 / 10e6).toFixed(3));
    results.push({
      history, how, bytes: plain.bytes, compressedBytes: compressed.bytes, compressMs: Number(compressed.sendMs.toFixed(1)),
      secondsAt10Mbit: seconds(plain.bytes), compressedSecondsAt10Mbit: seconds(compressed.bytes),
    });
    host.detach(client);
  }
  host.dispose();
}
console.table(results);
if (values.json) await Bun.write(values.json, `${JSON.stringify({ measuredAt: new Date().toISOString(), bun: Bun.version, grid: geometry, results }, null, 2)}\n`);
process.exit();
