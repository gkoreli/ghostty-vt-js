import type { Terminal } from "../src/browser-terminal/index.ts";

const esc = "\x1b[";
const reset = `${esc}0m`;
const mint = `${esc}38;2;115;224;193m`;
const blue = `${esc}38;2;130;178;255m`;
const prompt = `${mint}ghostty${reset} ${blue}❯${reset} `;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

interface PromptUI {
  status: { textContent: string | null };
  reducedMotion: boolean;
  controls(disabled: boolean): void;
  fail(error: unknown): void;
  results?: () => Promise<void>;
}

/** One local command prompt for the playground and showcase. Never sends input to a server. */
export function createDemoPrompt(terminal: Terminal, ui: PromptUI) {
  const { reducedMotion } = ui;
  const write = (data: string) => new Promise<void>(resolve => terminal.write(data, resolve));
  const graphemes = new Intl.Segmenter();
  const history: string[] = [];
  let historyIndex = 0;
  let input = "";
  let ready = false;

  // The scripted showcase and the prompt take turns writing to this same terminal.
  function suspend() {
    ready = false;
    input = "";
    historyIndex = history.length;
  }

  async function open() {
    terminal.scrollToBottom();
    await write(`\r\n${esc}?25h${prompt}`);
    ready = true;
  }

  async function colors(): Promise<void> {
    await write(`\r\n${mint}  Truecolor. Real terminal state.${reset}\r\n\r\n`);
    const width = Math.max(8, Math.min(64, terminal.cols - 4));
    for (let row = 0; row < 5; row++) {
      let line = "  ";
      for (let x = 0; x < width; x++) {
        const r = Math.round(65 + 180 * x / width);
        const g = 210 - row * 24;
        const b = Math.round(225 - 95 * x / width);
        line += `${esc}48;2;${r};${g};${b}m `;
      }
      await write(`${line}${reset}\r\n`);
    }
    await write(`\r\n  ${esc}1mBold${reset}  ${esc}3mItalic${reset}  ${esc}4mUnderline${reset}  ${esc}9mStrike${reset}\r\n  Unicode: λ π → ∞  你好 世界  日本語\r\n  Box drawing: ┌──────┐ ├──────┤ └──────┘\r\n`);
  }

  async function stream(): Promise<void> {
    const start = performance.now();
    for (let offset = 0; offset < 10000; offset += 200) {
      let chunk = "";
      for (let i = offset; i < offset + 200; i++) {
        chunk += `${blue}${String(i + 1).padStart(5, "0")}${reset}  ${mint}✓${reset} Ghostty WASM → styled output → scrollback\r\n`;
      }
      await write(chunk);
      ui.status.textContent = `${(offset + 200).toLocaleString()} / 10,000 lines written`;
      await pause(16);
    }
    ui.status.textContent = `10,000 lines in ${((performance.now() - start) / 1000).toFixed(2)}s, including pacing. Scroll up to explore.`;
  }

  async function dashboard(): Promise<void> {
    await write(`${esc}?1049h${esc}?25l`);
    try {
      const frames = reducedMotion ? 1 : 100;
      for (let tick = 0; tick < frames; tick++) {
        const width = Math.max(4, Math.min(44, terminal.cols - 12));
        let screen = `${esc}?2026h${esc}H${esc}2J\r\n  ${mint}LIVE / SYNCHRONIZED OUTPUT${reset}\r\n\r\n`;
        for (let row = 0; row < Math.min(8, terminal.rows - 7); row++) {
          const fill = Math.round((Math.sin(tick / 9 + row) + 1) / 2 * width);
          screen += `  ${String(row + 1).padStart(2, "0")} ${blue}${"━".repeat(fill)}${esc}38;2;51;66;84m${"─".repeat(width - fill)}${reset}\r\n`;
        }
        screen += `\r\n  Frame ${tick + 1} · alternate screen${esc}?2026l`;
        await write(screen);
        await pause(reducedMotion ? 1200 : 40);
      }
    } finally {
      await write(`${esc}?2026l${esc}?1049l${esc}?25h`);
    }
    ui.status.textContent = "Dashboard complete. Original screen and scrollback restored.";
  }

  async function run(command: string) {
    if (!ready) return;
    suspend();
    ui.controls(true);
    try {
      terminal.scrollToBottom();
      await write("\r\n");
      const text = command.trim();
      switch (text.toLowerCase()) {
        case "help":
          await write([
            `${mint}Browser demo commands${reset}`,
            "  colors     color and Unicode",
            "  stream     10,000 styled lines",
            "  dashboard  live redraws",
            ...(ui.results ? ["  results    last performance run"] : []),
            "  echo TEXT  print a line",
            "  clear      reset scrollback",
            "  help       this list",
            "",
            "↑/↓ command history   Ctrl+C cancel",
            "Local demo only. No shell is connected.",
          ].join("\r\n"));
          break;
        case "colors": await colors(); break;
        case "stream": await stream(); break;
        case "dashboard": await dashboard(); break;
        case "clear":
          await write(`${esc}0m${esc}2J${esc}3J${esc}H`);
          ui.status.textContent = "Cleared. Ready for your keystrokes.";
          break;
        case "": break;
        default:
          if (text.toLowerCase() === "results" && ui.results) await ui.results();
          else if (/^echo(?: |$)/i.test(text)) await write(text.slice(5));
          else await write("Unknown demo command. Type help.");
      }
      await open();
    } finally {
      ui.controls(false);
    }
  }

  function redraw() {
    terminal.write(`\r${esc}2K${prompt}${input}`);
  }

  terminal.onData(data => {
    if (!ready) return;
    terminal.scrollToBottom();
    if (data === "\x1b[A" || data === "\x1b[B") {
      const delta = data === "\x1b[A" ? -1 : 1;
      historyIndex = Math.max(0, Math.min(history.length, historyIndex + delta));
      input = history[historyIndex] ?? "";
      redraw();
      return;
    }
    // Keep reports and unhandled control sequences out of the command line.
    if (data.includes("\x1b")) return;
    for (const char of data) {
      if (char === "\r" || char === "\n") {
        if (input) {
          history.push(input);
          if (history.length > 50) history.shift();
        }
        void run(input).catch(ui.fail);
        return;
      }
      if (char === "\x03") {
        input = "";
        historyIndex = history.length;
        terminal.write(`^C\r\n${prompt}`);
      } else if (char === "\x7f" || char === "\b") {
        if (input) {
          const last = graphemes.segment(input).containing(input.length - 1)!;
          input = input.slice(0, last.index);
          redraw();
        }
      } else if (!/\p{Cc}/u.test(char)) {
        // Keep this one-line editor clear of the right margin, allowing two cells for wide text.
        const next = input + char;
        if (next.replace(/[^ -~]/gu, "  ").length > Math.max(8, terminal.cols - 12)) break;
        input = next;
        terminal.write(char);
      }
    }
  });

  return { open, suspend, run, colors };
}
