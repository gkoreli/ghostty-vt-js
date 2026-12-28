# Six terminals streaming beside the active terminal

[Study design and reproduction](README.md) · [VT.js package identity](build.json) · [Recording manifest](data/manifest.json)

We tested **one pre-release VT.js build** against xterm.js 6.0.0 with the 0.19.0 WebGL addon, wterm 0.6.1 and ghostty-web 0.4.0. VT.js uses WebGL2 by default here. Its OffscreenCanvas row uses the same WebGL2 renderer and JavaScript with the offscreenCanvas option enabled on all seven panes. xterm.js and wterm use WebGL2 with their GPU options and DOM by default. ghostty-web uses Canvas. We also tested VT.js Canvas.

We checked npm’s latest tags and archive integrity on 2026-12-28. The recording used Apple M5 on darwin 27.2.0 arm64, Bun 1.5.0 and Playwright 1.66.0. We ran Chrome 159.0.8154.113, Firefox 162.0 and WebKit 27.2 separately. The terminal grid was 80 × 20.

## What a key cost with six neighbors

A program in a real local pseudoterminal (PTY) prints a status after each key. The bridge schedules 60 updates per second for each of six other visible 50 × 10 grids. Pairs give the **median / 95th percentile**. Both clocks start when the controller issues the key. Image ends when the controller receives the first Chrome capture with the matching pixels. It includes capture and transport overhead. Reply ends when the program confirms the exact cursor response in a separate run without capture.

| Setup | Image, ms | Seen | By 33.33 ms | Reply, ms | Thread CPU, % | Task time, % |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 32.85 / 39.82 | 320/320 | 156/320 | 10.90 / 17.27 | 10.16 / 11.29 | 9.48 / 10.60 |
| VT.js OffscreenCanvas | 19.00 / 26.33 | 320/320 | 320/320 | 1.99 / 3.28 | 13.73 / 16.03 | 15.26 / 18.09 |
| xterm.js WebGL2 | 33.06 / 39.72 | 320/320 | 149/320 | 10.89 / 17.75 | 12.70 / 14.39 | 12.08 / 13.68 |
| wterm WebGL2 | 34.92 / 42.52 | 320/320 | 111/320 | 11.35 / 17.87 | 12.32 / 14.08 | 11.68 / 13.42 |
| ghostty-web Canvas | 35.72 / 42.81 | 320/320 | 98/320 | 13.85 / 17.34 | 19.36 / 19.86 | 19.14 / 19.62 |
| VT.js Canvas | 33.37 / 39.99 | 320/320 | 142/320 | 12.53 / 18.79 | 15.75 / 17.47 | 15.31 / 17.02 |
| xterm.js DOM | 33.12 / 39.65 | 320/320 | 147/320 | 12.08 / 19.05 | 22.78 / 24.76 | 22.25 / 24.33 |
| wterm DOM | 34.18 / 40.60 | 320/320 | 129/320 | 12.31 / 19.27 | 21.16 / 22.81 | 20.75 / 22.36 |

Seen counts matching images over all issued requests. Image times here cover the matching captures. The 33.33 ms deadline starts at the scheduled key time and includes any launch delay. Unseen images miss the deadline. The last two columns use a separate two-second streaming window. Thread CPU gives the Chrome renderer main thread’s share of one core. Task time gives the share of elapsed time inside its tasks, including waits.

## Did the difference repeat?

Negative differences favor VT.js. We take the median difference between matching keys within each block, then the median across blocks. Parentheses count blocks favoring the named VT.js mode. The ranges show the smallest and largest block differences observed on this machine. Both graphs use the same scale and end with a repeat of the identical setup.

### VT.js default WebGL2

![Block differences for VT.js default WebGL2. The table gives medians and counts.](paired.svg)

Repeating this setup in each block gave 33.77 / 39.81 ms to the captured image (320/320 seen).

| VT.js minus setup | Image pairs | Image, ms | Image range, ms | Reply, ms | Reply range, ms | Task time, percentage points |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| xterm.js WebGL2 | 320 | -0.16 (12/20) | -6.74 to 1.27 | 0.14 (9/20) | -2.29 to 1.11 | -2.39 (19/20) |
| wterm WebGL2 | 320 | -1.67 (19/20) | -6.93 to 0.17 | -0.31 (13/20) | -2.22 to 1.27 | -2.34 (20/20) |
| ghostty-web Canvas | 320 | -1.52 (16/20) | -6.97 to 1.02 | -1.23 (18/20) | -3.20 to 0.55 | -9.63 (20/20) |
| VT.js Canvas | 320 | 0.09 (9/20) | -6.13 to 1.63 | -0.86 (15/20) | -2.64 to 1.58 | -5.96 (20/20) |
| xterm.js DOM | 320 | 0.28 (9/20) | -5.90 to 2.08 | -1.09 (16/20) | -2.81 to 1.27 | -12.26 (20/20) |
| wterm DOM | 320 | -0.50 (14/20) | -4.85 to 1.62 | -1.47 (18/20) | -3.22 to 1.06 | -11.19 (20/20) |
| Repeat of VT.js default | 320 | -0.11 (11/20) | -5.86 to 2.05 | -0.12 (12/20) | -2.33 to 3.40 | -0.01 (10/20) |

### VT.js OffscreenCanvas

![Block differences for VT.js OffscreenCanvas. The table gives medians and counts.](offscreen.svg)

Repeating this setup in each block gave 18.86 / 26.27 ms to the captured image (320/320 seen).

| VT.js minus setup | Image pairs | Image, ms | Image range, ms | Reply, ms | Reply range, ms | Task time, percentage points |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| xterm.js WebGL2 | 320 | -16.94 (20/20) | -19.46 to -9.24 | -9.89 (20/20) | -11.73 to -2.49 | 3.59 (0/20) |
| wterm WebGL2 | 320 | -18.47 (20/20) | -21.07 to -15.71 | -9.55 (20/20) | -12.35 to -3.91 | 3.88 (1/20) |
| ghostty-web Canvas | 320 | -18.23 (20/20) | -20.87 to -15.42 | -11.19 (20/20) | -13.16 to -9.19 | -3.63 (20/20) |
| VT.js Canvas | 320 | -17.48 (20/20) | -18.90 to -13.24 | -10.07 (20/20) | -13.15 to -4.96 | 0.24 (8/20) |
| xterm.js DOM | 320 | -16.69 (20/20) | -18.73 to -11.11 | -10.40 (20/20) | -13.30 to -6.23 | -6.66 (19/20) |
| wterm DOM | 320 | -17.76 (20/20) | -19.11 to -14.37 | -10.67 (20/20) | -14.84 to -5.81 | -5.80 (18/20) |
| Repeat of VT.js OffscreenCanvas | 320 | -0.39 (13/20) | -1.76 to 2.16 | 0.01 (10/20) | -0.51 to 0.32 | 0.07 (9/20) |

### Did both cycles agree?

The cells show the paired medians for **cycle one / cycle two**, ten blocks each. Negative values favor the named VT.js mode. CPU is the renderer main thread’s share of one core. A cycle can have a different sign from the combined estimate.

| VT.js default WebGL2 minus setup | Image, ms | Reply, ms | Thread CPU, percentage points |
| --- | ---: | ---: | ---: |
| xterm.js WebGL2 | 0.42 / -0.97 | -0.03 / 0.32 | -1.97 / -3.02 |
| wterm WebGL2 | -1.08 / -3.04 | -0.31 / -0.23 | -3.00 / -2.27 |
| ghostty-web Canvas | -1.40 / -1.73 | -1.23 / -1.21 | -8.93 / -9.71 |
| VT.js Canvas | 0.31 / -0.40 | -0.80 / -0.86 | -5.28 / -6.68 |
| xterm.js DOM | 0.56 / -0.42 | -1.49 / -0.81 | -12.07 / -12.73 |
| wterm DOM | -0.11 / -0.73 | -1.50 / -1.39 | -10.56 / -11.60 |
| Repeat of VT.js default | 0.48 / -1.07 | -0.06 / -0.20 | 0.27 / -0.03 |

For **VT.js default WebGL2** the median absolute difference from its own repeat was **0.85 ms for the image**, **0.29 ms for the reply** and **0.66 percentage points of CPU**.

| VT.js OffscreenCanvas minus setup | Image, ms | Reply, ms | Thread CPU, percentage points |
| --- | ---: | ---: | ---: |
| xterm.js WebGL2 | -16.93 / -17.00 | -10.00 / -9.46 | 1.51 / 1.02 |
| wterm WebGL2 | -18.28 / -18.77 | -10.28 / -9.06 | 0.71 / 2.32 |
| ghostty-web Canvas | -18.38 / -18.19 | -11.39 / -11.15 | -5.76 / -4.77 |
| VT.js Canvas | -17.50 / -17.47 | -9.75 / -10.97 | -1.60 / -1.70 |
| xterm.js DOM | -16.31 / -17.20 | -11.54 / -10.28 | -9.78 / -8.02 |
| wterm DOM | -17.80 / -17.53 | -10.68 / -10.44 | -7.64 / -7.48 |
| Repeat of VT.js OffscreenCanvas | -0.57 / 0.12 | 0.00 / 0.03 | 0.26 / 0.84 |

For **VT.js OffscreenCanvas** the median absolute difference from its own repeat was **0.57 ms for the image**, **0.17 ms for the reply** and **1.38 percentage points of CPU**.

The repeat estimates use absolute differences between paired block results, before opposite signs can cancel. They describe repeatability on this machine.

## Did the first response take longer?

Chrome image times in milliseconds from issuing the first key under load and from issuing subsequent keys. The first key was due about 200 ms after the start of the stream. There were 20 first keys and 300 later keys per setup. The last two columns measure the two parts of the separate PTY round trip across all keys. Medians of the parts need not add up to the median of the total.

| Setup | First key | Later keys | Issue to send | Send to confirmed reply |
| --- | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 32.15 / 37.81 | 32.95 / 39.82 | 1.22 / 1.98 | 9.81 / 15.69 |
| VT.js OffscreenCanvas | 16.89 / 25.45 | 19.13 / 26.58 | 1.34 / 2.05 | 0.54 / 1.57 |
| xterm.js WebGL2 | 33.41 / 38.42 | 33.03 / 39.97 | 1.33 / 2.16 | 9.45 / 15.81 |
| wterm WebGL2 | 40.25 / 68.74 | 34.58 / 41.76 | 1.35 / 2.38 | 10.17 / 16.18 |
| ghostty-web Canvas | 35.12 / 40.12 | 35.75 / 42.84 | 0.60 / 3.20 | 12.89 / 16.30 |
| VT.js Canvas | 33.31 / 38.19 | 33.37 / 40.08 | 0.93 / 2.64 | 11.70 / 16.72 |
| xterm.js DOM | 33.02 / 36.81 | 33.12 / 39.71 | 1.09 / 3.23 | 11.12 / 16.57 |
| wterm DOM | 34.88 / 38.44 | 34.13 / 40.61 | 1.05 / 3.20 | 11.32 / 17.11 |

Key deadlines stay fixed. The controller waits for the preceding browser command to return before issuing another, even though it never waits for a matching image. Launch delay measures how late a key command started. PTY start measures the time from issue to the bridge receiving the key. All times are milliseconds.

| Setup | Launch p95 | Max launch delay | PTY start p95 | Max PTY start |
| --- | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 2.75 | 3.87 | 1.10 | 2.36 |
| VT.js OffscreenCanvas | 2.77 | 3.03 | 1.20 | 1.79 |
| xterm.js WebGL2 | 2.63 | 3.26 | 1.18 | 4.21 |
| wterm WebGL2 | 2.50 | 3.00 | 1.25 | 1.70 |
| ghostty-web Canvas | 2.73 | 3.27 | 2.55 | 3.58 |
| VT.js Canvas | 2.74 | 3.00 | 1.74 | 2.57 |
| xterm.js DOM | 2.76 | 3.67 | 1.56 | 2.55 |
| wterm DOM | 2.70 | 3.07 | 1.50 | 2.38 |
| Repeat of VT.js default | 2.69 | 2.99 | 1.24 | 3.65 |
| Repeat of VT.js OffscreenCanvas | 2.63 | 3.56 | 1.15 | 1.76 |

## Replies across browsers

Milliseconds until the program confirmed the answer with six neighbors. A dash means the scheduled load failed to span all measured keys in at least one block. The entire affected group is withheld.

| Setup | Chrome | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | 10.90 / 17.27 | 2.16 / 3.92 | 1.86 / 5.27 |
| VT.js OffscreenCanvas | 1.99 / 3.28 | 2.25 / 4.26 | 1.64 / 6.92 |
| xterm.js WebGL2 | 10.89 / 17.75 | 1.70 / 4.79 | 1.66 / 4.71 |
| wterm WebGL2 | 11.35 / 17.87 | — / — | 1.65 / 2.84 |
| ghostty-web Canvas | 13.85 / 17.34 | 0.89 / 5.41 | 1.26 / 5.20 |
| VT.js Canvas | 12.53 / 18.79 | 1.69 / 5.79 | 1.87 / 5.07 |
| xterm.js DOM | 12.08 / 19.05 | 1.58 / 4.70 | 1.17 / 4.32 |
| wterm DOM | 12.31 / 19.27 | 1.16 / 2.70 | 1.55 / 5.02 |

### Why was a result withheld?

The controller requests 16 keys against a fixed schedule. A slow key dispatch can move later commands past the last load message. We require overlap both where the controller sends the messages and where the browser receives them. The table shows medians across every block of the affected setup. The last two columns measure the final key relative to the last load message on each clock. A positive gap means the key came later.

| Setup | Matched blocks | Scheduled span, ms | Issued span, ms | After last send, ms | After last receipt, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Firefox · wterm WebGL2 | 0/20 | 1096.00 | 5220.15 | 4020.58 | 2943.12 |

These gaps describe the run, including the automation and browser. They cannot isolate a parser or renderer cost. The recordings retain every request and reply.

### How long did the shared WebGL2 copies take?

This diagnostic uses wterm WebGL2 alone. We ran the short PTY test with and without timing its calls to drawImage. Each browser ran four pairs in alternating order. Both conditions record WebSocket events. The timed run forwards every call and measures elapsed time inside copies from the WebGL surface to each visible canvas.

| Browser | Copy calls | Matched load | Issue span, ms | Window, ms | In copies, % | Calls | Time per call, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome | Ordinary | 4/4 | 1095.65 | 1402.16 | — | — | — |
| Chrome | Timed | 4/4 | 1096.33 | 1401.48 | 0.79 | 4160 | 0.005 / 0.050 |
| Firefox | Ordinary | 0/4 | 6468.87 | 6942.35 | — | — | — |
| Firefox | Timed | 0/4 | 6597.53 | 7033.57 | 99.27 | 340 | 74.580 / 77.900 |
| WebKit | Ordinary | 4/4 | 1095.77 | 1402.51 | — | — | — |
| WebKit | Timed | 4/4 | 1096.33 | 1402.62 | 0.23 | 4112 | 0.000 / 0.020 |

