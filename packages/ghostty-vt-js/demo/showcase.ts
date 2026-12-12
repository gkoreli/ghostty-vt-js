/** README footage: real VT writes, wheel input, and measured browser/render cadence. */
import { init, setGhosttyWasmUrl, Terminal } from "../src/browser-terminal/index.ts";
import { createDemoPrompt } from "./demo-prompt.ts";
import { summarizePerformanceStats } from "./perf-stats.ts";

const embedded = new URLSearchParams(location.search).has("embed");
document.documentElement.classList.toggle("embed", embedded);
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const ESC = "\x1b[";
const reset = `${ESC}0m`;
const mint = `${ESC}38;2;115;224;193m`;
const blue = `${ESC}38;2;130;178;255m`;
const muted = `${ESC}38;2;137;156;180m`;
const label = document.querySelector<HTMLElement>("#scene")!;
const title = document.querySelector<HTMLElement>("#title")!;
const play = document.querySelector<HTMLButtonElement>("#play")!;
const host = document.querySelector<HTMLElement>("#terminal")!;
const fps = document.querySelector<HTMLElement>("#cadence")!;
const cpu = document.querySelector<HTMLElement>("#cpu")!;
const lineCount = document.querySelector<HTMLElement>("#lines")!;
const encoder = new TextEncoder();

interface SceneMeasurement {
  scene: string;
  startMs: number;
  durationMs: number;
  animationFrames: number;
  cadenceFps: number | null;
  renderSamples: number;
  renderCpuP95Ms: number;
  bytesFed: number;
  streamedLines: number;
}

