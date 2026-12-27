// Capture the same session demo we deploy to Pages. Run with Bun from the repository root.
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const output = resolve("docs/media");
const temporary = await mkdtemp(join(tmpdir(), "ghostty-vt-recording-"));
const viewport = { width: 704, height: 588 };
await mkdir(output, { recursive: true });
const errors = [];
let browser;
let context;
try {
  execFileSync("bun", ["scripts/build-pages.ts"], { stdio: "inherit" });
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  context = await browser.newContext({
    viewport,
    reducedMotion: "reduce",
    recordVideo: { dir: temporary, size: viewport },
  });
  await context.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!/^\/ghostty-vt-js\/(chunk-[a-z0-9]+\.(?:js|css)|showcase\.html|ghostty-vt\.wasm|favicon\.svg)?$/.test(path))
      return route.abort();
    return route.fulfill({ path: join("dist/pages", path.split("/").pop() || "index.html") });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("https://example.org/ghostty-vt-js/");
  // Frame the demo and brand for README width. No changes to the terminal, controls, or text.
  await page.addStyleTag({
    content: `
    body { width:640px; max-width:none }
    header { padding:13px 0; border:0 }
    nav, .first, .intro, .guide, .paths, footer { display:none }
    .hero { display:block; border:0; padding:0 }
    .note { margin-top:15px; font-size:14px }
    .caption { padding:22px 24px }
    .caption h2 { font-size:20px }
    .caption p { font-size:16px }
    #stage { height:264px }
  `,
  });
  const panel = page.locator("#experiment");
  const screen = page.locator("#screen");
  const action = page.locator("#action");
  const ready = async (state, viewers) => {
    await page.waitForSelector(`[data-stage="${state}"], [data-stage="error"]`, { timeout: 10000 });
    assert.equal(await panel.getAttribute("data-stage"), state);
    assert.equal(await page.locator("#count").textContent(), viewers);
  };
  await ready("connected", "1 viewer");
  assert.match(await screen.textContent(), /Waiting for cursor/);
  const backend = await panel.getAttribute("data-renderer");
  const leadIn = await page.evaluate(() => performance.now() / 1000);
  await page.waitForTimeout(3000);
  await action.click();
  await ready("detached", "0 viewers");
  assert.equal(await page.locator("#viewer canvas").count(), 0);
  assert.equal(await page.locator("#response").isVisible(), false);
  assert.equal(await page.locator("#last-line").textContent(), "  Waiting for cursor position…");
  const reply = await page.locator("#response").textContent();
  assert.equal(reply, "ESC [6;31R");
  await page.waitForTimeout(4000);
  await action.click();
  await ready("restored", "1 viewer");
  assert.match(await screen.textContent(), /Complete.*\d+ pass +0 fail/s);
  const snapshotBytes = Number(await panel.getAttribute("data-snapshot-bytes"));
  assert.ok(snapshotBytes > 0);
  assert.deepEqual(errors, []);
  await page.waitForTimeout(3800);
  const video = page.video();
  await context.close();
  const encode = (args) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args], { stdio: "inherit" });
  const mp4 = join(output, "terminal-demo.mp4");
  encode([
    "-i",
    await video.path(),
    "-ss",
    String(leadIn + 0.4),
    "-an",
    "-c:v",
    "libx264",
    "-crf",
    "16",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    mp4,
  ]);
  encode([
    "-i",
    mp4,
    "-filter_complex",
    "fps=8,split[a][b];[a]palettegen=max_colors=192[p];[b][p]paletteuse=dither=none:diff_mode=rectangle",
    "-loop",
    "0",
    join(output, "terminal-demo.gif"),
  ]);
  const hash = async (path) =>
    createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  await writeFile(
    join(output, "recording.json"),
    JSON.stringify(
      {
        recordedAt: new Date().toISOString(),
        browser: `Chromium ${browser.version()}`,
        platform: `${process.platform}/${process.arch}`,
        viewport,
        backend,
        wasmSha256: await hash("dist/pages/ghostty-vt.wasm"),
        traceSha256: await hash("packages/ghostty-vt-js/demo/handoff.json"),
        scenario: "packages/ghostty-vt-js/demo/landing.ts",
        viewerCounts: [1, 0, 1],
        reply,
        snapshotBytes,
        note: "Browser playback of captured PTY output. The session host computes the reply and snapshot live. Opening page load trimmed. No speed changes.",
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`Recorded ${backend} in ${output}`);
} finally {
  await context?.close();
  await browser?.close();
  await rm(temporary, { recursive: true, force: true });
}