Issue span covers the first through last command in the group of 16. The diagnostic window starts with the first load message delivered to the page. It ends at the last write of neighbor output or the outgoing final report, whichever came later. We count time inside the calls that overlaps that window. These three columns are page medians.

We verified a single WebGL source per instrumented page, with recorded dimensions of 4096 × 4096 pixels, and copies to all seven panes. The final two columns count whole calls in the window and give their median / 95th percentile. The browser clock can round short calls to zero. A synchronous call can include waits for work submitted earlier. This test cannot separate driver, graphics processor and browser costs, and it contributes no points to the latency comparison.

### Where did the program wait?

The first four columns split the round trip at the PTY bridge. They run from issuing a key to receiving it at the bridge, from there to sending the program’s output, from that send to receiving the terminal’s cursor report and finally to receiving the program’s confirmation. The third interval includes both directions of the WebSocket trip, browser scheduling and terminal work. No image is required.

| Setup | Key to bridge | PTY output | Return report | Confirmation | Key handling | Default minus setup | Offscreen minus setup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome · VT.js default WebGL2 | 0.97 | 0.23 | 9.50 | 0.16 | 0.10 | — | -9.25 (20/20) |
| Chrome · VT.js OffscreenCanvas | 1.07 | 0.25 | 0.44 | 0.09 | 0.10 | 9.25 (0/20) | — |
| Chrome · xterm.js WebGL2 | 1.10 | 0.23 | 9.28 | 0.17 | 0.06 | 0.14 (9/20) | -9.89 (20/20) |
| Chrome · wterm WebGL2 | 1.07 | 0.26 | 9.90 | 0.20 | 0.08 | -0.31 (13/20) | -9.55 (20/20) |
| Chrome · ghostty-web Canvas | 0.47 | 0.13 | 12.81 | 0.08 | 0.02 | -1.23 (18/20) | -11.19 (20/20) |
| Chrome · VT.js Canvas | 0.72 | 0.19 | 11.56 | 0.14 | 0.07 | -0.86 (15/20) | -10.07 (20/20) |
| Chrome · xterm.js DOM | 0.89 | 0.20 | 10.94 | 0.13 | 0.05 | -1.09 (16/20) | -10.40 (20/20) |
| Chrome · wterm DOM | 0.85 | 0.21 | 11.21 | 0.13 | 0.06 | -1.47 (18/20) | -10.67 (20/20) |
| Firefox · VT.js default WebGL2 | 1.12 | 0.22 | 0.67 | 0.08 | 0.14 | — | -0.02 (10/20) |
| Firefox · VT.js OffscreenCanvas | 1.14 | 0.20 | 0.65 | 0.08 | 0.12 | 0.02 (10/20) | — |
| Firefox · xterm.js WebGL2 | 0.93 | 0.19 | 0.42 | 0.07 | 0.08 | 0.38 (2/20) | 0.38 (1/20) |
| Firefox · wterm WebGL2 | — | — | — | — | — | — | — |
| Firefox · ghostty-web Canvas | 0.51 | 0.12 | 0.20 | 0.03 | 0.02 | 1.03 (0/20) | 1.16 (0/20) |
| Firefox · VT.js Canvas | 0.96 | 0.17 | 0.43 | 0.06 | 0.10 | 0.37 (2/20) | 0.48 (1/20) |
| Firefox · xterm.js DOM | 0.91 | 0.18 | 0.36 | 0.06 | 0.06 | 0.44 (0/20) | 0.59 (0/20) |
| Firefox · wterm DOM | 0.67 | 0.16 | 0.26 | 0.04 | 0.06 | 0.93 (0/20) | 1.00 (0/20) |
| WebKit · VT.js default WebGL2 | 1.03 | 0.20 | 0.51 | 0.07 | 0.14 | — | -0.18 (12/20) |
| WebKit · VT.js OffscreenCanvas | 0.72 | 0.13 | 0.37 | 0.04 | 0.08 | 0.18 (8/20) | — |
| WebKit · xterm.js WebGL2 | 0.91 | 0.17 | 0.46 | 0.06 | 0.06 | 0.24 (0/20) | 0.05 (9/20) |
| WebKit · wterm WebGL2 | 1.05 | 0.17 | 0.33 | 0.04 | 0.26 | 0.33 (2/20) | 0.32 (8/20) |
| WebKit · ghostty-web Canvas | 0.70 | 0.15 | 0.35 | 0.05 | 0.02 | 0.51 (0/20) | 0.35 (6/20) |
| WebKit · VT.js Canvas | 1.08 | 0.20 | 0.48 | 0.07 | 0.14 | 0.01 (10/20) | -0.24 (11/20) |
| WebKit · xterm.js DOM | 0.65 | 0.13 | 0.33 | 0.04 | 0.04 | 0.62 (0/20) | 0.40 (1/20) |
| WebKit · wterm DOM | 0.94 | 0.15 | 0.36 | 0.05 | 0.22 | 0.31 (1/20) | 0.05 (10/20) |

Times are medians in milliseconds. Each part has its own distribution, so the medians need not sum to the overall median. Key handling measures the browser interval from keydown to the terminal’s input event. It falls within the first interval. The final two columns compare the complete round trip at matching positions. Each shows the paired median and the count of blocks where the named VT.js WebGL2 mode was earlier.

### Where did the slowest replies wait?

For each setup and browser, take the 16 slowest of the 320 confirmed responses under load, breaking ties in recording order. The table shows the number of blocks represented and the **mean milliseconds** for those exact commands. The four stages sum to the mean total before rounding. Use the percentile table above to compare how often a delay occurred.

| Setup | Blocks | Key to bridge | PTY output | Return report | Confirmation | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome · VT.js default WebGL2 | 13 | 1.58 | 0.37 | 15.93 | 0.23 | 18.11 |
| Chrome · VT.js OffscreenCanvas | 11 | 1.79 | 0.49 | 1.52 | 0.18 | 3.97 |
| Chrome · xterm.js WebGL2 | 10 | 1.94 | 0.46 | 15.74 | 0.45 | 18.58 |
| Chrome · wterm WebGL2 | 12 | 2.01 | 0.36 | 16.19 | 0.39 | 18.95 |
| Chrome · ghostty-web Canvas | 12 | 2.02 | 0.18 | 15.34 | 0.08 | 17.62 |
| Chrome · VT.js Canvas | 12 | 2.57 | 0.32 | 16.53 | 0.17 | 19.59 |
| Chrome · xterm.js DOM | 11 | 3.14 | 0.30 | 16.46 | 0.18 | 20.08 |
| Chrome · wterm DOM | 9 | 2.47 | 0.22 | 17.50 | 0.17 | 20.36 |
| Firefox · VT.js default WebGL2 | 10 | 2.25 | 0.74 | 1.75 | 0.09 | 4.84 |
| Firefox · VT.js OffscreenCanvas | 10 | 1.99 | 0.27 | 2.35 | 0.10 | 4.71 |
| Firefox · xterm.js WebGL2 | 12 | 2.85 | 0.25 | 2.03 | 0.09 | 5.21 |
| Firefox · wterm WebGL2 | — | — | — | — | — | — |
| Firefox · ghostty-web Canvas | 11 | 4.37 | 0.13 | 1.08 | 0.03 | 5.61 |
| Firefox · VT.js Canvas | 12 | 3.77 | 0.20 | 2.56 | 0.07 | 6.60 |
| Firefox · xterm.js DOM | 9 | 3.29 | 0.20 | 1.45 | 0.07 | 5.01 |
| Firefox · wterm DOM | 12 | 1.94 | 0.19 | 0.82 | 0.05 | 3.00 |
| WebKit · VT.js default WebGL2 | 10 | 3.72 | 0.31 | 1.80 | 0.08 | 5.90 |
| WebKit · VT.js OffscreenCanvas | 10 | 1.24 | 0.15 | 5.91 | 0.06 | 7.36 |
| WebKit · xterm.js WebGL2 | 12 | 2.54 | 0.23 | 2.45 | 0.09 | 5.31 |
| WebKit · wterm WebGL2 | 11 | 2.15 | 0.23 | 0.75 | 0.06 | 3.19 |
| WebKit · ghostty-web Canvas | 11 | 2.86 | 0.20 | 2.53 | 0.07 | 5.66 |
| WebKit · VT.js Canvas | 12 | 3.81 | 0.30 | 1.22 | 0.09 | 5.43 |
| WebKit · xterm.js DOM | 12 | 2.59 | 0.16 | 1.86 | 0.07 | 4.67 |
| WebKit · wterm DOM | 10 | 3.57 | 0.18 | 1.80 | 0.14 | 5.70 |

These groups contain different commands. A long return interval could include waiting for the browser to receive the message. The separate browser-clock experiment below times that boundary directly.

### How much time remained after the output arrived?

A separate short run follows the key and the program’s response on the browser’s own clock. We kept the same PTY and verified every reply. Key handling starts at trusted keydown and ends at the call to send the key. The trip includes the local program and the wait for the browser to deliver its output. Key to output spans those two intervals for each key. The report interval starts just before calling write and stops at the call to send the correct cursor report. Pairs give the median / 95th percentile. The count and maximum make occasional long waits visible even when they affect fewer than 5% of keys.

| Setup | Matched blocks | Key handling, ms | Trip, ms | Key to output, ms | Report, ms | Report ≥ 1 ms | Max report, ms | Key to report, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome · VT.js default WebGL2 | 12/12 | 0.09 / 0.12 | 9.23 / 15.35 | 9.32 / 15.44 | 0.14 / 0.27 | 5/192 | 16.055 | 10.30 / 15.84 |
| Chrome · VT.js OffscreenCanvas | 12/12 | 0.09 / 0.14 | 0.64 / 1.40 | 0.75 / 1.52 | 0.09 / 0.16 | 0/192 | 0.335 | 0.86 / 1.62 |
| Chrome · xterm.js WebGL2 | 12/12 | 0.06 / 0.08 | 9.11 / 16.24 | 9.17 / 16.30 | 0.05 / 0.08 | 0/192 | 0.130 | 9.22 / 16.38 |
| Chrome · wterm WebGL2 | 12/12 | 0.08 / 0.14 | 9.77 / 15.96 | 9.87 / 16.06 | 0.06 / 0.10 | 0/192 | 0.140 | 9.94 / 16.11 |
| Chrome · ghostty-web Canvas | 12/12 | 0.02 / 0.02 | 13.22 / 16.20 | 13.24 / 16.22 | 0.03 / 0.04 | 0/192 | 0.060 | 13.26 / 16.25 |
| Chrome · VT.js Canvas | 12/12 | 0.07 / 0.10 | 11.13 / 16.38 | 11.20 / 16.49 | 0.07 / 0.18 | 2/192 | 15.225 | 11.53 / 16.56 |
| Firefox · VT.js default WebGL2 | 12/12 | 0.12 / 0.20 | 0.70 / 1.68 | 0.82 / 1.88 | 0.12 / 0.28 | 1/192 | 1.700 | 0.97 / 2.24 |
| Firefox · VT.js OffscreenCanvas | 12/12 | 0.12 / 0.24 | 0.70 / 1.86 | 0.84 / 2.24 | 0.14 / 0.24 | 2/192 | 1.280 | 0.98 / 2.60 |
| Firefox · xterm.js WebGL2 | 12/12 | 0.06 / 0.14 | 0.60 / 2.38 | 0.68 / 2.44 | 0.06 / 0.12 | 0/192 | 0.220 | 0.74 / 2.56 |
| Firefox · wterm WebGL2 | 0/12 | — / — | — / — | — / — | — / — | — | — | — / — |
| Firefox · ghostty-web Canvas | 12/12 | 0.02 / 0.06 | 0.36 / 0.50 | 0.38 / 0.54 | 0.04 / 0.06 | 0/192 | 0.080 | 0.42 / 0.60 |
| Firefox · VT.js Canvas | 12/12 | 0.10 / 0.22 | 0.60 / 1.52 | 0.72 / 1.86 | 0.12 / 0.22 | 0/192 | 0.380 | 0.86 / 1.98 |
| WebKit · VT.js default WebGL2 | 12/12 | 0.14 / 0.18 | 0.74 / 4.02 | 0.88 / 4.18 | 0.10 / 0.18 | 0/192 | 0.260 | 1.00 / 4.34 |
| WebKit · VT.js OffscreenCanvas | 12/12 | 0.08 / 0.12 | 0.58 / 5.02 | 0.66 / 5.08 | 0.08 / 0.12 | 0/192 | 0.580 | 0.76 / 5.20 |
| WebKit · xterm.js WebGL2 | 12/12 | 0.06 / 0.10 | 0.68 / 1.22 | 0.74 / 1.30 | 0.04 / 0.08 | 0/192 | 0.140 | 0.79 / 1.34 |
| WebKit · wterm WebGL2 | 12/12 | 0.28 / 0.40 | 0.64 / 1.18 | 0.92 / 1.46 | 0.04 / 0.08 | 0/192 | 0.180 | 0.96 / 1.52 |
| WebKit · ghostty-web Canvas | 12/12 | 0.02 / 0.06 | 0.58 / 3.16 | 0.60 / 3.20 | 0.04 / 0.06 | 0/192 | 0.080 | 0.64 / 3.26 |
| WebKit · VT.js Canvas | 12/12 | 0.14 / 0.18 | 0.81 / 2.32 | 0.94 / 2.42 | 0.10 / 0.20 | 1/192 | 2.880 | 1.06 / 2.72 |

Each setup scheduled 192 keys against six streams, across twelve blocks. A load mismatch withholds all timing columns for that setup. The last column covers the entire browser interval. The controller’s command, the return to the program and the final acknowledgement fall outside it. These results never enter the main comparison.

### Did the reply leave before write returned?

The host called write with the bytes alone, without a completion callback. We bracketed the foreground call in the socket handler and recorded when the host began sending the reply. Compare the send timestamp with the timestamp immediately after the call. An earlier timestamp can show synchronous handling. Equal clock readings leave the order unknown.