async function main(): Promise<void> {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let running = false;
  let collecting = false;
  const cpuLabel = document.querySelector<HTMLElement>("#cpu-label")!;
  const elapsedFrames: number[] = [];
  const allRenderTimes: number[] = [];
  let stop = false;
  const interrupted = new Error("Demo stopped");
  async function tick() {
    const now = await frame();
    if (stop) throw interrupted;
    return now;
  }
  let renderTimes: number[] = [];
  let frameTimes: number[] = [];
  let rollingRender: number[] = [];
  let rollingFrames: number[] = [];
  let bytesFed = 0;
  let streamedLines = 0;
  let sampleFrame = 0;
  let lastDisplay = 0;
  let sceneStart = 0;
  let runStart = 0;
  let sceneName = "";
  let measurements: SceneMeasurement[] = [];

  function cadence(times: number[]): number | null {
    const elapsed = (times.at(-1) ?? 0) - (times[0] ?? 0);
    return elapsed > 0 ? (times.length - 1) * 1000 / elapsed : null;
  }
  function sample(now: number): void {
    if (!collecting) return;
    frameTimes.push(now);
    elapsedFrames.push(now);
    rollingFrames.push(now);
    if (now - lastDisplay >= 500) {
      const rate = cadence(rollingFrames);
      fps.textContent = rate === null ? "—" : rate.toFixed(0);
      cpu.textContent = rollingRender.length ? summarizePerformanceStats(rollingRender).p95Ms.toFixed(2) : "—";
      rollingFrames = [now];
      rollingRender = [];
      lastDisplay = now;
    }
    sampleFrame = requestAnimationFrame(sample);
  }
  function finishScene(): void {
    if (!sceneName) return;
    measurements.push({
      scene: sceneName, startMs: sceneStart - runStart, durationMs: performance.now() - sceneStart,
      animationFrames: frameTimes.length, cadenceFps: cadence(frameTimes),
      renderSamples: renderTimes.length, renderCpuP95Ms: summarizePerformanceStats(renderTimes).p95Ms,
      bytesFed, streamedLines,
    });
  }
  function scene(index: number, name: string): void {
    finishScene();
    sceneName = name;
    sceneStart = performance.now();
    frameTimes = []; renderTimes = []; rollingFrames = []; rollingRender = [];
    fps.textContent = "—"; cpu.textContent = "—";
    lastDisplay = sceneStart;
    label.textContent = name;
    document.querySelectorAll<HTMLElement>(".chapter").forEach((element, i) => {
      element.dataset.active = String(i === index);
    });
  }

  await document.fonts.ready;
  setGhosttyWasmUrl(new URL("./ghostty-vt.wasm", document.baseURI));
  await init();
  const terminal = new Terminal({
    fontFamily: 'Menlo, "DejaVu Sans Mono", monospace',
    fontSize: innerWidth < 600 ? 11 : embedded ? 14 : 15, cursorBlink: false, renderer: "auto", scrollback: 12000,
    smoothScrollDuration: reducedMotion ? 0 : 100,
    rendererTiming: { onFrame: ({ cpuMs }) => {
      if (collecting) { renderTimes.push(cpuMs); rollingRender.push(cpuMs); allRenderTimes.push(cpuMs); }
    } },
    theme: { background: "#101722", foreground: "#e6edf6", cursor: "#73e0c1" },
  });
  terminal.onProposal((proposal) => terminal.applyGeometry(proposal));
  terminal.onTitleChange(value => { title.textContent = value; });
  const backend = terminal.onRender(() => {
    backend.dispose();
    document.querySelector("#backend")!.textContent = terminal.renderer!.backend.toUpperCase();
  });
  terminal.open(host);
  terminal.applyGeometry(terminal.proposal);
  const write = (data: string) => new Promise<void>((resolve) => {
    if (collecting) bytesFed += encoder.encode(data).byteLength;
    terminal.write(data, resolve);
  });
  const line = (data = "") => write(`${data}\r\n`);
  const clear = () => write(`${ESC}?25l${ESC}2J${ESC}H`);

  function rainbow(step: number) {
    const width = Math.min(112, Math.max(1, terminal.cols - 5));
    let output = "";
    for (let row = 0; row < 4; row++) {
      output += `${ESC}${4 + row};3H`;
      for (let col = 0; col < width; col++) {
        const t = (col / width + step / 115) * Math.PI * 2;
        const r = Math.round(140 + 104 * Math.sin(t));
        const g = Math.round(155 + 78 * Math.sin(t + 2));
        const b = Math.round(150 + 75 * Math.sin(t + 4) + row * 9);
        output += `${ESC}48;2;${r};${g};${b}m `;
      }
      output += reset;
    }
    return output;
  }
  const hint = `${muted}Try ${mint}help${muted}, ${mint}colors${muted} or ${mint}stream${reset}`;
  async function cover() {
    await clear();
    await line(`\r\n  ${mint}${ESC}1mghostty-vt-js${reset}  /  WebAssembly`);
    await write(rainbow(0));
    await write(`${ESC}9;3H${blue}日本語  한글  Ελληνικά  café${reset}`);
    await write(`${ESC}11;3H${hint}`);
  }
  async function results() {
    const names = ["10,000 lines", "Scroll", "Color", "Redraw"];
    const rate = cadence(elapsedFrames);
    fps.textContent = rate === null ? "—" : rate.toFixed(0);
    cpuLabel.textContent = "Render CPU · run p95";
    cpu.textContent = summarizePerformanceStats(allRenderTimes).p95Ms.toFixed(2);
    document.querySelectorAll<HTMLElement>(".chapter").forEach(el => { el.dataset.active = "false"; });
    await clear();
    await write(rainbow(0));
    await write(`${ESC}2;3H${mint}${ESC}1mYour results${reset}  /  ${blue}日本語  café${reset}`);
    await write(`${ESC}8;3H${muted}Scene           FPS    CPU p95${reset}`);
    for (const [i, result] of measurements.entries()) {
      const hz = (result.cadenceFps?.toFixed(1) ?? "—").padStart(6);
      const ms = result.renderCpuP95Ms.toFixed(2).padStart(6);
      await write(`${ESC}${9 + i};3H${names[i].padEnd(13)}${blue}${hz}${reset}   ${ms} ms`);
    }
    if (terminal.rows >= 15 && terminal.cols >= 30) await write(`${ESC}14;3H${hint}`);
  }
  const prompt = createDemoPrompt(terminal, {
    status: label, reducedMotion, fail,
    controls(busy) { play.disabled = busy; },
    results() {
      return document.body.dataset.complete ? results() : write("Play a full demo to see results.");
    },
  });

  async function openPrompt() {
    // Playback hides the cursor. Restore it only after the last frame has drained.
    await prompt.open();
    title.textContent = "Browser demo · click to type";
    host.setAttribute("aria-label", "Local demo terminal. Type help for commands.");
    document.body.dataset.interactive = "true";
  }

  async function run(): Promise<void> {
    prompt.suspend();
    delete document.body.dataset.interactive;
    title.textContent = "ghostty-vt-js · live browser rendering";
    host.setAttribute("aria-label", "Terminal rendering showcase");
    running = true;
    stop = false;
    elapsedFrames.length = 0;
    allRenderTimes.length = 0;
    cpuLabel.textContent = "Render CPU · p95 / last 0.5s";
    play.textContent = "Stop";
    delete document.body.dataset.complete;
    delete document.body.dataset.report;
    delete document.body.dataset.stopped;
    terminal.scrollToBottom();
    await clear();
    measurements = []; sceneName = ""; bytesFed = 0; streamedLines = 0;
    runStart = performance.now(); collecting = true;
    sampleFrame = requestAnimationFrame(sample);
    scene(0, "10,000 styled lines through the real WASM engine");
    await write("\x1b]2;ghostty-vt-js · live browser rendering\x07");
    const streamStart = performance.now();
    for (let batch = 0; batch < 100; batch++) {
      let chunk = "";
      const width = Math.max(2, Math.min(76, terminal.cols - (terminal.cols >= 48 ? 38 : 24)));
      for (let i = 0; i < 100; i++) {
        const n = batch * 100 + i + 1;
        const bar = "━".repeat(2 + (n % width));
        const name = terminal.cols >= 48 ? "ghostty-vt  " : "";
        const tag = n % 3 ? "output" : "日本語";
        chunk += `  ${muted}${String(n).padStart(5, "0")}${reset}  ${mint}▸${reset}  ${name}${n % 3 ? blue : mint}${bar}${reset}  ${tag}\r\n`;
      }
      await write(chunk);
      streamedLines += 100;
      lineCount.textContent = streamedLines.toLocaleString("en-US");
      await pause(Math.max(0, streamStart + (batch + 1) * 20 - performance.now()));
      await tick();
    }
    lineCount.textContent = "10,000";
    await pause(450);
    if (stop) throw interrupted;

    scene(1, "Continuous wheel input · reverse direction without restarting");
    const target = host.querySelector("canvas")!;
    for (const direction of [-1, 1]) {
      const start = performance.now();
      let previous = start;
      while (performance.now() - start < 1800) {
        const now = await tick();
        target.dispatchEvent(new WheelEvent("wheel", {
          bubbles: true, cancelable: true, deltaMode: WheelEvent.DOM_DELTA_PIXEL,
          deltaY: direction * Math.min(50, now - previous) * 0.54,
        }));
        previous = now;
      }
    }
    await pause(450);
    if (stop) throw interrupted;
    terminal.scrollToBottom();

    scene(2, "True color + Unicode · animated, cursor-addressed output");
    await clear();
    await line(`\r\n  ${mint}${ESC}1mColor without compromise${reset}\r\n`);
    await write(`${ESC}9;3H${ESC}1mBold${reset}  ${ESC}3mItalic${reset}  ${ESC}4mUnderline${reset}  ${ESC}9mStrike${reset}`);
    await write(`${ESC}11;3H${blue}日本語  한글  Ελληνικά  café${reset}`);
    const colorStart = performance.now();
    while (performance.now() - colorStart < 3000) {
      await write(rainbow((performance.now() - colorStart) / 3000 * 105));
      await tick();
    }
    await pause(450);
    if (stop) throw interrupted;

    scene(3, "Alternate-screen dashboard · synchronized redraws");
    await write(`${ESC}?1049h`);
    await clear();
    await line(`\r\n  ${mint}${ESC}1mLIVE DASHBOARD${reset}${terminal.cols > 42 ? "  /  alternate screen" : ""}\r\n`);
    const width = Math.max(2, Math.min(88, terminal.cols - 16));
    if (terminal.cols >= 64) await line(`  ${muted}Synchronized output groups each update into one visible state.${reset}`);
    const dashboardStart = performance.now();
    while (performance.now() - dashboardStart < 3200) {
      const step = (performance.now() - dashboardStart) / 3200 * 135;
      let output = `${ESC}?2026h`;
      for (let row = 0; row < 5; row++) {
        const filled = Math.round(width * (0.5 + 0.42 * Math.sin(step / 16 + row)));
        output += `${ESC}${5 + row * 2};3H${muted}worker ${row + 1}${reset}  ${row % 2 ? blue : mint}${"━".repeat(filled)}${muted}${"─".repeat(width - filled)}${reset}`;
      }
      await write(`${output}${ESC}?2026l`);
      await tick();
    }
    await pause(450);
    if (stop) throw interrupted;
    await write(`${ESC}?1049l`);
    finishScene();
    collecting = false;
    cancelAnimationFrame(sampleFrame);
    sceneName = "";
    play.disabled = true;
    await results();
    await openPrompt();
    document.body.dataset.report = JSON.stringify(measurements);
    running = false;
    document.body.dataset.complete = "true";
    play.disabled = false; play.textContent = "Replay";
    label.textContent = "Totals cover all four scenes. Click the terminal and type help.";
  }
  function start() {
    play.disabled = false;
    void run().catch(async (error) => {
      running = false;
      collecting = false;
      cancelAnimationFrame(sampleFrame);
      if (error !== interrupted) return fail(error);
      document.querySelectorAll<HTMLElement>(".chapter").forEach(el => { el.dataset.active = "false"; });
      await write(`${ESC}?1049l`);
      await cover();
      await openPrompt();
      fps.textContent = "—"; cpu.textContent = "—";
      document.body.dataset.stopped = "true";
      label.textContent = "Stopped. Type help or replay the demo.";
      play.disabled = false;
      play.textContent = "Replay";
    });
  }
  play.addEventListener("click", () => {
    if (running) {
      stop = true;
      play.disabled = true;
    } else start();
  });
  if (embedded && !reducedMotion) {
    start();
  } else {
    await cover();
    await openPrompt();
    label.textContent = "Type help or play the four rendering scenes.";
    play.disabled = false;
    if (embedded) play.textContent = "Play";
  }
  document.body.dataset.ready = "true";
  window.addEventListener("beforeunload", () => {
    collecting = false; cancelAnimationFrame(sampleFrame); terminal.dispose();
  }, { once: true });
}

function fail(error: unknown): void {
  label.textContent = `Demo failed: ${error instanceof Error ? error.message : String(error)}`;
  document.body.dataset.error = "true";
  console.error(error);
}
void main().catch(fail);
