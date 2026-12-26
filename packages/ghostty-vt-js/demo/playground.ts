import { init, setGhosttyWasmUrl, Terminal } from "../src/browser-terminal/index.ts";
import { createDemoPrompt } from "./demo-prompt.ts";

const esc = "\x1b[";
const reset = `${esc}0m`;
const mint = `${esc}38;2;115;224;193m`;
const blue = `${esc}38;2;130;178;255m`;
const host = document.querySelector<HTMLElement>("#terminal")!;
const status = document.querySelector<HTMLElement>("#status")!;
const renderer = document.querySelector<HTMLSelectElement>("#renderer")!;
const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-demo], #send"));
const find = document.querySelector<HTMLInputElement>("#find")!;
const matches = document.querySelector<HTMLOutputElement>("#matches")!;
const older = document.querySelector<HTMLButtonElement>("#older")!;
const newer = document.querySelector<HTMLButtonElement>("#newer")!;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
let terminal: Terminal;
let prompt: ReturnType<typeof createDemoPrompt>;
let busy = false;

const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));

function controls(disabled: boolean): void {
  busy = disabled;
  buttons.forEach((button) => { button.disabled = disabled; });
  renderer.disabled = disabled;
}
function geometry(): void {
  document.querySelector("#geometry")!.textContent = `${terminal.cols} × ${terminal.rows} cells · scroll, select, type`;
}
function fail(error: unknown): void {
  status.textContent = `Unable to run the terminal: ${error instanceof Error ? error.message : String(error)}. Try reloading or selecting Canvas 2D.`;
  document.body.dataset.error = "true";
  controls(true);
  renderer.disabled = false;
}

async function create(): Promise<void> {
  controls(true);
  find.disabled = older.disabled = newer.disabled = true;
  matches.value = find.value = "";
  terminal?.dispose();
  host.replaceChildren();
  terminal = new Terminal({
    renderer: renderer.value === "canvas" ? "canvas" : "auto",
    fontFamily: 'Menlo, "DejaVu Sans Mono", monospace', fontSize: 14,
    scrollback: 12000, smoothScrollDuration: reducedMotion ? 0 : 100,
    cursorBlink: !reducedMotion,
    theme: { background: "#101722", foreground: "#e6edf6", cursor: "#73e0c1" },
  });
  terminal.onProposal((proposal) => { terminal.applyGeometry(proposal); geometry(); });
  prompt = createDemoPrompt(terminal, { status, controls, reducedMotion, fail });
  terminal.onRendererFailure(() => { status.textContent = "Renderer unavailable. Select Canvas 2D to restart."; });
  const backend = terminal.onRender(() => {
    backend.dispose();
    document.querySelector("#backend")!.textContent = terminal.renderer!.backend === "webgl2" ? "WebGL2 · Ghostty WASM" : "Canvas 2D · Ghostty WASM";
  });
  terminal.open(host);
  terminal.onSearchResults(({ index, total, complete }) => {
    older.disabled = newer.disabled = !total;
    const count = index === null ? String(total) : `${index + 1} of ${total}`;
    matches.value = find.value ? count + (complete ? "" : "…") : "";
  });
  find.disabled = false;
  terminal.applyGeometry(terminal.proposal);
  terminal.focus(); // the page is the terminal: type at once
  geometry();
  await write(`${mint}ghostty-vt-js${reset} / a terminal you can touch\r\nType ${blue}help${reset} or choose a demo above.\r\n`);
  await prompt.colors();
  await prompt.open();
  controls(false);
  status.textContent = "Ready. Click the terminal to start typing.";
  document.body.dataset.ready = "true";
  delete document.body.dataset.error;
}

async function main(): Promise<void> {
  setGhosttyWasmUrl(new URL("./ghostty-vt.wasm", document.baseURI));
  await init();
  await create();
  find.addEventListener("input", () => terminal.search(find.value));
  find.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) terminal.findPrevious();
      else terminal.findNext();
    } else if (event.key === "Escape") {
      event.preventDefault();
      find.value = "";
      terminal.clearSearch();
      terminal.focus();
    }
  });
  older.addEventListener("click", () => terminal.findNext());
  newer.addEventListener("click", () => terminal.findPrevious());
  renderer.addEventListener("change", () => { void create().catch(fail); });
  document.querySelectorAll<HTMLButtonElement>("[data-demo]").forEach((button) => {
    button.addEventListener("click", () => { void prompt.run(button.dataset.demo!).then(() => terminal.focus()).catch(fail); });
  });
  document.querySelector("#send")!.addEventListener("click", () => {
    if (busy) return;
    const raw = document.querySelector<HTMLTextAreaElement>("#ansi")!.value;
    const decoded = raw.replace(/\\(x1b|u001b|e|r|n|t|\\)/gi, (_, sequence: string) => {
      return ({ x1b: "\x1b", u001b: "\x1b", e: "\x1b", r: "\r", n: "\n", t: "\t", "\\": "\\" })[sequence.toLowerCase()]!;
    });
    // Output is interpreted by the real VT parser, never as HTML or JavaScript.
    controls(true);
    prompt.suspend();
    void write(`\r\n${decoded}${reset}`).then(prompt.open).then(() => {
      controls(false); terminal.focus(); status.textContent = "Custom ANSI output sent.";
    }).catch(fail);
  });
}
void main().catch(fail);
