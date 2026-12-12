import { init, setGhosttyWasmUrl, Terminal } from "../src/browser-terminal/index.ts";
import { TerminalSessionHost, type TerminalClient } from "../src/server/index.ts";
import { applyServerFrame } from "../src/react/server-frame.ts";
import { snapshotFromWire } from "../src/protocol/index.ts";
import trace from "./handoff.json" with { type: "json" };

const byId = (id: string) => document.getElementById(id)!;
const action = byId("action") as HTMLButtonElement;
const mount = byId("viewer");
const panel = byId("experiment");
const replies: string[] = [];
let host: TerminalSessionHost;
let view: { terminal: Terminal; client: TerminalClient } | undefined;

function describe(stage: string, title: string, text: string, label: string) {
  panel.dataset.stage = stage;
  byId("step").textContent = title;
  byId("explain").textContent = text;
  byId("count").textContent = host.clientCount === 1 ? "1 viewer" : "0 viewers";
  action.textContent = label;
  action.disabled = false;
}

// A fresh Terminal for each connection. Use the same frame handler as the React adapter.
async function attach() {
  mount.hidden = false;
  byId("exchange").hidden = true;
  const terminal = new Terminal({
    ...trace.grid, scrollback: 0, disableStdin: true, cursorBlink: false,
    fontFamily: 'Menlo, "DejaVu Sans Mono", monospace', fontSize: 18,
    theme: { background: "#101621", foreground: "#e8edf7" },
  });
  const ready = Promise.withResolvers<number>();
  const client: TerminalClient = {
    send(frame) {
      if (frame.kind === "attached" && frame.snapshot === undefined) throw Error("Expected a matching engine snapshot");
      applyServerFrame(frame, terminal, {
        onAttach: () => {
          if (frame.kind === "attached" && frame.snapshot) ready.resolve(snapshotFromWire(frame.snapshot).byteLength);
        },
      });
    },
  };
  view = { terminal, client };
  terminal.open(mount);
  panel.dataset.renderer = terminal.renderer!.backend;
  host.handle(client, { kind: "attach", sessionId: host.sessionId, viewport: trace.grid,
    engine: terminal.engineVersion, canDeferQueries: true, cellPixels: terminal.cellPixels() });
  const size = await ready.promise;
  const rows = Array.from({ length: trace.grid.rows }, (_, i) =>
    terminal.buffer.active.getLine(i)?.translateToString(true) ?? "");
  byId("screen").textContent = rows.join("\n").trimEnd();
  byId("version").textContent = "libghostty-vt " + terminal.engineVersion;
  return size;
}

function disconnect() {
  if (!view) return;
  host.detach(view.client);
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
    sessionId: "tests", initialGeometry: trace.grid, policy: "manual",
    pty: { write: data => replies.push(data), resize() {}, kill() {} },
  });
  host.ingest(trace.before);
  await attach();
  describe("connected", "Disconnect during a test run",
    "The test reporter needs the cursor position to redraw this screen. Close its only viewer.", "Disconnect");
}

async function advance() {
  action.disabled = true;
  switch (panel.dataset.stage) {
    case "connected": {
      disconnect();
      // Only continue the capture if the running host actually answers the program as the PTY did.
      host.ingest(trace.query);
      if (host.clientCount || replies.length !== 1 || replies[0] !== trace.reply) throw Error("Unexpected terminal reply");
      const [, row, col] = replies[0].match(/^\x1b\[(\d+);(\d+)R$/)!;
      byId("request").textContent = trace.query.replace("\x1b", "ESC ");
      byId("response").textContent = replies[0].replace("\x1b", "ESC ");
      byId("position").textContent = `Row ${row}, column ${col}`;
      byId("exchange").hidden = false;
      host.ingest(trace.after);
      describe("detached", "Ghostty answered with no viewers",
        "The host kept the screen up to date while the remaining tests finished. Open a fresh viewer.", "Reconnect");
      break;
    }
    case "detached": {
      const size = await attach();
      if (!byId("screen").textContent?.includes("Complete")) throw Error("Missing restored result");
      panel.dataset.snapshotBytes = String(size);
      describe("restored", "A new viewer, the same session",
        "The host sent one snapshot. The new terminal shows the final results without rerunning the tests.", "Start over");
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
