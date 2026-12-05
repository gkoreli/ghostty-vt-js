# ADR-034: Touch by the platforms' gestures, on the terminal's rules

**Status:** Accepted, 2026-12-04

## Intent

A terminal on a phone or a tablet should scroll under a finger, take a tap as a click, select with a long press and
zoom with a pinch, as native terminal apps do. Today ours does none of it: a pan does nothing, a long press selects
nothing, a pinch does nothing, and a program that tracks the mouse never hears a tap. Touch is the most-reacted gap
in xterm.js that we could close entirely (ADR-032 research; xterm.js#5377, #3600, #3727).

Five tenets hold for every decision below. They extend ADR-032's.

1. **A gesture means what the terminal's rules say.** A pan is a precise wheel, routed as ADR-032 decision 2 routes
   one: the viewport, mouse reports or cursor keys. A tap is a click. A long press is the platform's text-selection
   affordance, as Ghostty treats a deep press (`src/Surface.zig` 4637-4641). We add no meaning of our own.
2. **Recognition is a value machine.** `src/domain/touch.ts` turns touch samples and clock ticks into intents. It
   has no DOM, no timers and no engine; time is an input. A test states each rule with exact numbers, and the module
   tree-shakes away from anything headless (ADR-033 decisions 1 and 9).
3. **Thresholds come from the platforms**, each cited: Android's `ViewConfiguration` and `VelocityTracker`, UIKit's
   deceleration, Termux's terminal-specific choices. None is ours.
4. **Native capabilities first, each with a written fallback**: Pointer Events, `touch-action`, pointer capture,
   coalesced samples, the engine's selection gesture, and the user activation a lifted finger gives.
5. **One thin browser adapter.** `src/browser-terminal/touch.ts` owns touch pointers and reaches the terminal through
   a small host interface, as the selection does (ADR-031).

## Context

### What people report

- [xterm.js#5377 (limited touch support)](https://github.com/xtermjs/xterm.js/issues/5377), 10 reactions, asks for
  touch scrolling, pinch to zoom, touch selection, a long-press menu, double-tap word selection, tap to position and
  on-screen keyboard integration.
- [xterm.js#3600 (erratic typing on Android)](https://github.com/xtermjs/xterm.js/issues/3600), 9 reactions:
  duplicated and jumbled characters with Gboard. The thread points at CodeMirror's notes on Gboard's composition
  events around Enter and Backspace (decision 6).
- [xterm.js#3727 (copy and paste on touch)](https://github.com/xtermjs/xterm.js/issues/3727).

### What we have (1.3.0)

- `TerminalSelection` returns early for `pointerType === 'touch'` (`src/browser-terminal/selection.ts:190`).
- The only touch listener is on the terminal's root: `touchend` calls `preventDefault()` and focuses the textarea
  (`terminal.ts` 587-591). Once the browser starts a native scroll, that `touchend` is not cancelable and Chromium logs
  "Ignored attempt to cancel a touchend event with cancelable=false".
- The wheel listener is the only path that scrolls; touch produces no wheel events.
- The textarea sets `autocorrect=off`, `autocapitalize=off` and `spellcheck=false`, not `autocomplete`.

Measured in Chromium 1248 with touch emulation (`hasTouch`, `isMobile`, two device pixels per CSS pixel; touches by
CDP `Input.dispatchTouchEvent`), 11 of the 32 checks of the touch probe pass on 1.3.0, and they are the ones about
what must not happen (nothing sent, nothing opened, the page not scrolled). A tap focuses the textarea, and that is
all that works: a tap sends nothing to a program with mouse tracking on; a pan moves neither the viewport, the
alternate screen nor a mouse program; a long press selects nothing; a pinch changes nothing.

### What Ghostty and the engine provide

Ghostty has no touch handling at vt-1.0.2: no Zig apprt or Swift source in it handles a touch, a pan or a pinch.
What it does have:

- **The wheel's rules** (`scrollCallback`, `src/Surface.zig` 3587-3764), already ours in `src/domain/wheel.ts`.
- **The selection gesture's behaviors**: a press can carry its own table of behaviors per click count
  (`GHOSTTY_SELECTION_GESTURE_EVENT_OPT_BEHAVIORS`, `include/ghostty/vt/selection.h` 513-518), and
  `GHOSTTY_SELECTION_GESTURE_BEHAVIOR_WORD` is "word selection on press and word-granular drag selection" (328-329).
- **A deep press**, the macOS force click, which Ghostty treats as "the platform text-selection affordance: select
  the pressed word, then consume the active gesture so further cursor motion doesn't drag the selection"
  (`src/Surface.zig` 4637-4641; `SelectionGesture.deepPress`, `src/terminal/SelectionGesture.zig` 506-537).
- **Font size limits**: 1 to 255 points (`src/Surface.zig` 1868 and 5297).

### Prior art

- **Termux** (termux-app at 8629e632), the terminal app most Android users know:
  - `TerminalView.java` 170-186: a pan accumulates distance and scrolls whole rows, keeping the remainder.
  - `doScroll`, 575-590: rows become wheel reports for a program that tracks the mouse, cursor keys on the alternate
    screen, and scrollback otherwise, which is Ghostty's routing.
  - 143-154: with mouse tracking on, a finger lifted without scrolling is a left press and release at its cell, at
    once. 157-167: a single tap ends text selection if there is one, else focuses and shows the keyboard.
    172-178: touch never sends drag reports ("we cannot just start sending these events without a starting press
    event, which we do not do for touch input").
  - 197-230: a fling, with its velocity scaled by 0.25; with mouse tracking it travels at most half the screen's rows
    either way (205), and it stops if mouse tracking turns on or off meanwhile (215-218).
  - 249-257: a long press starts text selection, with haptic feedback. `TextSelectionCursorController.java` 93-100
    expands it to the word unless the cell is blank.
  - `TermuxTerminalViewClient.java` 174-181: a pinch changes the font size one step each time the scale passes 0.9 or
    1.1, then starts again from 1. A step is two device pixels (`TermuxAppSharedPreferences.java` 163-169), and the
    smallest size is 4 dp "to prevent invisible text due to zoom by mistake" (130-132).
  - `GestureAndScaleRecognizer.java`: Android's `GestureDetector` and `ScaleGestureDetector`, quick scale off.
- **Android** (AOSP `ViewConfiguration.java`): touch slop 8 dp (191), long press 400 ms (82), fling velocity at
  least 50 and at most 8000 dp/s (240, 245). `VelocityTracker.h` 221: the least-squares estimate uses the last
  100 ms of samples. `VelocityTracker.cpp` 83: a pointer that rested more than 40 ms before it lifted has stopped;
  321-329: the lift adds no sample, since it reports the last known position.
- **UIKit**: a scroll view's normal deceleration keeps 0.998 of its velocity each millisecond, the value React Native
  maps `decelerationRate: 'normal'` to on iOS (`processDecelerationRate.js` 16-20).
- **VS Code** (`src/vs/base/browser/touch.ts` at 104a5494): Touch Events on the document; a tap is under 700 ms and
  30 px, a hold over 700 ms is a context menu, and inertia comes from the last four samples.
- **CodeMirror 6** (`@codemirror/view` at fbff59ba): `EditContext` on Chrome for Android 126 and later
  (`domobserver.ts` 83-89); Enter and Backspace delayed because "Chrome Android, especially in combination with
  GBoard ... surrounds the effect of enter or backspace with a bunch of composition events that, when interrupted,
  cause text duplication or other kinds of corruption" (`domobserver.ts` 288-322, `input.ts` 134-143).
- **Chromium on Android** (`ImeUtils.java` 67-68): `autocomplete="off"` asks the keyboard for
  `TYPE_TEXT_FLAG_NO_SUGGESTIONS`, the flag Termux's char-based input also sets (`TerminalView.java` 323).
- **egui** ([emilk/egui#4848](https://github.com/emilk/egui/pull/4848), merged): focusing on `pointerup` opens the
  on-screen keyboard in iOS browsers.

One CSS pixel is one dp in Chrome on Android and one point in Safari on iOS, so Android's thresholds apply in CSS
pixels as written.

### What the browsers provide (MDN browser-compat-data)

| Capability | Chrome / Android | Safari iOS | Firefox Android |
| --- | --- | --- | --- |
| Pointer Events, `setPointerCapture` | 55 | 13 | 79 |
| `touch-action: none` | 36 | 13 | 52 |
| `getCoalescedEvents()` | 58 | 18.2 | partial |
| `autocomplete` on a textarea | yes | yes | yes |
| `writingsuggestions` | 124 | 18 | no |
| `EditContext` | 121 | no | no |

## Decisions

1. **The gesture model is values** (`src/domain/touch.ts`). `nextTouch(state, input)` takes a state and one input
   (a finger down, its moves with their coalesced samples, up, a cancel, or a clock tick) and returns the next state,
   the intents, and when it next needs a tick. Intents: `tap`, `pan`, `fling`, `select-start`, `select-move`,
   `select-end`, `zoom`. The rules:
   - A finger that moves less than 8 px and lifts within 400 ms is a tap. Past 8 px it pans; a tick at 400 ms with
     the finger still within 8 px is a long press.
   - A pan lifted at 50 px/s or more flings, its velocity measured over the samples of its last 100 ms and capped at
     8000 px/s; a finger that rested more than 40 ms before lifting has no velocity.
   - A fling decays by 0.998 per millisecond and ends under 50 px/s. `flingStep(fling, time)` gives the pixels of one
     frame.
   - A second finger starts a pinch, which ends any tap, pan, long press or fling. Each time the distance between
     the fingers grows or shrinks by 10% since the last step, it is one zoom step. Fingers left after a pinch do
     nothing until all have lifted, as Android's detectors ignore them.
   - Pans are vertical, as Termux's are: a sideways drift sends no horizontal wheel reports.

2. **Pan and fling go where a wheel goes.** The terminal takes a finger's movement as a wheel delta of the same
   pixels the other way (a finger moving up shows newer output) and routes it by `wheelRoute`. The viewport follows
   the finger by the pixel, with no easing. Mouse reports and cursor keys accumulate whole rows with
   `accumulateScroll`. A fling on a program's route travels at most half the screen's rows, and it stops when the
   route changes, when the viewport reaches an end, or when a finger touches the terminal (Termux 197-230).

3. **A tap is a click, and it opens the keyboard.** For a program that tracks the mouse, a tap is a left press and
   release at its cell, through the engine's mouse encoder (Termux 143-154). Every tap also clears the selection and
   focuses the textarea, which opens the on-screen keyboard (Termux 157-167). The focus happens in `pointerup`,
   which the HTML standard counts as activation-triggering for touch, and which egui#4848 shows to open the keyboard
   on iOS. A link opens as a click opens it: the browser's `click` after a tap reaches the terminal's link handler,
   which opens a link with Ctrl or Cmd held, as for a mouse. A `click` that follows a long press or a pan is not a
   tap's, and the link handler leaves it: the adapter knows which gesture ended last. The root's `touchend` listener
   goes.

4. **A long press selects the word; the finger extends it; lifting copies it.** The long press presses the engine's
   selection gesture with word behavior for the click (`GHOSTTY_SELECTION_GESTURE_BEHAVIOR_WORD`), so the engine
   picks the word by its own boundaries and extends by word as the finger moves, with the same edge autoscroll as a
   mouse drag. Lifting copies the selection as releasing the mouse does; `pointerup` gives the user activation the
   clipboard asks for. A long press selects whether or not the program tracks the mouse, and touch sends a program no
   drag reports (Termux 172-178, 249-257). The browser's own `contextmenu` for that press is cancelled, so it does
   not move the textarea or open the keyboard.

5. **A pinch steps the font size**, one CSS pixel per zoom step (Termux's two device pixels on a screen of two to
   three device pixels per CSS pixel), from 4 px (Termux) to 255 px (Ghostty). The new size goes through
   `options.fontSize`, so the grid is measured again and proposed as any resize is (ADR-027).

6. **The on-screen keyboard offers no suggestions.** The textarea adds `autocomplete="off"` (Chromium on Android
   turns it into `TYPE_TEXT_FLAG_NO_SUGGESTIONS`) and `writingsuggestions="false"` to the attributes it has. The
   keyboard's Enter and Backspace already arrive as `beforeinput` `insertLineBreak` and `deleteContentBackward`, and
   already become CR and DEL (`input-handler.ts` 301-307). Gboard's composition bursts around Enter and Backspace
   (xterm.js#3600) are not handled here: desktop Chromium cannot produce them, and a rule written without a recorded
   sequence from a real device would be a guess (ADR-032 tenet 4). That work starts from such a recording.

7. **One adapter, on by default, nothing to configure.** `TerminalTouch` (`src/browser-terminal/touch.ts`) listens
   for pointers of type `touch` on the terminal's root, sets `touch-action: none` and turns off the iOS callout
   through the CSSOM (no inline style attribute, so a strict `style-src` holds, as ADR-032 decision 3), takes pointer
   capture, reads `getCoalescedEvents()` where it exists, runs the ticks the model asks for (a timer for the long
   press, animation frames for a fling) and hands each intent to its host. The host is what the terminal already has:
   the wheel's route and a scroll by pixels on it (`scrollAsWheel`, which the wheel uses too), how far a fling may go,
   a tap, the selection's long press, and a zoom step. Mouse and pen pointers keep their paths. Nothing under
   `src/domain/` imports anything outside it, and a test holds that.

## Judgment calls

1. **Android's thresholds, with UIKit's deceleration.** VS Code's 700 ms and 30 px are longer than either phone
   platform's; Android's numbers are the ones published as constants. Android's fling physics is a spline
   (`Scroller`), UIKit's is one exponential rate, which is simpler to state and test.
2. **A pinch changes the font size, not the page's zoom.** `touch-action: none` takes pinch-zoom over the terminal
   from the browser. The text stays sharp and the grid reflows, as in Termux; a page zoom would scale the canvas's
   pixels. In a shared session the new size is this client's proposal (ADR-027). The alternative is
   `touch-action: pinch-zoom`, which leaves pinch to the browser.
3. **Touch never sends drag reports, and a long press selects even under a mouse program** (Termux). The finger
   needs one way to select text, and a program that asked for drags would otherwise get one at every pan.
4. **Every tap opens the keyboard**, also on a program that tracks the mouse (Termux).
5. **Pans are vertical only** (Termux). A horizontal wheel report from a finger's drift would move a program
   sideways that the user meant to scroll.
6. **Gboard's composition waits for a device recording** (decision 6). Only the attributes change now.
7. **Paste on touch is the keyboard's**: Gboard's and iOS's clipboard keys send `insertFromPaste`, which goes to the
   engine's paste (ADR-031), and a page can call `paste()`. The library draws no menu of its own.
8. **No option.** Touch is on for every terminal. A page that handles touch itself can stop the pointer events
   before they reach the terminal's root.

## Consequences

- A terminal scrolls, flings, taps, selects and zooms under a finger with no code from the page, and the same rules
  hold on the viewport, the alternate screen and a mouse program.
- `src/domain/touch.ts` is the touch rules, testable without a browser. `src/browser-terminal/touch.ts` is the only
  module that sees touch events.
- What desktop Chromium cannot show stays open until someone checks a real device: the iOS keyboard opening from a
  tap, the Android `contextmenu` timing, Gboard's composition, and how a fling feels.

## Alternatives considered

- **A native scrolling element under the canvas**, as xterm.js's viewport is. The browser's own fling comes free, but
  the alternate screen and a mouse program have nothing to scroll, so their routes would need the same gesture code
  anyway; and ADR-026 draws the scrollbar as an overlay.
- **Touch Events instead of Pointer Events**, as VS Code does. They have no pen and two event models would meet in
  one terminal; Pointer Events are what the selection already uses.
- **A gesture library** such as Hammer.js. A dependency for less than the model above, and it knows nothing of the
  terminal's routes.
- **A deep press for the long press.** It consumes the gesture, so the finger could not extend the selection.
- **Double tap to select a word.** A long press already does, and a double tap would delay every single tap to tell
  them apart.
- **Continuous font scaling during a pinch.** Each size measures the font again, rebuilds the glyph atlas and proposes
  a grid; steps keep that to a few times per pinch.

## Amendment (2026-12-05): a pinch measures the font it set, and the page may keep the pinch

Decision 5 said the new size "goes through `options.fontSize`, so the grid is measured again and proposed as any
resize is". It was not. The terminal built its cell measurer with the font's size, family and line height as values
at `open()`, so `remeasure()` measured the first font again: the proposal did not change, none was sent, and the
renderers drew the larger glyphs on the old cell pitch, each over its neighbour. The same held for any `fontSize`,
`fontFamily` or `lineHeight` set after `open()`, and the touch probe did not see it because it checked the size
option, not the cells. Found in a hosted terminal: after a two-finger spread the session host heard no resize, so the
program's grid and the picture disagreed.

- `measureCellWithCanvas` also takes a function, called at each measurement, and the terminal gives it its options.
  A font change now measures the cell, proposes the grid that fits (`onProposal`), and a hosted terminal sends it as
  a viewport frame. A `lineHeight` change after `open()` does the same.
- **Judgment call 8 changes**: there is now an option, `pinch`. `'font-size'` is the default, as before.
  `'page'` leaves the pinch to the page: the terminal does nothing with it, and its `touch-action` becomes
  `pinch-zoom`, judgment call 2's alternative, so the browser may zoom the page while one finger still scrolls the
  terminal. A page with a zoom of its own, such as a canvas of panes, gets the fingers' pointer events as before. Asked
  for by a page that has its own zoom.
- A Chromium probe (12 checks, both renderers, device scale factor 2, the reported gesture) passes 5 on 1.5.0 and all
  12 with the change; it kills 6 wiring mutants, and a unit test of the measurer kills 2 more.

## References

- libghostty-vt 1.0.2: `include/ghostty/vt/selection.h`; Ghostty at vt-1.0.2: `src/Surface.zig`,
  `src/terminal/SelectionGesture.zig`.
- Termux: `terminal-view/src/main/java/com/termux/view/TerminalView.java`, `GestureAndScaleRecognizer.java`,
  `textselection/TextSelectionCursorController.java`; `app/src/main/java/com/termux/app/terminal/TermuxTerminalViewClient.java`;
  `termux-shared/.../TermuxAppSharedPreferences.java` (termux-app at 8629e632).
- AOSP: `core/java/android/view/ViewConfiguration.java` (frameworks/base),
  `include/input/VelocityTracker.h` and `libs/input/VelocityTracker.cpp` (frameworks/native).
- React Native: `Libraries/Components/ScrollView/processDecelerationRate.js`.
- VS Code: `src/vs/base/browser/touch.ts`. CodeMirror: `@codemirror/view` `src/domobserver.ts`, `src/input.ts`.
  Chromium: `content/public/android/java/src/org/chromium/content/browser/input/ImeUtils.java`.
- [Pointer Events](https://www.w3.org/TR/pointerevents3/),
  [`touch-action`](https://www.w3.org/TR/pointerevents3/#the-touch-action-css-property),
  [HTML user activation](https://html.spec.whatwg.org/multipage/interaction.html#activation-triggering-input-event),
  [MDN browser-compat-data](https://github.com/mdn/browser-compat-data).
- ADR-026 (overlay scrollbar), ADR-027 (geometry), ADR-031 (selection), ADR-032 (wheel routes, tenets),
  ADR-033 (headless boundaries).
