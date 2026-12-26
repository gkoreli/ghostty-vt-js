import { init, setGhosttyWasmUrl, Terminal } from "../src/browser-terminal/index.ts";
import { loadEngine } from "../src/headless/index.ts";
import { TerminalSessionHost } from "../src/server/index.ts";
import { attachTerminal, type SessionTransport, type TerminalAttachment } from "../src/client/index.ts";
import { snapshotFromWire } from "../src/protocol/index.ts";
import trace from "./handoff.json" with { type: "json" };

const byId = (id: string) => document.getElementById(id)!;
const action = byId("action") as HTMLButtonElement;
const mount = byId("viewer");
const panel = byId("experiment");
const replies: string[] = [];
const messages = byId("messages") as HTMLDetailsElement;
let host: TerminalSessionHost;
let view: { terminal: Terminal; attachment: TerminalAttachment } | undefined;
let snapshotBytes = 0;

function describe(stage: string, title: string, text: string, label: string) {
  panel.dataset.stage = stage;
  byId("step").textContent = title;
  byId("explain").textContent = text;
  byId("count").textContent = host.clientCount === 1 ? "1 viewer" : "0 viewers";
  action.textContent = label;
  action.disabled = false;
}

/** The session is in this page, so its frames need no socket. */
const inThisPage: SessionTransport = ({ open, frame }) => {
  const client = {
    send(sent: Parameters<typeof frame>[0]) {
      if (sent.kind === "attached") {
        if (sent.snapshot === undefined) throw Error("Expected a matching engine snapshot");
        snapshotBytes = snapshotFromWire(sent.snapshot).byteLength;
      }
      frame(sent);
    },
  };
  queueMicrotask(open);
  return { send: (sent) => host.handle(client, sent), close: () => host.detach(client) };
};

// A fresh Terminal for each connection, attached as the React component attaches its own.
async function attach() {
  mount.hidden = false;
  byId("exchange").hidden = true;
  const terminal = new Terminal({
    ...trace.grid, scrollback: 0, disableStdin: true, cursorBlink: false,
    fontFamily: 'Menlo, "DejaVu Sans Mono", monospace', fontSize: 18,
    theme: { background: "#101621", foreground: "#e8edf7" },
  });
  terminal.open(mount);
  const ready = Promise.withResolvers<void>();
  view = { terminal, attachment: attachTerminal(terminal, { sessionId: host.sessionId, transport: inThisPage, onAttach: ready.resolve }) };
  await ready.promise;
  if (!terminal.renderer) await new Promise<void>(resolve => {
    const painted = terminal.onRender(() => { painted.dispose(); resolve(); });
  });
  panel.dataset.renderer = terminal.renderer!.backend;
  const rows = Array.from({ length: trace.grid.rows }, (_, i) =>
    terminal.buffer.active.getLine(i)?.translateToString(true) ?? "");
  byId("screen").textContent = rows.join("\n").trimEnd();
  byId("version").textContent = "libghostty-vt " + terminal.engineVersion;
}

function disconnect() {
  if (!view) return;
  view.attachment.detach();
  view.terminal.dispose();
  view = undefined;
  mount.replaceChildren();
  mount.hidden = true;
  byId("screen").textContent = "";
}

async function start() {
  disconnect();
  host?.dispose();
  replies.length = 0;
  host = await TerminalSessionHost.create({
    // Its own engine, as on a server: the page's terminals and the session share nothing but frames.
    engine: await loadEngine(new URL("./ghostty-vt.wasm", location.href)),
    sessionId: "tests", initialGeometry: trace.grid, policy: "manual", mirrorScrollback: 0,
    pty: { write: data => replies.push(data), resize() {}, kill() {} },
  });
  host.ingest(trace.before);
  await attach();
  describe("connected", "One of three test files has finished",
    "Our demo script pauses here to ask where the text cursor is. Disconnect to see who answers.", "Disconnect");
}

async function advance() {
  action.disabled = true;
  switch (panel.dataset.stage) {
    case "connected": {
      // Keep just the last visible text for the explanation. The viewer itself is destroyed.
      const lines = byId("screen").textContent!.split("\n");
      disconnect();
      // Only continue the capture if the running host actually answers the program as the PTY did.
      host.ingest(trace.query);
      if (host.clientCount || replies.length !== 1 || replies[0] !== trace.reply) throw Error("Unexpected terminal reply");
      // eslint-disable-next-line no-control-regex -- The recorded cursor position report must begin with ESC.
      const [, row, col] = replies[0].match(/^\x1b\[(\d+);(\d+)R$/)!;
      messages.open = false;
      byId("row").textContent = row;
      byId("last-line").textContent = lines[Number(row) - 1] ?? "";
      byId("request").textContent = trace.query.replace("\x1b", "ESC ");
      byId("response").textContent = replies[0].replace("\x1b", "ESC ");
      byId("position").textContent = `Row ${row}, column ${col}`;
      byId("exchange").hidden = false;
      host.ingest(trace.after);
      describe("detached", "The tests finished while you were away",
        "Ghostty told the script where the next character would go. Reconnect to see the results.", "Reconnect");
      break;
    }
    case "detached": {
      await attach();
      if (!byId("screen").textContent?.includes("Complete")) throw Error("Missing restored result");
      panel.dataset.snapshotBytes = String(snapshotBytes);
      describe("restored", "You’re back in the same session",
        "The new viewer restored the final screen from one snapshot. The tests ran only once.", "Start over");
      break;
    }
    default: await start();
  }
}

function fail(error: unknown) {
  console.error(error);
  panel.dataset.stage = "error";
  byId("step").textContent = "Couldn’t start the demo";
  byId("explain").textContent = "Check that WebAssembly is available or try the local example below.";
  byId("count").textContent = "Offline";
  action.disabled = true;
  action.textContent = "Unavailable";
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  const label = button.textContent;
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(byId(button.dataset.copy!).textContent!.trim());
      button.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(byId(button.dataset.copy!));
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      button.textContent = "Selected";
    }
    setTimeout(() => { button.textContent = label; }, 1600);
  });
}

// Keep the captured 40-column PTY geometry on narrow screens, including across reconnects.
const stage = byId("stage");
new ResizeObserver(() => {
  const scale = Math.min(1, (stage.clientWidth - 16) / 464);
  stage.style.setProperty("--scale", String(scale));
}).observe(stage);
action.addEventListener("click", () => { void advance().catch(fail); });
setGhosttyWasmUrl(new URL("./ghostty-vt.wasm", document.baseURI));
void init().then(start).catch(fail);