| Setup | Call bracket, ms | Earlier | Equal | Later | After return, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chrome · VT.js default WebGL2 | 0.03 / 0.05 | 0 | 0 | 192 | 0.12 / 0.23 |
| Chrome · VT.js OffscreenCanvas | 0.02 / 0.04 | 0 | 0 | 192 | 0.07 / 0.13 |
| Chrome · xterm.js WebGL2 | 0.09 / 0.14 | 192 | 0 | 0 | — |
| Chrome · wterm WebGL2 | 0.11 / 0.17 | 192 | 0 | 0 | — |
| Chrome · ghostty-web Canvas | 0.04 / 0.06 | 192 | 0 | 0 | — |
| Chrome · VT.js Canvas | 0.01 / 0.04 | 0 | 0 | 192 | 0.06 / 0.14 |
| Firefox · VT.js default WebGL2 | 0.04 / 0.08 | 0 | 0 | 192 | 0.09 / 0.22 |
| Firefox · VT.js OffscreenCanvas | 0.04 / 0.08 | 0 | 0 | 192 | 0.10 / 0.16 |
| Firefox · xterm.js WebGL2 | 0.10 / 0.20 | 191 | 1 | 0 | — |
| Firefox · wterm WebGL2 | — | — | — | — | — |
| Firefox · ghostty-web Canvas | 0.04 / 0.06 | 81 | 111 | 0 | — |
| Firefox · VT.js Canvas | 0.04 / 0.06 | 0 | 0 | 192 | 0.08 / 0.16 |
| WebKit · VT.js default WebGL2 | 0.02 / 0.04 | 0 | 0 | 192 | 0.08 / 0.16 |
| WebKit · VT.js OffscreenCanvas | 0.00 / 0.02 | 0 | 0 | 192 | 0.06 / 0.10 |
| WebKit · xterm.js WebGL2 | 0.08 / 0.12 | 180 | 12 | 0 | — |
| WebKit · wterm WebGL2 | 0.06 / 0.10 | 164 | 28 | 0 | — |
| WebKit · ghostty-web Canvas | 0.06 / 0.08 | 143 | 49 | 0 | — |
| WebKit · VT.js Canvas | 0.02 / 0.04 | 0 | 0 | 192 | 0.08 / 0.16 |

The time columns give the median / 95th percentile. The last column includes only positive delays after return. Queuing and parsing can both contribute. Neither bracket measures paint.

Browser clock precision can hide short intervals. We checked each measured duration against the enclosing interval on the controller for the key, the reply and the whole round trip. Across all typed keys, the largest excess over the enclosing time was Chrome 0.000 ms, Firefox 0.000 ms, WebKit 0.000 ms. Zero means the browser interval always fit to the precision shown.

### Program responses by workload

These are the median / 95th percentile milliseconds to a confirmed cursor report. The opening banner starts at navigation. Other rows start with a key command. Each setup has 20 openings, 320 requests per interactive status row and 160 per large command. We withhold all timings for a row and setup if any block missed the required background load. Every reply still has to be correct.

<details>
<summary>Chrome · eight workloads</summary>

| Workload | VT.js default WebGL2 | VT.js OffscreenCanvas | xterm.js WebGL2 | wterm WebGL2 | ghostty-web Canvas | VT.js Canvas | xterm.js DOM | wterm DOM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh page | 36.06 / 41.78 | 37.06 / 41.01 | 45.22 / 53.72 | 30.86 / 33.01 | 29.96 / 31.86 | 31.29 / 35.49 | 29.61 / 33.40 | 30.52 / 36.08 |
| Quiet terminal | 2.49 / 3.52 | 2.50 / 3.29 | 2.28 / 3.10 | 2.40 / 3.10 | 10.88 / 18.37 | 2.47 / 3.34 | 2.28 / 3.02 | 2.29 / 3.15 |
| Output in the same terminal | 7.96 / 14.39 | 2.03 / 2.97 | 8.37 / 14.37 | 9.71 / 16.67 | 13.35 / 17.95 | 9.07 / 16.07 | 9.05 / 16.23 | 10.96 / 17.23 |
| Six streaming neighbors | 10.90 / 17.27 | 1.99 / 3.28 | 10.89 / 17.75 | 11.35 / 17.87 | 13.85 / 17.34 | 12.53 / 18.79 | 12.08 / 19.05 | 12.31 / 19.27 |
| Plain log | 18.66 / 23.72 | 18.34 / 22.70 | 28.97 / 40.07 | 44.01 / 48.01 | 36.88 / 45.43 | 18.66 / 23.03 | 29.93 / 39.62 | 47.63 / 49.89 |
| Styled log | 33.46 / 37.30 | 33.93 / 37.42 | 40.29 / 45.07 | 47.13 / 54.54 | 51.50 / 59.40 | 34.83 / 38.36 | 44.64 / 49.60 | 52.02 / 59.57 |
| CJK text | 18.37 / 26.78 | 18.86 / 26.64 | 24.53 / 34.25 | 32.44 / 37.64 | 33.64 / 41.97 | 19.07 / 26.50 | 29.06 / 36.73 | 45.56 / 52.13 |
| Synchronized updates | 11.93 / 16.38 | 12.09 / 17.28 | 15.62 / 20.70 | 20.93 / 25.85 | 25.09 / 34.17 | 12.45 / 16.01 | 15.84 / 21.04 | 21.29 / 23.15 |

</details>

<details>
<summary>Firefox · eight workloads</summary>

| Workload | VT.js default WebGL2 | VT.js OffscreenCanvas | xterm.js WebGL2 | wterm WebGL2 | ghostty-web Canvas | VT.js Canvas | xterm.js DOM | wterm DOM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh page | 99.40 / 138.24 | 100.53 / 137.66 | 101.28 / 139.22 | 81.67 / 103.76 | 85.59 / 107.31 | 90.93 / 120.80 | 88.64 / 113.02 | 81.73 / 101.30 |
| Quiet terminal | 2.95 / 4.00 | 2.96 / 3.88 | 2.79 / 3.63 | 69.46 / 130.66 | 2.42 / 3.14 | 2.92 / 4.02 | 2.82 / 3.92 | 2.62 / 3.27 |
| Output in the same terminal | 2.44 / 3.53 | 2.44 / 3.60 | 2.25 / 3.32 | — / — | 1.28 / 5.41 | 2.26 / 4.87 | 2.02 / 4.34 | 1.97 / 4.10 |
| Six streaming neighbors | 2.16 / 3.92 | 2.25 / 4.26 | 1.70 / 4.79 | — / — | 0.89 / 5.41 | 1.69 / 5.79 | 1.58 / 4.70 | 1.16 / 2.70 |
| Plain log | 18.77 / 21.99 | 20.85 / 23.79 | 46.98 / 58.00 | 467.62 / 765.26 | 46.53 / 53.24 | 20.81 / 25.15 | 48.10 / 58.69 | 51.23 / 58.10 |
| Styled log | 37.75 / 41.34 | 39.32 / 41.36 | 54.19 / 62.86 | 498.50 / 981.79 | 57.70 / 70.32 | 40.04 / 42.45 | 55.79 / 62.07 | 59.62 / 69.59 |
| CJK text | 20.98 / 30.81 | 22.58 / 28.34 | 40.09 / 44.48 | 398.14 / 695.79 | 42.30 / 48.19 | 22.34 / 28.93 | 43.72 / 46.97 | 48.04 / 57.11 |
| Synchronized updates | 13.20 / 18.55 | 14.13 / 21.19 | 26.70 / 29.28 | 37.45 / 74.11 | 33.16 / 37.58 | 13.38 / 20.46 | 26.58 / 29.83 | 24.19 / 26.64 |

</details>

<details>
<summary>WebKit · eight workloads</summary>

| Workload | VT.js default WebGL2 | VT.js OffscreenCanvas | xterm.js WebGL2 | wterm WebGL2 | ghostty-web Canvas | VT.js Canvas | xterm.js DOM | wterm DOM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh page | 142.37 / 165.65 | 142.70 / 167.15 | 155.70 / 167.61 | 135.87 / 157.95 | 135.16 / 156.17 | 138.35 / 160.63 | 138.68 / 160.45 | 135.61 / 144.95 |
| Quiet terminal | 3.39 / 4.47 | 3.04 / 3.79 | 2.92 / 3.82 | 3.03 / 3.83 | 2.46 / 3.21 | 3.49 / 4.52 | 2.88 / 3.72 | 2.98 / 3.90 |
| Output in the same terminal | 2.03 / 3.56 | 2.59 / 5.14 | 2.00 / 3.49 | 1.77 / 3.02 | 1.76 / 6.08 | 2.06 / 3.90 | 1.59 / 5.61 | 1.89 / 5.74 |
| Six streaming neighbors | 1.86 / 5.27 | 1.64 / 6.92 | 1.66 / 4.71 | 1.65 / 2.84 | 1.26 / 5.20 | 1.87 / 5.07 | 1.17 / 4.32 | 1.55 / 5.02 |
| Plain log | 19.11 / 23.42 | 20.92 / 27.59 | 24.18 / 35.98 | 39.53 / 68.40 | 29.86 / 31.95 | 19.50 / 23.96 | 25.97 / 32.62 | 47.91 / 53.25 |
| Styled log | 31.56 / 34.65 | 36.45 / 40.43 | 38.72 / 46.03 | 43.44 / 67.31 | 56.75 / 67.73 | 31.60 / 35.08 | 42.98 / 48.93 | 51.01 / 59.56 |
| CJK text | 18.75 / 26.53 | 22.73 / 29.67 | 22.64 / 38.22 | 31.15 / 49.88 | 26.09 / 28.29 | 18.68 / 24.31 | 26.64 / 35.36 | 40.04 / 50.04 |
| Synchronized updates | 11.13 / 16.76 | 14.67 / 18.94 | 13.02 / 19.08 | 19.81 / 22.90 | 23.89 / 26.25 | 11.13 / 15.01 | 13.11 / 19.87 | 21.07 / 23.58 |

</details>

## Foreground work in Chrome

Milliseconds to capture **50% / 95% of all requests**, with coverage in parentheses. A dash means too few images arrived to reach that fraction. Only the six-neighbor row has other active panes. The large commands include 16,384-line logs and 512 synchronized updates. The last two rows schedule output at the indicated rate without a keyboard event.

| Workload | VT.js default WebGL2 | VT.js OffscreenCanvas | xterm.js WebGL2 | wterm WebGL2 | ghostty-web Canvas | VT.js Canvas | xterm.js DOM | wterm DOM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh page | 54.17 / 63.32 (20/20) | 53.06 / 59.09 (20/20) | 69.64 / 79.03 (20/20) | 55.49 / 60.81 (20/20) | 49.47 / 58.11 (20/20) | 47.41 / 58.82 (20/20) | 51.81 / 59.22 (20/20) | 46.02 / 58.62 (20/20) |
| Quiet terminal | 9.19 / 25.01 (320/320) | 8.82 / 12.54 (320/320) | 8.94 / 16.30 (320/320) | 12.12 / 22.43 (320/320) | 34.56 / 42.41 (320/320) | 9.40 / 20.58 (320/320) | 9.74 / 17.59 (320/320) | 9.86 / 17.07 (320/320) |
| Output in the same terminal | 30.73 / 37.48 (320/320) | 17.46 / 24.35 (320/320) | 30.66 / 37.21 (320/320) | 33.97 / 40.90 (320/320) | 34.50 / 41.51 (320/320) | 32.92 / 41.94 (320/320) | 33.27 / 42.03 (310/320) | 32.71 / 38.88 (320/320) |
| Six streaming neighbors | 32.84 / 39.82 (320/320) | 18.99 / 26.33 (320/320) | 33.05 / 39.72 (320/320) | 34.91 / 42.52 (320/320) | 35.72 / 42.81 (320/320) | 33.35 / 39.99 (320/320) | 33.10 / 39.65 (320/320) | 34.14 / 40.60 (320/320) |
| Plain log | 34.46 / — (136/160) | 49.44 / — (143/160) | 44.05 / — (151/160) | 54.69 / 64.90 (160/160) | 50.90 / 57.93 (160/160) | 36.66 / — (133/160) | 44.01 / 58.27 (159/160) | 55.93 / 64.75 (160/160) |
| Styled log | 45.05 / 57.42 (157/160) | 60.89 / 69.77 (160/160) | 52.14 / 102.34 (155/160) | 59.41 / 70.02 (160/160) | 63.37 / — (145/160) | 47.54 / 57.32 (158/160) | 56.77 / 79.43 (160/160) | 61.84 / 80.97 (160/160) |
| CJK text | 32.06 / 43.56 (158/160) | 48.11 / 58.30 (160/160) | 37.99 / 96.82 (153/160) | 43.15 / 53.72 (160/160) | 49.02 / — (146/160) | 35.44 / — (148/160) | 43.78 / 63.92 (160/160) | 64.32 / 79.72 (160/160) |
| Synchronized updates | 25.69 / — (141/160) | 42.90 / — (143/160) | 28.81 / 41.31 (160/160) | 29.96 / 44.98 (153/160) | 35.29 / 43.26 (160/160) | 27.72 / — (139/160) | 29.23 / 38.89 (160/160) | 29.36 / 38.05 (160/160) |
| 30 updates/s | 12.06 / 17.09 (594/600) | 8.42 / 13.75 (595/600) | 11.84 / 17.93 (595/600) | 16.28 / 21.12 (596/600) | 18.60 / 22.76 (581/600) | 15.08 / — (516/600) | 15.06 / 19.93 (587/600) | 14.64 / 19.81 (597/600) |
| 120 updates/s | 21.34 / — (1216/2400) | 34.34 / — (1222/2400) | 21.01 / — (1215/2400) | 24.69 / — (1206/2400) | 22.71 / — (1213/2400) | — / — (1169/2400) | 20.79 / — (1211/2400) | 22.96 / — (1210/2400) |

## CPU and layout while the neighbors streamed

In the same two-second windows, Chrome reported CPU time for the renderer main thread and the whole renderer process. Percentages use one core as 100%. The process includes other renderer threads. GPU and host costs are outside these numbers. A missing clock produces a dash. The last two columns count blocks where the named VT.js WebGL2 mode used less main-thread CPU time per second than the listed setup.

| Setup | Thread CPU, % | Process CPU, % | Script time, % | Layouts | Style recalculations | Lower for default | Lower for offscreen |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 10.16 / 11.29 | 13.84 / 16.00 | 6.50 / 7.71 | 0.00 / 0.00 | 0.00 / 0.00 | — | 0/20 |
| VT.js OffscreenCanvas | 13.73 / 16.03 | 17.97 / 21.32 | 8.19 / 9.00 | 0.00 / 0.00 | 0.00 / 0.00 | 20/20 | — |
| xterm.js WebGL2 | 12.70 / 14.39 | 16.51 / 19.14 | 4.59 / 5.56 | 120.00 / 120.00 | 120.00 / 120.00 | 19/20 | 7/20 |
| wterm WebGL2 | 12.32 / 14.08 | 16.57 / 18.80 | 7.25 / 8.54 | 120.00 / 120.00 | 120.00 / 120.00 | 20/20 | 3/20 |
| ghostty-web Canvas | 19.36 / 19.86 | 20.87 / 21.53 | 13.10 / 13.50 | 0.00 / 0.00 | 0.00 / 0.00 | 20/20 | 20/20 |
| VT.js Canvas | 15.75 / 17.47 | 18.45 / 20.26 | 7.91 / 8.81 | 0.00 / 0.00 | 0.00 / 0.00 | 20/20 | 18/20 |
| xterm.js DOM | 22.78 / 24.76 | 29.53 / 31.77 | 4.05 / 4.53 | 240.00 / 240.00 | 240.00 / 240.00 | 20/20 | 20/20 |
| wterm DOM | 21.16 / 22.81 | 29.10 / 31.36 | 7.11 / 7.86 | 120.00 / 120.00 | 0.00 / 0.00 | 20/20 | 19/20 |
| Repeat of VT.js default | 9.90 / 11.29 | 13.75 / 15.95 | 6.53 / 7.18 | 0.00 / 0.00 | 0.00 / 0.00 | 9/20 | 0/20 |
| Repeat of VT.js OffscreenCanvas | 13.72 / 14.93 | 18.29 / 20.16 | 7.52 / 8.85 | 0.00 / 0.00 | 0.00 / 0.00 | 20/20 | 8/20 |

