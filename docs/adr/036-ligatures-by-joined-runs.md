# ADR-036: Ligatures by joined runs, shaped by the browser

**Status:** Accepted, 2026-12-07

## Intent

A font with programming ligatures (Fira Code, JetBrains Mono, Cascadia Code, Iosevka) draws `->`, `=>`, `!=` or
`<!--` as one glyph that spans their cells. Ghostty shows them, and Windows Terminal's default font has them. Our
renderers draw one glyph per cell, so a ligature never forms. In xterm.js, ligatures need an addon whose font reading
works only where it can open the font file, and its WebGL renderer shows defects with them
([xterm.js#3303 (rendering issues with webgl and ligatures)](https://github.com/xtermjs/xterm.js/issues/3303)).

Four tenets hold for every decision below. They extend ADR-032's.

1. **The browser shapes the text.** We decide which cells are drawn together; the browser's own shaper (HarfBuzz in
   Chromium and Firefox, Core Text in Safari) turns them into glyphs. We parse no font table in the default path.
2. **Ghostty's run rules decide where a ligature may not form**: across a change of style, across a selection edge,
   under the cursor.
3. **One model, both renderers.** Which cells join is a pure value computed once (`src/domain/ligatures.ts`); the
   Canvas and WebGL renderers draw the same picture from it.
4. **Measured, not assumed**, in Chromium with real ligature fonts.

## Context

### What a browser gives

Measured in Chromium 156 with Fira Code, JetBrains Mono and Cascadia Code (Fontsource 5.3.0) at 16 px:

- One `fillText` of a sequence forms the font's ligatures. Drawn one character per cell, none forms.
- The sequence keeps exactly n cells of advance (`->` is 2.000 cells wide in all three), and its ink stays inside
  its cells (from -0.02 to n cells).
- `letterSpacing` other than 0 and `textRendering: optimizeSpeed` turn ligatures off; `fontKerning: none` does not.
- No shipped API says which cells a glyph covers. Chrome's Enhanced Canvas TextMetrics (`shapeText()`,
  `GlyphRun`; chromestatus.com feature 5075532483657728) is Proposed for Chrome 160, with no signal from Firefox and a
  neutral one from WebKit. Local Font Access (`queryLocalFonts`) is Chromium only, asks a permission, and gives no
  web font.

### Prior art

- **xterm.js** (`addons/addon-ligatures`, master): a *character joiner* returns the ranges of a row to draw together.
  It finds them by parsing the font's substitution tables (lookup types 6 and 8) from bytes it gets through Local
  Font Access, and otherwise by a fixed list of sequences, "the calt set from Iosevka". The joiner sees only runs of
  equal foreground and background (`CharacterJoinerService.ts` 115-148). The WebGL renderer draws a joined range as
  one cell of width n with the range's text, and joins nothing across a selection edge or the cursor
  (`addon-webgl/src/WebglRenderer.ts` 504-533).
- **VS Code**, xterm.js's largest user: `terminal.integrated.fontLigatures.enabled` (default false),
  `.featureSettings` (default `"calt" on`) and `.fallbackLigatures`, the same list, "the set of character sequences
  that will always be drawn together" when the font cannot be parsed (`terminalConfiguration.ts` 196-222).
