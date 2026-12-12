# Web terminal performance

[Run the current renderer](https://gkoreli.github.io/ghostty-vt-js/) · [Original MP4](renderer-demo.mp4) · [Capture data](renderer-recording.json) · [Metric definitions](../performance.md#read-the-live-showcase-metrics)

The first animation in both READMEs is the original September 2026 WebGL2 capture with Chromium 149 on macOS arm64. Its engine predates 1.9.0. The [live showcase](../../packages/ghostty-vt-js/demo/showcase.ts) runs the current WASM on your own display. The recorded values describe the capture machine only.

| Scene | Browser frame cadence | Render CPU p95 |
|---|---:|---:|
| 10,000 styled lines | 112.7 fps | 0.9 ms |
| Smooth scrolling in both directions | 82.4 fps | 1.1 ms |
| 24-bit color and Unicode | 118.3 fps | 0.7 ms |
| Synchronized alternate-screen redraws | 120.0 fps | 0.4 ms |

The overlay reports rolling half-second windows. This table uses each full chapter. Browser cadence counts animation callbacks, which can include unchanged frames. CPU times cover synchronous render calls and exclude GPU completion. The GIF samples the MP4 at 20 fps. Use the live demo to see motion at your display's refresh rate.

Run `mise run demo:record` with the prerequisites below to replace the renderer GIF, MP4 and metadata together. Check all four chapters, the metrics and font coverage before committing a new capture.

## Session handoff

[Try it](https://gkoreli.github.io/ghostty-vt-js/#sessions) · [Watch the MP4](terminal-demo.mp4) · [Inspect the capture](recording.json)

The session recording shows the same [interactive example](../../packages/ghostty-vt-js/demo/landing.ts) as GitHub Pages. It separates a real process capture from a live terminal session running in your browser.

1. **Capture.** A [Bash reporter](../../scripts/capture-handoff.ts) runs three Bun test files in a 40×10 PTY. After the first file it asks for the cursor position and waits for a specific reply. The reporter adds that query deliberately. Plain `bun test` can run without an interactive terminal.
2. **Disconnect.** The browser destroys the viewer and feeds the captured query to a real `TerminalSessionHost`. With zero viewers the host must compute the same reply as the original capture, row 6 and column 31. Only then does playback continue. The reporter uses a saved cursor to update the status in place. Expand **What did the script ask?** on the live page to see the last line, cursor and terminal codes.
3. **Reconnect.** The page creates a fresh `Terminal`. The host sends a snapshot through the same frame handler as the React adapter. The recorder checks the restored screen, one reply and the absence of a canvas during disconnection.

The [trace](../../packages/ghostty-vt-js/demo/handoff.json) contains terminal bytes captured from the PTY. The static page uses the browser WASM loader for both engines. In an application, keep the host and PTY on the server across connections. [Run a real process without a viewer](../getting-started.md#run-a-terminal-without-a-browser).

### Record the session separately

From the repository root, install the pinned toolchain and have ffmpeg on `PATH`.

```sh
mise run install
mise exec -- bunx playwright install chromium
mise run demo:record-session
```

Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use an installed Chromium. To regenerate the PTY trace before recording, run `mise exec -- bun scripts/capture-handoff.ts` with Bash on Linux or macOS. Inspect changes to the trace before committing it.

The recorder builds Pages, serves those assets through Playwright, frames the example at 704×588 and clicks the controls. It trims startup, encodes an H.264 MP4 at the original speed and samples a looping GIF at 8 fps. Check the first frame, the disconnected interval and the restored result. The [metadata](recording.json) records the selected renderer, engine and trace hashes, reply and snapshot size.