The main-thread task fraction above measures elapsed time inside tasks. It includes periods when a task could not run on a CPU. Script time is the fraction of elapsed time inside scripts. Thread CPU measures time spent executing, including work outside those tasks.

Both CPU experiments include a window animation callback that records intervals throughout the sample. The main latency measurements run without that monitor.

Each packet calls all six terminals. A packet counts here when the browser started and finished those calls inside the CPU sample. The last columns show how much time was left after the last call returned. Negative values mean it returned after sampling ended. A queued write can still be waiting for parsing or paint.

| Setup | Packets in window | All 120 | Median left, ms | Least left, ms |
| --- | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 2400/2400 | 20/20 | 17.31 | 14.59 |
| VT.js OffscreenCanvas | 2400/2400 | 20/20 | 16.61 | 14.76 |
| xterm.js WebGL2 | 2400/2400 | 20/20 | 17.38 | 15.41 |
| wterm WebGL2 | 2400/2400 | 20/20 | 17.03 | 14.72 |
| ghostty-web Canvas | 2400/2400 | 20/20 | 16.38 | 15.30 |
| VT.js Canvas | 2400/2400 | 20/20 | 17.24 | 15.04 |
| xterm.js DOM | 2400/2400 | 20/20 | 16.96 | 13.91 |
| wterm DOM | 2400/2400 | 20/20 | 16.80 | 15.25 |
| Repeat of VT.js default | 2400/2400 | 20/20 | 17.31 | 15.04 |
| Repeat of VT.js OffscreenCanvas | 2400/2400 | 20/20 | 17.32 | 15.67 |

## CPU on the same renderer thread

In a separate control, four same-origin frames each show seven terminals. All stay visible. Only the six neighbors in one frame receive output at a time. Each browser visits the setups in balanced order and then in reverse. Every visit gets 36 warmups and 120 scheduled updates per pane over two seconds.

Each VT.js WebGL2 mode runs in its own set of 16 browsers with the same three peers. The order of the two modes alternates between blocks. We average the CPU percentages of the two visits before comparing setups within each browser. Repeat gap is the absolute difference between the two thread CPU readings in percentage points. The final column gives the median paired difference in points and how many blocks favored the named VT.js mode.

### VT.js default WebGL2 with three peers

| Setup | Thread CPU, % | Process CPU, % | Repeat gap | VT.js minus peer |
| --- | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 11.23 / 12.07 | 17.34 / 18.33 | 0.52 / 4.91 | — |
| xterm.js WebGL2 | 17.65 / 20.52 | 22.81 / 25.77 | 0.52 / 4.20 | -6.86 (16/16) |
| wterm WebGL2 | 13.16 / 15.69 | 18.13 / 21.56 | 0.81 / 4.48 | -2.02 (16/16) |
| ghostty-web Canvas | 19.88 / 20.16 | 21.79 / 22.21 | 0.21 / 0.75 | -8.72 (16/16) |

Across 128 visits, the measured packets took 1983.77–1987.03 ms from first to last delivery. The target for 119 intervals was 1983.33 ms. With output stopped, thread CPU was 2.23 / 2.51%. We include the cost of the other idle applications throughout.

Each packet calls all six terminals. A packet counts here when the browser started and finished those calls inside the CPU sample. The last columns show how much time was left after the last call returned. Negative values mean it returned after sampling ended. A queued write can still be waiting for parsing or paint.

| Setup | Packets in window | All 120 | Median left, ms | Least left, ms |
| --- | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 3840/3840 | 32/32 | 16.58 | 14.75 |
| xterm.js WebGL2 | 3840/3840 | 32/32 | 17.13 | 14.39 |
| wterm WebGL2 | 3840/3840 | 32/32 | 16.21 | 14.24 |
| ghostty-web Canvas | 3840/3840 | 32/32 | 17.03 | 14.36 |

### VT.js OffscreenCanvas with three peers

| Setup | Thread CPU, % | Process CPU, % | Repeat gap | VT.js minus peer |
| --- | ---: | ---: | ---: | ---: |
| VT.js OffscreenCanvas | 14.43 / 15.68 | 20.16 / 21.52 | 1.03 / 3.25 | — |
| xterm.js WebGL2 | 17.98 / 20.91 | 23.00 / 25.93 | 0.49 / 1.30 | -3.76 (16/16) |
| wterm WebGL2 | 13.56 / 16.22 | 18.80 / 22.22 | 0.63 / 2.99 | 0.73 (4/16) |
| ghostty-web Canvas | 19.72 / 20.46 | 21.84 / 22.50 | 0.26 / 0.71 | -5.39 (16/16) |

Across 128 visits, the measured packets took 1983.89–1986.50 ms from first to last delivery. The target for 119 intervals was 1983.33 ms. With output stopped, thread CPU was 2.17 / 2.82%. We include the cost of the other idle applications throughout.

Each packet calls all six terminals. A packet counts here when the browser started and finished those calls inside the CPU sample. The last columns show how much time was left after the last call returned. Negative values mean it returned after sampling ended. A queued write can still be waiting for parsing or paint.

| Setup | Packets in window | All 120 | Median left, ms | Least left, ms |
| --- | ---: | ---: | ---: | ---: |
| VT.js OffscreenCanvas | 3840/3840 | 32/32 | 16.64 | 14.50 |
| xterm.js WebGL2 | 3840/3840 | 32/32 | 17.20 | 14.83 |
| wterm WebGL2 | 3840/3840 | 32/32 | 16.71 | 15.14 |
| ghostty-web Canvas | 3840/3840 | 32/32 | 17.10 | 15.35 |

## Memory, animation callbacks and downloads

The first two columns give MiB after collection in Chrome’s JavaScript isolate, excluding GPU storage and some native allocations. Callback gap summarizes the median interval between consecutive animation callbacks on each page. There are 20 resource samples per setup, so the nearest-rank 95th percentile is the second largest. Download totals include all required JavaScript, CSS, WebAssembly and renderer addons in the timed build, compressed with Brotli.

| Setup | JS heap | Backing storage | Callback gap, ms | Download, KiB |
| --- | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 3.37 / 3.38 | 0.73 / 0.73 | 16.67 / 16.67 | 307.09 |
| VT.js OffscreenCanvas | 3.39 / 3.39 | 0.73 / 0.73 | 16.67 / 16.67 | 307.09 |
| xterm.js WebGL2 | 4.73 / 4.74 | 2.33 / 2.33 | 16.67 / 16.67 | 88.75 |
| wterm WebGL2 | 2.70 / 2.73 | 1.30 / 1.30 | 16.67 / 16.67 | 67.87 |
| ghostty-web Canvas | 1.90 / 1.90 | 1.17 / 1.17 | 16.67 / 16.67 | 145.47 |
| VT.js Canvas | 2.91 / 2.91 | 0.25 / 0.25 | 16.67 / 16.67 | 295.41 |
| xterm.js DOM | 3.82 / 3.82 | 1.56 / 1.56 | 16.67 / 16.67 | 73.27 |
| wterm DOM | 2.47 / 2.50 | 1.20 / 1.20 | 16.67 / 16.67 | 67.87 |

## What could we see in the other panes?

A separate Chrome run sent each neighbor its own message, 60 times a second. Every message changed nine text rows and a row of colored cells encoding the pane and update number. We decoded all seven panes from the same images after the screencast stopped. Delivery measures browser keydown to the start of the foreground answer's WebSocket handler.

**Six messages due together each tick**

| Setup | Delivery, ms | Key to image, ms | Updates seen | Update to image, ms | Age at key command, ms | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 9.26 / 14.95 | 33.08 / 39.14 (192/192) | 5656/6126 | 19.94 / 22.89 | 30.27 / 35.89 (1152/1152) | 72/72 |
| VT.js OffscreenCanvas | 0.52 / 0.96 | 18.41 / 25.08 (192/192) | 5706/6126 | 19.81 / 22.94 | 30.13 / 36.42 (1152/1152) | 72/72 |
| xterm.js WebGL2 | 8.60 / 14.47 | 33.10 / 44.45 (192/192) | 5692/6126 | 20.14 / 35.37 | 30.38 / 43.38 (1152/1152) | 72/72 |
| wterm WebGL2 | 8.71 / 15.02 | 34.91 / 65.74 (192/192) | 4950/6126 | 22.41 / 26.58 | 32.61 / — (1062/1152) | 72/72 |
| ghostty-web Canvas | 12.28 / 15.37 | 35.32 / 42.47 (192/192) | 5619/6126 | 21.26 / 23.95 | 30.88 / 37.40 (1152/1152) | 72/72 |
| VT.js Canvas | 9.96 / 15.08 | 33.46 / 39.45 (192/192) | 5649/6126 | 20.78 / 23.47 | 31.02 / 37.18 (1152/1152) | 72/72 |

**Six messages evenly spaced within each tick**

| Setup | Delivery, ms | Key to image, ms | Updates seen | Update to image, ms | Age at key command, ms | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 8.87 / 16.44 | 32.74 / 40.54 (192/192) | 5107/6126 | 15.66 / 23.19 | 23.71 / 35.77 (1152/1152) | 72/72 |
| VT.js OffscreenCanvas | 0.45 / 0.72 | 16.56 / 24.97 (192/192) | 5500/6126 | 14.69 / 22.29 | 24.45 / 36.28 (1152/1152) | 72/72 |
| xterm.js WebGL2 | 8.87 / 15.90 | 32.99 / 44.46 (192/192) | 5205/6126 | 16.08 / 27.61 | 24.94 / 38.38 (1152/1152) | 72/72 |
| wterm WebGL2 | 8.50 / 15.84 | 34.64 / 65.10 (192/192) | 4476/6126 | 17.68 / 25.47 | 26.95 / — (1068/1152) | 72/72 |
| ghostty-web Canvas | 10.03 / 14.88 | 34.44 / 42.39 (192/192) | 5175/6126 | 17.36 / 24.87 | 25.52 / 37.26 (1152/1152) | 72/72 |
| VT.js Canvas | 9.39 / 15.70 | 33.33 / 41.36 (192/192) | 5143/6126 | 16.60 / 24.06 | 24.77 / 36.65 (1152/1152) | 72/72 |

<details>
<summary>Paired differences for VT.js OffscreenCanvas</summary>

Match the same key and pane in each block, then subtract the listed setup’s time from the OffscreenCanvas time. Negative values favor OffscreenCanvas. Parentheses count blocks with lower times and matching positions with observations on both pages. Age comparisons use only positions with a known age in both setups.

| Offscreen minus setup | Messages | Foreground image, ms | Neighbor age, ms |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | together | -16.75 (12/12 blocks, 192/192 pairs) | -0.01 (7/12 blocks, 1152/1152 pairs) |
| xterm.js WebGL2 | together | -16.92 (12/12 blocks, 192/192 pairs) | -0.01 (6/12 blocks, 1152/1152 pairs) |
| wterm WebGL2 | together | -19.27 (12/12 blocks, 192/192 pairs) | -0.26 (8/12 blocks, 1062/1152 pairs) |
| ghostty-web Canvas | together | -18.13 (12/12 blocks, 192/192 pairs) | 0.12 (3/12 blocks, 1152/1152 pairs) |
| VT.js Canvas | together | -17.40 (12/12 blocks, 192/192 pairs) | 0.05 (6/12 blocks, 1152/1152 pairs) |
| VT.js default WebGL2 | staggered | -17.66 (12/12 blocks, 192/192 pairs) | 0.05 (4/12 blocks, 1152/1152 pairs) |
| xterm.js WebGL2 | staggered | -17.08 (12/12 blocks, 192/192 pairs) | 0.00 (6/12 blocks, 1152/1152 pairs) |
| wterm WebGL2 | staggered | -19.36 (12/12 blocks, 192/192 pairs) | -0.10 (9/12 blocks, 1068/1152 pairs) |
| ghostty-web Canvas | staggered | -19.30 (12/12 blocks, 192/192 pairs) | -0.11 (9/12 blocks, 1152/1152 pairs) |
| VT.js Canvas | staggered | -18.39 (12/12 blocks, 192/192 pairs) | 0.03 (4/12 blocks, 1152/1152 pairs) |

</details>

<details>
<summary>Did the messages arrive at the requested spacing?</summary>

These are the median / 95th percentile delays relative to the controller’s send deadlines and the gaps between adjacent messages as the browser received them. Negative delays mean the send started early. The simultaneous schedule puts six messages at one deadline. The staggered schedule sets deadlines 2.78 ms apart.

| Setup | Load | Send delay, ms | Receipt gap, ms |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | together | 2.26 / 2.97 | 0.03 / 16.99 |
| VT.js OffscreenCanvas | together | 2.37 / 2.98 | 0.03 / 16.80 |
| xterm.js WebGL2 | together | 2.21 / 2.97 | 0.03 / 16.95 |
| wterm WebGL2 | together | 2.17 / 3.00 | 0.06 / 16.85 |
| ghostty-web Canvas | together | 2.27 / 2.96 | 0.04 / 16.93 |
| VT.js Canvas | together | 2.23 / 2.98 | 0.03 / 16.96 |
| VT.js default WebGL2 | staggered | 0.98 / 1.64 | 2.49 / 3.84 |
| VT.js OffscreenCanvas | staggered | 0.99 / 1.63 | 2.49 / 3.77 |
| xterm.js WebGL2 | staggered | 0.99 / 1.64 | 2.49 / 3.79 |
| wterm WebGL2 | staggered | 0.98 / 1.62 | 2.48 / 3.85 |
| ghostty-web Canvas | staggered | 0.96 / 1.62 | 2.49 / 5.51 |
| VT.js Canvas | staggered | 0.97 / 1.63 | 2.49 / 4.29 |

</details>

Update time runs from the send to the first capture of that state and includes only states we saw. The count includes the lead-in and the tail of each stream. Age asks how old the latest captured state of each neighbor was at every foreground key command, measured from that state’s send. The counts in parentheses show how many attempts had an image or a known age. Age and key times use the 50% / 95% ranks over all attempts, including misses. Finals count the panes whose last state appeared.

The browser received adjacent messages 0.04 / 16.93 ms apart in the first condition and 2.49 / 4.02 ms apart in the second. The schedule specifies send deadlines. It cannot fix the arrival time of an individual message.

The controller sent the messages with a delay of 2.26 / 2.98 ms together and 0.98 / 1.63 ms staggered, relative to the intended schedule. We counted 0 undecodable stripes after calibration. Missing intermediate states can reflect coalescing or capture gaps. These counts cannot tell us how many physical frames the display showed.

## Which panes need the option?