- **Ghostty** shapes runs with HarfBuzz (Linux) or Core Text (macOS), with ligatures on by default
  (`src/font/shaper/feature.zig` 287-289; HarfBuzz's own defaults include `calt`). A run breaks at a style change
  other than the background, at a selection edge, around the cursor (`font-shaping-break = cursor`, the default),
  and after an `f` before `l` or `i` and an `s` before `t` (`src/font/shaper/run.zig` 103-222; `src/config/Config.zig`
  357-382). Its own canvas shaper does no ligatures (`src/font/shaper/web_canvas.zig` 108-111).

## Decisions

### 1. Joined ranges are a domain value

`src/domain/ligatures.ts`: `ligatureRanges(cells, sequences, cursorColumn)` returns the `[start, end)` column ranges
of a row to draw together. A cell is `{ text, style }`: its character (empty for a blank, a spacer or a wide
character's tail) and a key of how it is drawn (font style and resolved foreground, so a selection edge changes it).
A range is a sequence of the list on consecutive cells of one style, never holding the cursor's column; at each
column the longest sequence wins, as in xterm.js. No DOM, no engine.

### 2. The sequences are VS Code's and xterm.js's list

`PROGRAMMING_LIGATURES`: the 60 sequences both ship, identical in each, from Iosevka's `calt` set. They work with
any font, web fonts included, and need no font bytes, no permission and no dependency. A font without a ligature for
a joined sequence draws it as it draws the characters one by one: monospace advances add up the same.

### 3. Both renderers draw a range in one draw

- Canvas: one `fillText` of the range's text at its first cell; each cell keeps its own background, underline and
  strikethrough.
- WebGL: one atlas entry for the range's text with `cellSpan: n` (the atlas already keys entries by text and span,
  `glyph-atlas.ts` 136), drawn at the first cell; the other cells draw no glyph.

### 4. An option

`ligatures?: boolean | readonly string[]`. Default `true`: the list. An array: those sequences instead (VS Code's
`fallbackLigatures`). `false`: none, one glyph per cell as before.

### 5. Not now

- **The font's own tables.** Ranges from the font itself (every ligature it has) need its bytes and a shaper:
  HarfBuzz compiled to WebAssembly, as Ghostty shapes on Linux (harfbuzzjs 1.6.4: 179 KB gzipped), or xterm.js's own
  GSUB reader. Decision 1 takes any range source, so this can come as an optional module when a font's ligatures
  outside the list are asked for.
- **Chrome's `shapeText()`** once it ships in more than one engine.

## Judgment calls

1. **On by default**, as Ghostty and Windows Terminal; VS Code has it off. A ligature appears only with a font that
   has it, and the default font stack (`monospace`) mostly has none.
2. **A list, not the font.** A ligature of the font outside the 60 sequences is not formed; one in the list that the
   font lacks costs nothing.
3. **Ghostty's `f`/`l`, `f`/`i` and `s`/`t` breaks are not needed**: no sequence of the list has letters.

## Consequences

- With a ligature font, `->` and its kin draw as the font designs them, in both renderers alike.
- The WebGL atlas holds one more entry per joined sequence and style, bounded by the list.
- With a font that has no ligature for a joined sequence, the Canvas renderer draws the same pixels as before. The
  WebGL renderer draws the sequence's later characters at the font's own advance rather than at their cells' rounded
  device pixels: a shift under one device pixel.

## Verification (2026-12-07)

- `test/ligatures.test.ts`: the ranges, the longest match, style and cursor breaks, a page's own list; 10 mutants
  killed.
- A Chromium probe with Fira Code (15 checks, each on the Canvas and the WebGL2 renderer): ligatures on by default;
  `->` and `<!--` form; nothing joins across a color, bold, the cursor's cell or a selection edge; a ligature
  inside a selection forms; a range draws its text once; `www` joins only from a page's own list; the option turns
  off after `open()`. 1.6.0 passes 8 of them, this change all 15. It kills 18 wiring mutants.
- A full redraw of 88 by 27 cells of code in Fira Code, every row with sequences, 200 times: Canvas 6.8 to 7.9 ms
  with ligatures and 7.0 to 7.5 ms without; WebGL2 (SwiftShader) 0.72 to 0.78 ms and 0.67 to 0.86 ms.

## Amendment of 2026-12-28

The rule for a joined run is unchanged. The [shared matcher](../../packages/ghostty-vt-js/src/domain/ligatures.ts)
now indexes sequences by their first code point. Each entry keeps the exact
configured text, numeric code points and number of columns. Both renderers
call `ligatureAt` during their ordinary row walk and use the same entry for
every match. This avoids a second pass over each row and rebuilding a string
for every match. A non-BMP character occupies two UTF-16 code units and can
still represent a single narrow cell.

Check the longest valid match when the cursor or a style change interrupts a
longer one. Even while the cursor blinks off, its cell still interrupts the
run. A program that hides it permits the cells to join again. See
[ADR-050](050-webgl2-streaming-panes.md) for the rendering tests.

## References

- xterm.js master: `addons/addon-ligatures/src/LigaturesAddon.ts`, `index.ts`, `font.ts`;
  `src/browser/services/CharacterJoinerService.ts`; `addons/addon-webgl/src/WebglRenderer.ts`.
- VS Code main: `src/vs/workbench/contrib/terminal/common/terminalConfiguration.ts`.
- Ghostty at vt-1.0.2: `src/font/shaper/run.zig`, `feature.zig`, `web_canvas.zig`, `harfbuzz.zig`;
  `src/config/Config.zig` (`font-feature`, `font-shaping-break`).
- [Iosevka's ligation sets](https://github.com/be5invis/Iosevka#ligations).
- [Enhanced Canvas TextMetrics on Chrome Platform Status](https://chromestatus.com/feature/5075532483657728).
- ADR-026 (renderers), ADR-031 (selection), ADR-032 (tenets).
