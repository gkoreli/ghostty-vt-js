# ADR-042: How a terminal looks can change while it runs

**Status:** Accepted, 2026-12-23. Shipped in 1.14.0. Closes "Appearance after `open()`" of
[ADR-038](038-from-a-fast-engine-to-a-terminal-in-use.md).

## The problem

A page has a dark and a light mode, a font that arrives after the text, and sometimes a picture behind the terminal. The
package took a theme when the terminal opened and ignored a later one with a warning. A late font left the cells measured
for another. A transparent background was drawn solid. Applications reached into the renderer to work around all three.

## What the platforms say

- **The engine takes colors at any time.** Ghostty sets a terminal's default colors and palette through options and keeps
  what the program chose apart from them, so a new theme doesn't undo a program's own colors
  ([`color.h`](https://github.com/ghostty-org/ghostty/blob/58deb5fb92503433c9da25047f9e7932b0ef1a2c/include/ghostty/vt/color.h)).
- **A program can ask to hear of it.** Mode 2031 reports a change between dark and light
  ([the specification](https://contour-terminal.org/vt-extensions/color-palette-update-notifications/)). Ghostty's app
  reports only when that changes, not at each new color
  ([`colorSchemeCallback`](https://github.com/ghostty-org/ghostty/blob/58deb5fb92503433c9da25047f9e7932b0ef1a2c/src/Surface.zig#L4936)).
- **A canvas decides on transparency once.** `alpha` belongs to the first `getContext`
  ([WebGL, 5.2](https://registry.khronos.org/webgl/specs/latest/1.0/#5.2)). Later ones return the same context.
- **A page says when a font arrives**: `loadingdone` on `document.fonts`
  ([CSS Font Loading](https://drafts.csswg.org/css-font-loading/#font-face-set-events)).

## Decision

1. **A theme is a value, and assigning one is enough.** `terminal.options.theme = theme` on a page, `setTheme(theme)` on a
   headless terminal and a session host. The engine, the cells, the rim, the selection and the answers to the program follow.
   What the program chose stays.
2. **A program with mode 2031 hears of dark and light, once per change.**
3. **Transparency is the background's alpha.** No second option, as `allowTransparency` is in xterm.js. Only the default
   background is transparent: what a program colors, and text, stay solid, as in Ghostty's `background-opacity`. The color
   without its alpha is what programs are told, so a page gives the color that is really there.
4. **The renderer says if it can.** `setTheme` returns false when its canvas can't become transparent, and the terminal puts
   a new one in its place. An opaque terminal keeps the opaque canvas, which the browser composites for less.
5. **A font in the terminal's list that loads late is measured and drawn again.** Others are ignored.
6. **An option that is unset is its default again**, and the React component gives a changed `options` prop to the open
   terminal, compared by value. A component that writes its options inline changes nothing.

## The model

`src/domain/color.ts` reads a CSS color into red, green, blue and alpha. It is the only parser: the engine's theme and both
renderers had one each, which read different forms. `src/domain/theme.ts` says what a theme means: its colors, its opacity,
and whether it is dark. `src/browser-terminal/late-fonts.ts` knows fonts, and nothing of terminals.

Color names such as `papayawhip` are not read. A server has no table of them, and the host and the page must agree.

## How it is checked

- `test/color-theme.test.ts` has the forms of a color, a theme across resets and restores, and the reports to a program.
- `scripts/check-appearance.mjs` reads the pixels in Chromium, with both renderers. It found that Canvas 2D left the rim
  around the grid in the old color.