These short Chrome runs test all four ways to assign OffscreenCanvas to the active pane and its six neighbors. We keep the eight setups together in each block. First we test the same ten-row broadcast as the main comparison. That message has no per-pane marker. The other tests use individual messages and measure each neighbor’s progress.

Delivery runs from keydown to foreground output in the browser. Image and age use the same 50% / 95% ranks over all requests as the separate streams experiment. Host callbacks gives the median count of extra animation callbacks between the first and last keydown.

### One message for all panes

| Setup | Delivery, ms | Key to image, ms |
| --- | ---: | ---: |
| VT.js default WebGL2 | 9.58 / 15.15 | 33.04 / 39.29 (256/256) |
| VT.js OffscreenCanvas | 0.58 / 1.22 | 18.37 / 25.60 (256/256) |
| xterm.js WebGL2 | 8.37 / 15.16 | 33.13 / 41.17 (256/256) |
| wterm WebGL2 | 8.34 / 14.53 | 34.72 / 64.37 (256/256) |
| ghostty-web Canvas | 12.35 / 16.05 | 35.36 / 42.31 (256/256) |
| VT.js Canvas | 10.57 / 16.47 | 33.55 / 40.50 (256/256) |
| VT.js offscreen on six neighbors | 0.57 / 1.22 | 18.57 / 25.93 (256/256) |
| VT.js offscreen on active pane | 9.35 / 14.65 | 28.00 / 38.25 (256/256) |

### Six staggered messages

| Setup | Delivery, ms | Key to image, ms | Age, ms | Updates seen | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 8.52 / 15.59 | 32.01 / 41.09 (256/256) | 24.28 / 35.53 (1536/1536) | 6846/8166 | 96/96 |
| VT.js OffscreenCanvas | 0.47 / 0.72 | 16.56 / 24.61 (256/256) | 23.48 / 34.96 (1536/1536) | 7343/8166 | 96/96 |
| xterm.js WebGL2 | 8.33 / 16.32 | 33.03 / 42.83 (256/256) | 24.61 / 38.01 (1536/1536) | 6928/8166 | 96/96 |
| wterm WebGL2 | 8.96 / 16.25 | 35.42 / 66.29 (256/256) | 26.76 / — (1416/1536) | 5931/8166 | 96/96 |
| ghostty-web Canvas | 10.28 / 15.14 | 34.38 / 42.81 (256/256) | 25.21 / 36.91 (1536/1536) | 6860/8166 | 96/96 |
| VT.js Canvas | 9.75 / 15.66 | 33.79 / 41.16 (256/256) | 25.36 / 37.31 (1536/1536) | 6821/8166 | 96/96 |
| VT.js offscreen on six neighbors | 0.46 / 0.82 | 17.13 / 25.73 (256/256) | 23.40 / 35.37 (1536/1536) | 7391/8166 | 96/96 |
| VT.js offscreen on active pane | 8.46 / 15.54 | 24.83 / 39.27 (256/256) | 24.08 / 35.65 (1536/1536) | 6859/8166 | 96/96 |

### Six messages together

| Setup | Delivery, ms | Key to image, ms | Age, ms | Updates seen | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 8.48 / 14.76 | 32.12 / 38.74 (256/256) | 28.89 / 35.56 (1536/1536) | 7528/8166 | 96/96 |
| VT.js OffscreenCanvas | 0.54 / 1.09 | 18.20 / 24.77 (256/256) | 29.86 / 36.06 (1536/1536) | 7620/8166 | 96/96 |
| xterm.js WebGL2 | 9.31 / 15.01 | 32.92 / 39.52 (256/256) | 30.39 / 36.83 (1536/1536) | 7600/8166 | 96/96 |
| wterm WebGL2 | 8.70 / 14.92 | 34.69 / 66.97 (256/256) | 32.46 / — (1404/1536) | 6628/8166 | 96/96 |
| ghostty-web Canvas | 12.35 / 15.81 | 35.35 / 42.66 (256/256) | 31.63 / 37.94 (1536/1536) | 7462/8166 | 96/96 |
| VT.js Canvas | 10.59 / 15.80 | 33.66 / 40.63 (256/256) | 30.41 / 36.53 (1536/1536) | 7526/8166 | 96/96 |
| VT.js offscreen on six neighbors | 0.56 / 1.14 | 18.47 / 26.19 (256/256) | 29.96 / 36.48 (1536/1536) | 7602/8166 | 96/96 |
| VT.js offscreen on active pane | 8.94 / 14.69 | 27.15 / 38.46 (256/256) | 29.94 / 36.39 (1536/1536) | 7559/8166 | 96/96 |

### Six together with host animation

| Setup | Delivery, ms | Key to image, ms | Age, ms | Updates seen | Finals seen | Host callbacks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 10.96 / 16.19 | 34.45 / 41.20 (256/256) | 29.94 / 35.83 (1536/1536) | 7350/8166 | 96/96 | 66.00 |
| VT.js OffscreenCanvas | 10.44 / 16.22 | 31.50 / 38.08 (256/256) | 30.14 / 36.56 (1536/1536) | 7273/8166 | 96/96 | 66.00 |
| xterm.js WebGL2 | 10.76 / 16.44 | 34.37 / 42.15 (256/256) | 30.54 / 36.91 (1536/1536) | 7402/8166 | 96/96 | 66.00 |
| wterm WebGL2 | 11.07 / 16.16 | 37.34 / 65.22 (256/256) | 32.73 / — (1410/1536) | 6415/8166 | 96/96 | 66.00 |
| ghostty-web Canvas | 12.58 / 16.01 | 35.53 / 42.82 (256/256) | 31.51 / 37.95 (1536/1536) | 7425/8166 | 96/96 | 66.00 |
| VT.js Canvas | 11.85 / 15.67 | 35.19 / 41.95 (256/256) | 30.42 / 36.80 (1536/1536) | 7314/8166 | 96/96 | 66.00 |
| VT.js offscreen on six neighbors | 10.55 / 16.38 | 33.97 / 40.80 (256/256) | 30.26 / 36.40 (1536/1536) | 7267/8166 | 96/96 | 66.00 |
| VT.js offscreen on active pane | 10.63 / 15.85 | 24.88 / 38.17 (256/256) | 29.97 / 36.56 (1536/1536) | 7349/8166 | 96/96 | 66.00 |

<details>
<summary>What if only the neighbors use OffscreenCanvas?</summary>

The active terminal keeps default WebGL2. The six neighbors use OffscreenCanvas. Negative differences mean this arrangement had lower times than the listed setup. Parentheses count blocks with lower times, then positions observed in both setups out of all scheduled pairs.

| Traffic | Compared with | Image, ms | Age, ms |
| --- | ---: | ---: | ---: |
| One message for all panes | VT.js default WebGL2 | -17.03 (16/16 blocks, 256/256 pairs) | — |
| One message for all panes | VT.js OffscreenCanvas | -0.01 (8/16 blocks, 256/256 pairs) | — |
| One message for all panes | xterm.js WebGL2 | -17.35 (16/16 blocks, 256/256 pairs) | — |
| One message for all panes | wterm WebGL2 | -18.61 (16/16 blocks, 256/256 pairs) | — |
| One message for all panes | ghostty-web Canvas | -18.79 (16/16 blocks, 256/256 pairs) | — |
| One message for all panes | VT.js Canvas | -17.89 (16/16 blocks, 256/256 pairs) | — |
| One message for all panes | VT.js offscreen on active pane | -11.82 (16/16 blocks, 256/256 pairs) | — |
| Six staggered messages | VT.js default WebGL2 | -17.44 (16/16 blocks, 256/256 pairs) | -0.08 (13/16 blocks, 1536/1536 pairs) |
| Six staggered messages | VT.js OffscreenCanvas | 0.21 (5/16 blocks, 256/256 pairs) | -0.01 (8/16 blocks, 1536/1536 pairs) |
| Six staggered messages | xterm.js WebGL2 | -17.19 (16/16 blocks, 256/256 pairs) | -0.08 (12/16 blocks, 1536/1536 pairs) |
| Six staggered messages | wterm WebGL2 | -19.36 (16/16 blocks, 256/256 pairs) | -0.20 (15/16 blocks, 1416/1536 pairs) |
| Six staggered messages | ghostty-web Canvas | -18.84 (16/16 blocks, 256/256 pairs) | -0.20 (15/16 blocks, 1536/1536 pairs) |
| Six staggered messages | VT.js Canvas | -17.98 (16/16 blocks, 256/256 pairs) | -0.14 (14/16 blocks, 1536/1536 pairs) |
| Six staggered messages | VT.js offscreen on active pane | -6.31 (16/16 blocks, 256/256 pairs) | -0.04 (9/16 blocks, 1536/1536 pairs) |
| Six messages together | VT.js default WebGL2 | -16.43 (16/16 blocks, 256/256 pairs) | 0.33 (5/16 blocks, 1536/1536 pairs) |
| Six messages together | VT.js OffscreenCanvas | -0.16 (9/16 blocks, 256/256 pairs) | 0.12 (6/16 blocks, 1536/1536 pairs) |
| Six messages together | xterm.js WebGL2 | -16.82 (16/16 blocks, 256/256 pairs) | -0.09 (9/16 blocks, 1536/1536 pairs) |
| Six messages together | wterm WebGL2 | -19.12 (16/16 blocks, 256/256 pairs) | 0.22 (5/16 blocks, 1404/1536 pairs) |
| Six messages together | ghostty-web Canvas | -18.69 (16/16 blocks, 256/256 pairs) | 0.11 (7/16 blocks, 1536/1536 pairs) |
| Six messages together | VT.js Canvas | -17.48 (16/16 blocks, 256/256 pairs) | 0.05 (7/16 blocks, 1536/1536 pairs) |
| Six messages together | VT.js offscreen on active pane | -12.96 (16/16 blocks, 256/256 pairs) | 0.09 (6/16 blocks, 1536/1536 pairs) |
| Six together with host animation | VT.js default WebGL2 | -0.37 (11/16 blocks, 256/256 pairs) | 0.11 (6/16 blocks, 1536/1536 pairs) |
| Six together with host animation | VT.js OffscreenCanvas | 0.33 (5/16 blocks, 256/256 pairs) | 0.16 (5/16 blocks, 1536/1536 pairs) |
| Six together with host animation | xterm.js WebGL2 | -0.74 (13/16 blocks, 256/256 pairs) | 0.18 (7/16 blocks, 1536/1536 pairs) |
| Six together with host animation | wterm WebGL2 | -2.71 (16/16 blocks, 256/256 pairs) | 0.10 (7/16 blocks, 1410/1536 pairs) |
| Six together with host animation | ghostty-web Canvas | -1.86 (16/16 blocks, 256/256 pairs) | 0.15 (5/16 blocks, 1536/1536 pairs) |
| Six together with host animation | VT.js Canvas | -1.14 (14/16 blocks, 256/256 pairs) | 0.09 (6/16 blocks, 1536/1536 pairs) |
| Six together with host animation | VT.js offscreen on active pane | 6.25 (0/16 blocks, 256/256 pairs) | 0.16 (6/16 blocks, 1536/1536 pairs) |

</details>

<details>
<summary>Did the messages arrive at the requested spacing?</summary>

These are the median / 95th percentile delays relative to the controller’s send deadlines and the gaps between adjacent messages as the browser received them. Negative delays mean the send started early. The simultaneous schedule puts six messages at one deadline. The staggered schedule sets deadlines 2.78 ms apart.

| Setup | Load | Send delay, ms | Receipt gap, ms |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | Six staggered messages | 0.98 / 1.63 | 2.49 / 3.85 |
| VT.js OffscreenCanvas | Six staggered messages | 0.99 / 1.62 | 2.49 / 3.76 |
| xterm.js WebGL2 | Six staggered messages | 0.99 / 1.64 | 2.49 / 3.81 |
| wterm WebGL2 | Six staggered messages | 0.98 / 1.62 | 2.48 / 3.88 |
| ghostty-web Canvas | Six staggered messages | 0.96 / 1.61 | 2.49 / 5.54 |
| VT.js Canvas | Six staggered messages | 0.97 / 1.64 | 2.49 / 4.36 |
| VT.js offscreen on six neighbors | Six staggered messages | 1.00 / 1.63 | 2.49 / 3.77 |
| VT.js offscreen on active pane | Six staggered messages | 0.97 / 1.63 | 2.49 / 4.01 |
| VT.js default WebGL2 | Six messages together | 2.22 / 2.97 | 0.03 / 16.99 |
| VT.js OffscreenCanvas | Six messages together | 2.36 / 2.98 | 0.03 / 16.79 |
| xterm.js WebGL2 | Six messages together | 2.20 / 2.99 | 0.03 / 16.96 |
| wterm WebGL2 | Six messages together | 2.24 / 2.98 | 0.06 / 16.82 |
| ghostty-web Canvas | Six messages together | 2.20 / 2.94 | 0.04 / 16.91 |
| VT.js Canvas | Six messages together | 2.24 / 2.97 | 0.03 / 16.96 |
| VT.js offscreen on six neighbors | Six messages together | 2.24 / 2.98 | 0.03 / 16.77 |
| VT.js offscreen on active pane | Six messages together | 2.23 / 2.98 | 0.03 / 16.97 |
| VT.js default WebGL2 | Six together with host animation | 2.21 / 2.96 | 0.03 / 16.97 |
| VT.js OffscreenCanvas | Six together with host animation | 2.26 / 2.98 | 0.03 / 16.88 |
| xterm.js WebGL2 | Six together with host animation | 2.14 / 2.96 | 0.03 / 16.99 |
| wterm WebGL2 | Six together with host animation | 2.21 / 3.00 | 0.06 / 16.87 |
| ghostty-web Canvas | Six together with host animation | 2.23 / 2.95 | 0.04 / 16.92 |
| VT.js Canvas | Six together with host animation | 2.25 / 2.99 | 0.03 / 16.97 |
| VT.js offscreen on six neighbors | Six together with host animation | 2.17 / 2.96 | 0.03 / 16.86 |
| VT.js offscreen on active pane | Six together with host animation | 2.21 / 2.97 | 0.03 / 16.96 |

</details>

We counted 0 undecodable stripes after calibration.

### How did each layout compare with the other libraries?

We looked at the first cycle to see whether the choice of panes mattered with a continuous animation loop. We then checked all four layouts against each library in both cycles. These are the same 512 visits as above.

Subtract the peer’s time from the VT.js time at matching positions. Negative values favor VT.js. The first two time columns give the paired median and the number of blocks that favored VT.js. The next column gives the median image difference in the first and second cycles of eight blocks each. There are up to 256 image pairs and 1,536 age pairs per row. Age uses matching keys and panes. A broadcast carries no age marker.

After delivery estimates the part of the image gap left after the WebSocket handler gets the bytes. We vary the unknown delay to keydown over its entire possible range and allow for clock precision. A range containing zero leaves the direction uncertain. The [timing assumptions](README.md#how-much-of-the-gap-remained-after-delivery) address alignment of the clocks. Sampling uncertainty is separate.

<details>
<summary>VT.js WebGL2 minus xterm.js WebGL2</summary>

| Traffic | Offscreen panes | Delivery, ms | Image, ms | Image by cycle, ms | Image pairs | After delivery, ms | Age, ms (pairs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| One message for all panes | None | 0.07 (7/16) | -0.30 (9/16) | -0.06 / -0.86 | 256 | -1.07 to 1.15 | — |
| One message for all panes | All seven | -7.74 (16/16) | -16.71 (16/16) | -16.41 / -17.78 | 256 | -7.89 to -5.66 | — |
| One message for all panes | Active only | 0.18 (7/16) | -1.40 (14/16) | -1.40 / -1.54 | 256 | -2.51 to -0.19 | — |
| One message for all panes | Neighbors only | -7.75 (16/16) | -17.35 (16/16) | -16.76 / -17.74 | 256 | -7.04 to -4.79 | — |
| Six staggered messages | None | -0.04 (9/16) | -0.31 (9/16) | 0.65 / -0.62 | 256 | -1.00 to 0.90 | 0.07 (1536) |
| Six staggered messages | All seven | -7.78 (16/16) | -17.79 (16/16) | -17.15 / -18.08 | 256 | -8.39 to -6.43 | 0.04 (1536) |
| Six staggered messages | Active only | -0.07 (9/16) | -2.75 (14/16) | -1.69 / -7.25 | 256 | -4.39 to -2.40 | 0.02 (1536) |
| Six staggered messages | Neighbors only | -7.75 (16/16) | -17.19 (16/16) | -16.83 / -17.83 | 256 | -8.03 to -6.00 | -0.08 (1536) |
| Six messages together | None | -0.33 (12/16) | -0.73 (15/16) | -0.94 / -0.53 | 256 | -1.58 to 0.50 | -0.20 (1536) |
| Six messages together | All seven | -8.74 (16/16) | -17.40 (16/16) | -17.40 / -17.28 | 256 | -7.90 to -5.67 | -0.01 (1536) |
| Six messages together | Active only | -0.26 (13/16) | -2.03 (16/16) | -2.03 / -1.78 | 256 | -3.02 to -0.80 | 0.02 (1536) |
| Six messages together | Neighbors only | -8.75 (16/16) | -16.82 (16/16) | -17.17 / -16.50 | 256 | -7.48 to -5.44 | -0.09 (1536) |
| Six together with host animation | None | -0.08 (10/16) | -0.30 (10/16) | -0.30 / -0.25 | 256 | -1.20 to 0.90 | 0.19 (1536) |
| Six together with host animation | All seven | -0.42 (10/16) | -1.32 (14/16) | -0.85 / -1.40 | 256 | -1.81 to 0.25 | 0.11 (1536) |
| Six together with host animation | Active only | -0.26 (10/16) | -8.58 (16/16) | -9.23 / -6.20 | 256 | -9.17 to -7.17 | 0.15 (1536) |
| Six together with host animation | Neighbors only | -0.20 (11/16) | -0.74 (13/16) | -0.57 / -0.97 | 256 | -1.30 to 0.88 | 0.18 (1536) |

</details>

<details>
<summary>VT.js WebGL2 minus wterm WebGL2</summary>

| Traffic | Offscreen panes | Delivery, ms | Image, ms | Image by cycle, ms | Image pairs | After delivery, ms | Age, ms (pairs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| One message for all panes | None | 0.07 (6/16) | -1.75 (16/16) | -1.78 / -1.75 | 256 | -2.77 to -0.72 | — |
| One message for all panes | All seven | -8.12 (16/16) | -18.60 (16/16) | -18.42 / -18.69 | 256 | -9.47 to -7.32 | — |
| One message for all panes | Active only | -0.15 (9/16) | -3.19 (16/16) | -3.03 / -3.36 | 256 | -4.08 to -1.89 | — |
| One message for all panes | Neighbors only | -8.03 (16/16) | -18.61 (16/16) | -19.05 / -18.40 | 256 | -8.77 to -6.70 | — |
| Six staggered messages | None | 0.00 (8/16) | -1.91 (16/16) | -1.60 / -2.34 | 256 | -3.02 to -0.97 | -0.10 (1416) |
| Six staggered messages | All seven | -8.27 (16/16) | -19.69 (16/16) | -19.52 / -19.92 | 256 | -11.38 to -9.32 | -0.16 (1416) |
| Six staggered messages | Active only | 0.16 (7/16) | -5.51 (16/16) | -5.51 / -10.90 | 256 | -6.90 to -4.68 | -0.19 (1416) |
| Six staggered messages | Neighbors only | -8.32 (16/16) | -19.36 (16/16) | -19.36 / -19.24 | 256 | -10.04 to -8.05 | -0.20 (1416) |
| Six messages together | None | -0.43 (11/16) | -2.63 (16/16) | -2.63 / -2.63 | 256 | -3.33 to -1.17 | 0.04 (1404) |
| Six messages together | All seven | -8.31 (16/16) | -18.99 (16/16) | -18.95 / -19.00 | 256 | -9.46 to -7.20 | 0.01 (1404) |
| Six messages together | Active only | -0.44 (13/16) | -3.85 (16/16) | -3.82 / -4.48 | 256 | -4.63 to -2.43 | 0.01 (1404) |
| Six messages together | Neighbors only | -8.31 (16/16) | -19.12 (16/16) | -19.24 / -19.10 | 256 | -9.22 to -7.10 | 0.22 (1404) |
| Six together with host animation | None | -0.59 (13/16) | -2.37 (16/16) | -2.36 / -2.51 | 256 | -3.07 to -0.86 | -0.07 (1410) |
| Six together with host animation | All seven | -0.54 (10/16) | -3.24 (16/16) | -2.81 / -3.44 | 256 | -3.56 to -1.56 | -0.20 (1410) |
| Six together with host animation | Active only | -0.27 (10/16) | -12.58 (16/16) | -12.63 / -12.58 | 256 | -14.25 to -12.01 | -0.16 (1410) |
| Six together with host animation | Neighbors only | -0.47 (11/16) | -2.71 (16/16) | -2.58 / -2.84 | 256 | -3.12 to -1.02 | 0.10 (1410) |

</details>

<details>
<summary>VT.js WebGL2 minus ghostty-web Canvas</summary>

| Traffic | Offscreen panes | Delivery, ms | Image, ms | Image by cycle, ms | Image pairs | After delivery, ms | Age, ms (pairs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| One message for all panes | None | -2.04 (16/16) | -1.56 (16/16) | -1.56 / -1.59 | 256 | -0.76 to 1.04 | — |
| One message for all panes | All seven | -11.90 (16/16) | -18.54 (16/16) | -18.43 / -18.99 | 256 | -7.36 to -5.30 | — |
| One message for all panes | Active only | -2.40 (16/16) | -4.06 (16/16) | -4.06 / -3.88 | 256 | -3.63 to -1.13 | — |
| One message for all panes | Neighbors only | -11.73 (16/16) | -18.79 (16/16) | -18.81 / -18.79 | 256 | -7.36 to -5.04 | — |
| Six staggered messages | None | -0.94 (16/16) | -1.90 (15/16) | -1.49 / -2.29 | 256 | -1.91 to -0.02 | -0.08 (1536) |
| Six staggered messages | All seven | -9.72 (16/16) | -19.23 (16/16) | -18.99 / -19.32 | 256 | -9.91 to -8.10 | -0.09 (1536) |
| Six staggered messages | Active only | -0.96 (16/16) | -3.99 (16/16) | -2.67 / -6.27 | 256 | -4.36 to -2.15 | -0.09 (1536) |
| Six staggered messages | Neighbors only | -9.76 (16/16) | -18.84 (16/16) | -18.73 / -19.17 | 256 | -9.53 to -7.63 | -0.20 (1536) |
| Six messages together | None | -2.34 (16/16) | -2.15 (16/16) | -2.62 / -1.91 | 256 | -0.99 to 0.91 | -0.22 (1536) |
| Six messages together | All seven | -11.67 (16/16) | -18.68 (16/16) | -18.68 / -18.66 | 256 | -7.61 to -4.97 | -0.09 (1536) |
| Six messages together | Active only | -2.44 (16/16) | -3.18 (16/16) | -3.18 / -3.57 | 256 | -2.64 to -0.49 | -0.01 (1536) |
| Six messages together | Neighbors only | -11.65 (16/16) | -18.69 (16/16) | -18.80 / -18.32 | 256 | -7.55 to -5.00 | 0.11 (1536) |
| Six together with host animation | None | -1.53 (16/16) | -1.38 (15/16) | -1.56 / -1.23 | 256 | -0.94 to 0.81 | -0.04 (1536) |
| Six together with host animation | All seven | -2.03 (15/16) | -2.28 (15/16) | -2.37 / -2.26 | 256 | -1.27 to 0.60 | -0.14 (1536) |
| Six together with host animation | Active only | -1.78 (14/16) | -7.97 (16/16) | -5.63 / -9.32 | 256 | -9.19 to -7.39 | -0.09 (1536) |
| Six together with host animation | Neighbors only | -2.09 (16/16) | -1.86 (16/16) | -2.02 / -1.80 | 256 | -0.80 to 1.00 | 0.15 (1536) |

</details>

### Effect of the extra host callback

The two tests with six simultaneous messages use the same schedule. Only the last adds a continuous animation loop to the host. It records its time and requests another callback without drawing. We verified that its callbacks spanned the key sequence.

Each cell below gives the median paired change when the host adds the animation loop. Positive differences mean added delay. Parentheses show blocks with lower times under animation, then positions with data on both pages out of all scheduled pairs. Missing images or ages cannot enter a difference.

| Loop minus on demand | Delivery, ms | Image, ms | Age, ms |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | -0.03 (8/16 blocks, 256/256 pairs) | 0.33 (4/16 blocks, 256/256 pairs) | 0.06 (7/16 blocks, 1536/1536 pairs) |
| VT.js OffscreenCanvas | 10.10 (0/16 blocks, 256/256 pairs) | 16.49 (0/16 blocks, 256/256 pairs) | -0.14 (9/16 blocks, 1536/1536 pairs) |
| xterm.js WebGL2 | 0.15 (7/16 blocks, 256/256 pairs) | 0.52 (6/16 blocks, 256/256 pairs) | -0.01 (8/16 blocks, 1536/1536 pairs) |
| wterm WebGL2 | 0.24 (4/16 blocks, 256/256 pairs) | 0.42 (3/16 blocks, 256/256 pairs) | 0.06 (6/16 blocks, 1398/1536 pairs) |
| ghostty-web Canvas | -0.15 (11/16 blocks, 256/256 pairs) | -0.19 (9/16 blocks, 256/256 pairs) | -0.01 (8/16 blocks, 1536/1536 pairs) |
| VT.js Canvas | -0.05 (8/16 blocks, 256/256 pairs) | 0.19 (5/16 blocks, 256/256 pairs) | 0.00 (8/16 blocks, 1536/1536 pairs) |
| VT.js offscreen on six neighbors | 9.77 (0/16 blocks, 256/256 pairs) | 16.69 (0/16 blocks, 256/256 pairs) | 0.03 (6/16 blocks, 1536/1536 pairs) |
| VT.js offscreen on active pane | 0.16 (5/16 blocks, 256/256 pairs) | -0.93 (10/16 blocks, 256/256 pairs) | -0.08 (10/16 blocks, 1536/1536 pairs) |

These runs test a page that keeps a callback pending. Additional animation work in an application can have its own cost.

## How does the update rate affect the result?

Each Chrome page received six distinct messages together every tick. We varied how often the terminal applications sent output. The display settings stayed the same. The active terminal used the same 16 commands in each run. The host requested no extra frames. All six assignments ran at all three rates in each of twelve blocks, with the order of rates and setups balanced.

The last two columns compare the scheduled period with the median / 95th percentile gap between the first messages of consecutive ticks at the browser, in milliseconds. One tick gives each pane one update. We verified all scheduled messages and the final text in each pane.

| Updates/s per pane | Pages | Load messages | Period, ms | Receipt gap, ms |
| --- | ---: | ---: | ---: | ---: |
| 30 | 72 | 18144 | 33.33 | 33.19 / 35.16 |
| 60 | 72 | 36288 | 16.67 | 16.80 / 18.72 |
| 120 | 72 | 72576 | 8.33 | 8.46 / 10.22 |

Delivery measures keydown to receipt of the program’s output. Image and age use the 50% and 95% ranks across all scheduled keys and panes, including missed captures. A capture can contain only one update per pane. At high rates, compare the age of its last update as well as how many distinct updates we saw.

### 30 updates per second per pane

| Setup | Delivery, ms | Key to image, ms | Age, ms | Updates seen | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 0.70 / 11.88 | 22.75 / 36.52 (192/192) | 35.18 / 53.37 (1152/1152) | 2868/3024 | 72/72 |
| VT.js OffscreenCanvas | 0.66 / 1.90 | 11.74 / 24.24 (192/192) | 38.33 / 53.98 (1152/1152) | 2808/3024 | 72/72 |
| xterm.js WebGL2 | 0.69 / 10.69 | 19.56 / 33.80 (192/192) | 35.72 / 53.81 (1152/1152) | 2880/3024 | 72/72 |
| wterm WebGL2 | 0.94 / 10.58 | 22.90 / 79.73 (184/192) | 46.26 / — (1080/1152) | 2108/3024 | 72/72 |
| ghostty-web Canvas | 10.27 / 15.70 | 34.43 / 44.86 (192/192) | 39.68 / 56.00 (1152/1152) | 2880/3024 | 72/72 |
| VT.js offscreen on six neighbors | 0.64 / 1.83 | 14.41 / 26.47 (192/192) | 37.09 / 53.37 (1152/1152) | 2808/3024 | 72/72 |

### 60 updates per second per pane

| Setup | Delivery, ms | Key to image, ms | Age, ms | Updates seen | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 8.35 / 13.89 | 32.01 / 38.32 (192/192) | 29.06 / 35.11 (1152/1152) | 5558/6048 | 72/72 |
| VT.js OffscreenCanvas | 0.56 / 1.09 | 18.15 / 25.08 (192/192) | 28.96 / 35.62 (1152/1152) | 5640/6048 | 72/72 |
| xterm.js WebGL2 | 7.51 / 14.56 | 31.38 / 39.85 (192/192) | 29.34 / 35.16 (1152/1152) | 5642/6048 | 72/72 |
| wterm WebGL2 | 6.05 / 12.31 | 32.71 / 62.16 (192/192) | 30.30 / — (1074/1152) | 4885/6048 | 72/72 |
| ghostty-web Canvas | 12.45 / 15.08 | 35.52 / 43.10 (192/192) | 29.63 / 35.74 (1152/1152) | 5430/6048 | 72/72 |
| VT.js offscreen on six neighbors | 0.55 / 1.23 | 18.25 / 26.24 (192/192) | 29.07 / 35.37 (1152/1152) | 5628/6048 | 72/72 |

### 120 updates per second per pane

| Setup | Delivery, ms | Key to image, ms | Age, ms | Updates seen | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 7.14 / 13.64 | 30.88 / 38.04 (192/192) | 20.48 / 27.75 (1152/1152) | 5639/12096 | 72/72 |
| VT.js OffscreenCanvas | 0.53 / 1.00 | 17.12 / 23.73 (192/192) | 20.13 / 27.25 (1152/1152) | 5640/12096 | 72/72 |
| xterm.js WebGL2 | 6.47 / 13.35 | 29.91 / 37.78 (192/192) | 19.67 / 27.67 (1152/1152) | 5685/12096 | 72/72 |
| wterm WebGL2 | 6.74 / 13.71 | 33.51 / 62.41 (192/192) | 23.61 / — (1074/1152) | 4915/12096 | 72/72 |
| ghostty-web Canvas | 11.36 / 15.05 | 34.37 / 42.40 (192/192) | 21.67 / 28.58 (1152/1152) | 5490/12096 | 72/72 |
| VT.js offscreen on six neighbors | 0.53 / 0.85 | 17.09 / 25.81 (192/192) | 19.95 / 27.94 (1152/1152) | 5622/12096 | 72/72 |

<details>
<summary>What if only the neighbors use OffscreenCanvas?</summary>

The active terminal keeps default WebGL2. The six neighbors use OffscreenCanvas. Negative differences mean this arrangement had lower times than the listed setup. Parentheses count blocks with lower times, then positions observed in both setups out of all scheduled pairs.

| Traffic | Compared with | Image, ms | Age, ms |
| --- | ---: | ---: | ---: |
| 30 updates per second per pane | VT.js default WebGL2 | -2.77 (11/12 blocks, 192/192 pairs) | 0.28 (4/12 blocks, 1152/1152 pairs) |
| 30 updates per second per pane | VT.js OffscreenCanvas | 0.27 (3/12 blocks, 192/192 pairs) | -0.19 (7/12 blocks, 1152/1152 pairs) |
| 30 updates per second per pane | xterm.js WebGL2 | -0.65 (11/12 blocks, 192/192 pairs) | -0.02 (7/12 blocks, 1152/1152 pairs) |
| 30 updates per second per pane | wterm WebGL2 | -3.64 (12/12 blocks, 184/192 pairs) | -0.76 (11/12 blocks, 1080/1152 pairs) |
| 30 updates per second per pane | ghostty-web Canvas | -19.66 (12/12 blocks, 192/192 pairs) | -0.23 (8/12 blocks, 1152/1152 pairs) |
| 60 updates per second per pane | VT.js default WebGL2 | -16.71 (12/12 blocks, 192/192 pairs) | 0.16 (3/12 blocks, 1152/1152 pairs) |
| 60 updates per second per pane | VT.js OffscreenCanvas | 0.34 (5/12 blocks, 192/192 pairs) | -0.11 (9/12 blocks, 1152/1152 pairs) |
| 60 updates per second per pane | xterm.js WebGL2 | -16.21 (12/12 blocks, 192/192 pairs) | -0.13 (7/12 blocks, 1152/1152 pairs) |
| 60 updates per second per pane | wterm WebGL2 | -17.31 (12/12 blocks, 192/192 pairs) | -0.02 (6/12 blocks, 1074/1152 pairs) |
| 60 updates per second per pane | ghostty-web Canvas | -18.25 (12/12 blocks, 192/192 pairs) | 0.14 (5/12 blocks, 1152/1152 pairs) |
| 120 updates per second per pane | VT.js default WebGL2 | -16.85 (12/12 blocks, 192/192 pairs) | -0.35 (9/12 blocks, 1152/1152 pairs) |
| 120 updates per second per pane | VT.js OffscreenCanvas | -0.11 (7/12 blocks, 192/192 pairs) | -0.13 (10/12 blocks, 1152/1152 pairs) |
| 120 updates per second per pane | xterm.js WebGL2 | -16.25 (12/12 blocks, 192/192 pairs) | -0.14 (8/12 blocks, 1152/1152 pairs) |
| 120 updates per second per pane | wterm WebGL2 | -17.65 (12/12 blocks, 192/192 pairs) | -0.58 (12/12 blocks, 1074/1152 pairs) |
| 120 updates per second per pane | ghostty-web Canvas | -18.10 (12/12 blocks, 192/192 pairs) | -0.28 (9/12 blocks, 1152/1152 pairs) |

</details>

<details>
<summary>Did the messages arrive at the requested spacing?</summary>

These are the median / 95th percentile delays relative to the controller’s send deadlines and the gaps between adjacent messages as the browser received them. Negative delays mean the send started early. The simultaneous schedule puts six messages at one deadline. The staggered schedule sets deadlines 2.78 ms apart.

| Setup | Load | Send delay, ms | Receipt gap, ms |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | 30 updates per second per pane | 2.29 / 3.03 | 0.05 / 33.34 |
| VT.js OffscreenCanvas | 30 updates per second per pane | 2.20 / 3.03 | 0.06 / 33.24 |
| xterm.js WebGL2 | 30 updates per second per pane | 2.19 / 3.01 | 0.05 / 33.63 |
| wterm WebGL2 | 30 updates per second per pane | 2.33 / 3.02 | 0.10 / 32.85 |
| ghostty-web Canvas | 30 updates per second per pane | 2.05 / 2.92 | 0.05 / 33.81 |
| VT.js offscreen on six neighbors | 30 updates per second per pane | 2.29 / 3.03 | 0.06 / 33.22 |
| VT.js default WebGL2 | 60 updates per second per pane | 2.24 / 2.96 | 0.03 / 16.94 |
| VT.js OffscreenCanvas | 60 updates per second per pane | 2.27 / 2.99 | 0.03 / 16.77 |
| xterm.js WebGL2 | 60 updates per second per pane | 2.15 / 2.97 | 0.03 / 16.93 |
| wterm WebGL2 | 60 updates per second per pane | 2.05 / 2.96 | 0.06 / 16.82 |
| ghostty-web Canvas | 60 updates per second per pane | 2.09 / 2.96 | 0.04 / 16.95 |
| VT.js offscreen on six neighbors | 60 updates per second per pane | 2.25 / 2.98 | 0.03 / 16.76 |
| VT.js default WebGL2 | 120 updates per second per pane | 1.58 / 2.72 | 0.03 / 8.69 |
| VT.js OffscreenCanvas | 120 updates per second per pane | 1.72 / 2.72 | 0.03 / 8.51 |
| xterm.js WebGL2 | 120 updates per second per pane | 1.72 / 2.68 | 0.03 / 8.63 |
| wterm WebGL2 | 120 updates per second per pane | 1.46 / 2.76 | 0.05 / 8.63 |
| ghostty-web Canvas | 120 updates per second per pane | 1.50 / 2.75 | 0.03 / 8.75 |
| VT.js offscreen on six neighbors | 120 updates per second per pane | 1.77 / 2.69 | 0.03 / 8.50 |

</details>

We counted 0 undecodable stripes after calibration.

### How much main-thread time did each rate use?

Each pair is the median / 95th percentile over 12 pages, in milliseconds. Chrome counted renderer main-thread CPU from just before starting the streams until the page settled. The last columns give the elapsed time for those samples. All 127,008 load messages reached their write calls within the measured windows.

| Setup | CPU at 30/s | CPU at 60/s | CPU at 120/s | Elapsed at 30/s | Elapsed at 60/s | Elapsed at 120/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 101.64 / 112.56 | 105.99 / 114.43 | 119.49 / 135.81 | 1502.07 / 1503.97 | 1518.61 / 1523.19 | 1534.62 / 1536.20 |
| VT.js OffscreenCanvas | 123.29 / 131.17 | 125.24 / 138.86 | 158.89 / 172.59 | 1502.11 / 1503.14 | 1518.97 / 1521.86 | 1528.09 / 1537.72 |
| xterm.js WebGL2 | 91.35 / 96.58 | 101.33 / 108.94 | 114.59 / 126.69 | 1501.47 / 1502.44 | 1518.41 / 1521.28 | 1534.55 / 1536.02 |
| wterm WebGL2 | 139.63 / 158.21 | 136.06 / 144.75 | 156.80 / 162.62 | 1509.07 / 1518.41 | 1532.81 / 1534.85 | 1533.24 / 1535.65 |
| ghostty-web Canvas | 206.90 / 221.30 | 277.98 / 286.13 | 291.47 / 295.43 | 1517.45 / 1519.37 | 1533.69 / 1535.14 | 1533.64 / 1543.86 |
| VT.js offscreen on six neighbors | 121.66 / 134.62 | 129.22 / 157.13 | 164.91 / 171.63 | 1502.39 / 1504.35 | 1518.35 / 1520.10 | 1535.42 / 1536.91 |

These samples include key processing, the screencast and settling. They exclude opening the panes and decoding the recorded images. The separate two-second CPU test has no screencast and no keyboard input.

## What did the second submission cost?

The active pane uses direct WebGL2 and the six neighbors use OffscreenCanvas. A second batch of output can arrive before the document clock advances. The normal policy lets that batch revise the image once. In a separate control we suppressed that opportunity. Both conditions use the same JavaScript and WebAssembly and record identical kinds of events.

These are Chrome captures from 16 blocks. The columns show time to reach 50% / 95% of all keys or pane observations, including misses. Counts in parentheses give coverage. We check all six panes and each matching answer independently of the draw log.

| Updates/s per pane | Policy | Key to image, ms | Age, ms | Updates seen | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: |
| 60 | Normal | 17.64 / 25.55 (256/256) | 28.89 / 35.30 (1536/1536) | 7482/8064 | 96/96 |
| 60 | Suppress revision | 17.55 / 25.02 (256/256) | 28.36 / 34.91 (1536/1536) | 7542/8064 | 96/96 |
| 120 | Normal | 16.46 / 23.68 (256/256) | 19.35 / 26.78 (1536/1536) | 7536/16128 | 96/96 |
| 120 | Suppress revision | 29.17 / 36.51 (256/256) | 23.29 / 42.82 (1536/1536) | 6347/16128 | 96/96 |

At 60 updates per second, 0 of 32 pages reached a decision where the extra submission was possible. At 120 updates per second, 32 of 32 pages reached a decision where the extra submission was possible.

The next table gives page medians across the six log terminals together. For each repeat at the same document time we recorded whether the clock allowed a revision and whether the test suppressed it. We counted actual WebGL submissions, the subset made in window callbacks, and the vertex-buffer bytes passed to WebGL. One submission can have multiple draws. Several submissions can precede a single capture.

| Updates/s | Policy | Allowed | Suppressed | In window callbacks | Submissions | Vertex MiB | CPU, ms | Elapsed, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 60 | Normal | 0.00 | 0.00 | 0.00 | 504.00 | 2.15 | 126.58 | 1518.91 |
| 60 | Suppress revision | 0.00 | 0.00 | 0.00 | 504.00 | 2.15 | 132.99 | 1518.68 |
| 120 | Normal | 498.00 | 0.00 | 0.00 | 1008.00 | 4.28 | 161.38 | 1518.82 |
| 120 | Suppress revision | 0.00 | 499.50 | 504.00 | 510.00 | 2.16 | 140.36 | 1518.36 |

The CPU sample includes the observation code and the same settling period as the rate test. This control measures the cost of the two policies in the instrumented application. It contributes no samples to the main comparison.

Paired differences subtract the suppressed condition from the normal policy. Negative times favor the normal policy. Parentheses give blocks with lower times, followed by observations paired on both pages.

| Updates/s per pane | Image, ms | Age, ms | CPU, ms |
| --- | ---: | ---: | ---: |
| 60 | 0.09 (7/16 blocks, 256/256 pairs) | 0.10 (7/16 blocks, 1536/1536 pairs) | -5.88 (11/16 blocks, 16/16 pairs) |
| 120 | -16.60 (16/16 blocks, 256/256 pairs) | -0.40 (15/16 blocks, 1536/1536 pairs) | 21.10 (0/16 blocks, 16/16 pairs) |

The recorder found 0 undecodable stripes after calibration.

## How much data reached the WebGL2 API?

We wrote the same ten-row update to all six neighbors and waited for each update to settle. The foreground stayed idle. Each pass covered 24 updates, one for each bar length. The second pass reversed both the setup order and the device pixel ratios. We checked every row after every update.

Dividing the actual VT.js glyph uploads by the instance counts gives **24 bytes per glyph** on every draw in this test.

| Setup | Pixel ratio | Pass 1, bytes | Pass 2, bytes | Bytes/update | Instances/update | Active / empty draws | Tile copies | Textures, MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 1 | 558720 | 558720 | 23280.00 | 970.00 | 6.00 / 0.00 | 0.00 | 7.00 |
| VT.js OffscreenCanvas | 1 | 558720 | 558720 | 23280.00 | 970.00 | 6.00 / 0.00 | 0.00 | 7.00 |
| xterm.js WebGL2 | 1 | 1863360 | 1863360 | 77640.00 | 1596.00 | 12.00 / 6.00 | 0.00 | 7.00 |
| wterm WebGL2 | 1 | 3456000 | 3456000 | 144000.00 | 6000.00 | 12.00 / 0.00 | 12.00 | 32.00 |
| VT.js default WebGL2 | 1.5 | 558720 | 558720 | 23280.00 | 970.00 | 6.00 / 0.00 | 0.00 | 7.00 |
| VT.js OffscreenCanvas | 1.5 | 558720 | 558720 | 23280.00 | 970.00 | 6.00 / 0.00 | 0.00 | 7.00 |
| xterm.js WebGL2 | 1.5 | 1863360 | 1863360 | 77640.00 | 1596.00 | 12.00 / 6.00 | 0.00 | 7.00 |
| wterm WebGL2 | 1.5 | 3456000 | 3456000 | 144000.00 | 6000.00 | 12.00 / 0.00 | 12.00 | 32.00 |
| VT.js default WebGL2 | 2 | 558720 | 558720 | 23280.00 | 970.00 | 6.00 / 0.00 | 0.00 | 7.00 |
| VT.js OffscreenCanvas | 2 | 558720 | 558720 | 23280.00 | 970.00 | 6.00 / 0.00 | 0.00 | 7.00 |
| xterm.js WebGL2 | 2 | 1863360 | 1863360 | 77640.00 | 1596.00 | 12.00 / 6.00 | 0.00 | 7.00 |
| wterm WebGL2 | 2 | 3456000 | 3456000 | 144000.00 | 6000.00 | 12.00 / 0.00 | 12.00 | 32.00 |

Bytes are the typed data passed to WebGL2 array buffers across all six panes. The per-update columns are arithmetic means over both passes. Cell grouping and the work per instance differ. The texture column gives the median level-zero RGBA8 capacity requested by the entire page, including the idle foreground. It excludes mipmaps, CPU canvases, drawing buffers, driver overhead and graphics memory outside these textures.

A draw requesting zero instances counts as empty. The preceding buffer upload still counts as data. The recorder also counts copies from a shared WebGL surface to each visible canvas. The byte totals exclude texture transfers and copying tiles. They cannot measure GPU execution time. Only WebGL2 configurations participate in this test.

## Does placing the neighbors in another renderer process help?

Each page has a foreground document and an iframe for the six neighbors. Each document has its own WebSocket. Chrome trace marks verify whether both documents ran on the same thread or in separate renderer processes. We change the site serving the neighbor document and keep the same six messages per tick. These results describe the host layout. The main comparison uses one document and one socket.

Delivery starts at browser keydown and ends when the foreground WebSocket handler starts. The image and age columns use the controller clock and the same all-request ranks as the two stream tests.

| Setup | Process | Delivery, ms | Key to image, ms | Updates seen | Age, ms | Finals seen |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | Shared | 4.65 / 11.66 | 28.60 / 36.48 (192/192) | 5993/6126 | 27.63 / 34.11 (1152/1152) | 72/72 |
| VT.js default WebGL2 | Separate | 0.56 / 0.80 | 16.75 / 25.32 (192/192) | 6012/6126 | 27.75 / 41.65 (1152/1152) | 72/72 |
| VT.js OffscreenCanvas | Shared | 0.56 / 0.96 | 16.67 / 23.51 (192/192) | 6066/6126 | 26.51 / 33.69 (1152/1152) | 72/72 |
| VT.js OffscreenCanvas | Separate | 0.58 / 0.91 | 16.94 / 25.34 (192/192) | 6000/6126 | 27.64 / 33.88 (1152/1152) | 72/72 |
| xterm.js WebGL2 | Shared | 4.76 / 11.72 | 28.78 / 35.77 (192/192) | 5994/6126 | 27.21 / 33.66 (1152/1152) | 72/72 |
| xterm.js WebGL2 | Separate | 0.55 / 0.85 | 17.25 / 25.09 (192/192) | 6060/6126 | 28.07 / 34.00 (1152/1152) | 72/72 |
| wterm WebGL2 | Shared | 4.30 / 12.11 | 30.65 / 40.40 (192/192) | 5978/6126 | 28.74 / 35.70 (1152/1152) | 72/72 |
| wterm WebGL2 | Separate | 0.55 / 0.90 | 19.56 / 27.57 (192/192) | 5832/6126 | 29.36 / 36.08 (1146/1152) | 72/72 |
| ghostty-web Canvas | Shared | 10.87 / 14.05 | 34.82 / 43.10 (192/192) | 5588/6126 | 26.15 / 34.43 (1152/1152) | 72/72 |
| ghostty-web Canvas | Separate | 8.64 / 16.23 | 33.86 / 41.65 (192/192) | 6126/6126 | 26.85 / 33.81 (1152/1152) | 72/72 |
| VT.js Canvas | Shared | 3.61 / 11.02 | 27.45 / 35.43 (192/192) | 6048/6126 | 25.88 / 33.59 (1152/1152) | 72/72 |
| VT.js Canvas | Separate | 0.47 / 0.66 | 16.70 / 26.82 (192/192) | 6042/6126 | 27.28 / 44.46 (1152/1152) | 72/72 |

<details>
<summary>Did the messages arrive at the requested spacing?</summary>

These are the median / 95th percentile delays relative to the controller’s send deadlines and the gaps between adjacent messages as the browser received them. Negative delays mean the send started early. The simultaneous schedule puts six messages at one deadline. The staggered schedule sets deadlines 2.78 ms apart.

| Setup | Load | Send delay, ms | Receipt gap, ms |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | same-site | 1.68 / 2.80 | 0.03 / 16.88 |
| VT.js OffscreenCanvas | same-site | 1.20 / 2.60 | 0.03 / 16.75 |
| xterm.js WebGL2 | same-site | 1.42 / 2.69 | 0.03 / 16.88 |
| wterm WebGL2 | same-site | 1.82 / 2.97 | 0.06 / 16.81 |
| ghostty-web Canvas | same-site | 1.92 / 2.88 | 0.04 / 16.94 |
| VT.js Canvas | same-site | 1.73 / 2.74 | 0.03 / 16.93 |
| VT.js default WebGL2 | cross-site | 1.60 / 2.74 | 0.03 / 16.87 |
| VT.js OffscreenCanvas | cross-site | 1.14 / 2.74 | 0.03 / 16.88 |
| xterm.js WebGL2 | cross-site | 1.69 / 2.80 | 0.03 / 16.88 |
| wterm WebGL2 | cross-site | 2.17 / 2.99 | 0.06 / 16.84 |
| ghostty-web Canvas | cross-site | 1.69 / 2.80 | 0.03 / 16.90 |
| VT.js Canvas | cross-site | 1.42 / 2.64 | 0.03 / 16.89 |

</details>

Each value below subtracts the shared-process time from the separate-process time for matched positions. Parentheses count blocks in which a separate process took less time, then positions with data in both conditions out of all scheduled pairs.

| Setup | Delivery, ms | Image, ms | Age, ms |
| --- | ---: | ---: | ---: |
| VT.js default WebGL2 | -4.79 (12/12 blocks, 192/192 pairs) | -15.32 (12/12 blocks, 192/192 pairs) | 0.10 (3/12 blocks, 1152/1152 pairs) |
| VT.js OffscreenCanvas | 0.01 (5/12 blocks, 192/192 pairs) | 1.27 (2/12 blocks, 192/192 pairs) | 0.29 (4/12 blocks, 1152/1152 pairs) |
| xterm.js WebGL2 | -4.65 (12/12 blocks, 192/192 pairs) | -14.67 (11/12 blocks, 192/192 pairs) | -0.07 (7/12 blocks, 1152/1152 pairs) |
| wterm WebGL2 | -4.85 (12/12 blocks, 192/192 pairs) | -15.93 (12/12 blocks, 192/192 pairs) | -0.15 (8/12 blocks, 1146/1152 pairs) |
| ghostty-web Canvas | -1.51 (9/12 blocks, 192/192 pairs) | -0.16 (6/12 blocks, 192/192 pairs) | -0.38 (7/12 blocks, 1152/1152 pairs) |
| VT.js Canvas | -4.56 (12/12 blocks, 192/192 pairs) | -15.25 (12/12 blocks, 192/192 pairs) | 0.13 (3/12 blocks, 1152/1152 pairs) |

## Separate Chrome traces

Each key went through the same PTY. The first count records a discrete input response policy snapshot between keydown and receipt. The second counts answers received within 300 microseconds of a main frame finishing after keydown. Receive measures keydown to completion of the WebSocket message in Chrome’s renderer. It includes the local trip through the PTY.

Draw wait runs from compositor tree activation to the next compositor draw. We show the median and maximum of the page medians, using only activations between the first and last measured keys. These are scheduling observations across the page. They do not identify the pixels in a draw.

**Normal browser settings**

| Trace | Policy observed | After main frame | Receive, ms | Draw wait, ms | Worst page, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 175/192 | 173/192 | 9.44 / 14.82 | 0.09 | 0.11 |
| VT.js OffscreenCanvas | 0/192 | 0/192 | 0.57 / 1.05 | 0.09 | 0.11 |
| xterm.js WebGL2 | 171/192 | 176/192 | 8.94 / 15.25 | 0.09 | 15.78 |
| wterm WebGL2 | 174/192 | 174/192 | 8.85 / 15.66 | 0.10 | 0.11 |
| ghostty-web Canvas | 192/192 | 192/192 | 12.26 / 16.07 | 0.11 | 0.12 |
| VT.js Canvas | 181/192 | 180/192 | 10.59 / 16.59 | 0.07 | 0.08 |

**Diagnostic run with Chrome’s input deferral disabled for every library**

| Trace | Policy observed | After main frame | Receive, ms | Draw wait, ms | Worst page, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 0/192 | 7/192 | 0.51 / 0.81 | 0.09 | 0.10 |
| VT.js OffscreenCanvas | 0/192 | 0/192 | 0.57 / 1.22 | 0.08 | 0.12 |
| xterm.js WebGL2 | 0/192 | 16/192 | 0.51 / 1.12 | 0.10 | 15.28 |
| wterm WebGL2 | 0/192 | 5/192 | 0.51 / 1.10 | 0.09 | 0.10 |
| ghostty-web Canvas | 0/192 | 2/192 | 0.32 / 0.46 | 0.10 | 0.12 |
| VT.js Canvas | 0/192 | 3/192 | 0.37 / 0.76 | 0.07 | 0.07 |

Both runs record traces. Only the diagnostic changes the input deferral policy. Negative differences below favor the diagnostic. Parentheses count blocks with lower times, then matched positions out of all scheduled pairs. The session tables above use Chrome’s normal settings throughout.

| Disabled minus normal | Receive, ms | Key to matching PNG, ms |
| --- | ---: | ---: |
| VT.js default WebGL2 | -8.87 (12/12 blocks, 192/192 pairs) | -16.33 (12/12 blocks, 192/192 pairs) |
| VT.js OffscreenCanvas | 0.02 (5/12 blocks, 192/192 pairs) | -0.09 (7/12 blocks, 192/192 pairs) |
| xterm.js WebGL2 | -8.20 (12/12 blocks, 192/192 pairs) | -16.39 (12/12 blocks, 192/192 pairs) |
| wterm WebGL2 | -8.58 (12/12 blocks, 192/192 pairs) | -16.13 (12/12 blocks, 192/192 pairs) |
| ghostty-web Canvas | -11.78 (12/12 blocks, 192/192 pairs) | -16.79 (12/12 blocks, 192/192 pairs) |
| VT.js Canvas | -10.68 (12/12 blocks, 192/192 pairs) | -17.23 (12/12 blocks, 192/192 pairs) |

We aligned page times and trace times using the same named key marks. The difference between trace receipt and entry to the WebSocket handler was 0.03 / 0.08 ms across all 14556 messages. Page clocks can be rounded.

### Which image matched the key?

Chrome attaches a monotonic reference time to a captured frame before encoding the PNG. The first two time columns end at this reference, starting at keydown and at WebSocket receipt respectively. A reference earlier than receipt is counted as stale and excluded. The estimate cannot tell us when a physical display showed the image.

| Traced page | Usable times | Stale | Key to reference, ms | Receive to reference, ms | Command to PNG, ms | Median PNG, KiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | 192/192 | 0 | 40.53 / 46.33 | 31.00 / 32.29 | 32.78 / 39.74 (192/192) | 24.38 |
| VT.js OffscreenCanvas | 192/192 | 0 | 26.62 / 33.09 | 26.00 / 32.51 | 17.91 / 25.80 (192/192) | 24.42 |
| xterm.js WebGL2 | 192/192 | 0 | 40.89 / 53.60 | 31.01 / 47.32 | 33.50 / 43.30 (192/192) | 19.29 |
| wterm WebGL2 | 192/192 | 0 | 39.75 / 53.91 | 30.56 / 46.33 | 35.10 / 47.20 (192/192) | 28.03 |
| ghostty-web Canvas | 192/192 | 0 | 41.53 / 46.61 | 28.98 / 32.53 | 35.22 / 42.63 (192/192) | 23.84 |
| VT.js Canvas | 192/192 | 0 | 40.86 / 46.62 | 30.05 / 31.71 | 33.63 / 41.06 (192/192) | 26.72 |
| VT.js default WebGL2 (diagnostic) | 192/192 | 0 | 25.41 / 31.49 | 24.96 / 30.57 | 18.10 / 24.10 (192/192) | 24.42 |
| VT.js OffscreenCanvas (diagnostic) | 192/192 | 0 | 26.78 / 32.87 | 26.20 / 32.36 | 17.76 / 25.15 (192/192) | 24.42 |
| xterm.js WebGL2 (diagnostic) | 192/192 | 0 | 26.23 / 37.75 | 25.69 / 37.25 | 18.70 / 30.95 (192/192) | 19.30 |
| wterm WebGL2 (diagnostic) | 192/192 | 0 | 25.51 / 58.53 | 25.03 / 57.97 | 20.43 / 55.41 (192/192) | 28.20 |
| ghostty-web Canvas (diagnostic) | 192/192 | 0 | 25.35 / 29.76 | 25.07 / 29.31 | 18.99 / 25.90 (192/192) | 23.87 |
| VT.js Canvas (diagnostic) | 192/192 | 0 | 25.44 / 30.88 | 25.10 / 30.22 | 18.06 / 24.87 (192/192) | 26.77 |

Command to PNG uses the controller clock from the key command to receiving the image. The clocks start at different events, so subtracting the columns would not give an encoding time. Only the diagnostic rows disable input deferral.

### When did VT.js issue a WebGL draw?

The page records a foreground draw call whenever the document timeline changes. We use intervals with exactly one such observation between successive foreground responses. Arrival starts at the WebSocket message handler. Both intervals end at a draw call, before composition or capture.

| Setup | Chrome setting | Matched keys | Keydown to draw, ms | Arrival to draw, ms |
| --- | ---: | ---: | ---: | ---: |
| VT.js default WebGL2 | Normal | 192/192 | 25.31 / 31.32 | 16.02 / 17.06 |
| VT.js default WebGL2 | Deferral disabled | 192/192 | 11.21 / 16.26 | 10.71 / 15.67 |
| VT.js OffscreenCanvas | Normal | 192/192 | 0.73 / 1.23 | 0.12 / 0.25 |
| VT.js OffscreenCanvas | Deferral disabled | 192/192 | 0.74 / 1.40 | 0.12 / 0.27 |

Across 12 normal **VT.js default WebGL2** trace pages the seven glyph texture arrays together requested a median of **7.00 MiB** at the end of the run. The six neighbors each issued WebGL draws at 81–84 distinct document times between the first and last load messages.

Across 12 normal **VT.js OffscreenCanvas** trace pages the seven glyph texture arrays together requested a median of **7.00 MiB** at the end of the run. The six neighbors each issued WebGL draws at 84–85 distinct document times between the first and last load messages.

Texture counts include RGBA8 texels in live allocations. They exclude drawing buffers, other resources and driver overhead. Document time can advance between animation callbacks. Draws can share a frame or miss a capture.

## Does submitting a draw earlier bring the image forward?

This scheduling experiment uses the same VT.js file on both pages. Both add a completion callback. One page keeps the normal animation callback. The other drives the foreground renderer in a microtask just after parsing. The recorder requires a real WebGL draw inside every early call. These results stay separate from the library comparison. Key to image uses the time to reach 50% / 95% of all requests.

| Test page | Arrival to draw, ms | Matched draws | Key to reference, ms | Key to image, ms | Images seen | Neighbor ticks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Animation frame | 16.02 / 17.20 | 256/256 | 40.30 / 46.83 (256/256) | 32.51 / 39.17 | 256/256 | 80–85 |
| Draw after parsing | 0.18 / 0.35 | 256/256 | 40.34 / 45.97 (256/256) | 33.15 / 39.48 | 256/256 | 80–85 |

Neighbor ticks give the range of distinct animation ticks with a draw per neighbor, from the first load message until the last one. The separate stream tests above verify captured progress.

The paired differences for the early draw were **-15.83 ms (16/16)** from message arrival to submission and **0.53 ms (6/16)** from key command to matching capture. Parentheses count blocks with lower times for the early draw.
