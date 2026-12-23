// A web font that loads after the terminal opened (src/browser-terminal/late-fonts.ts).
import { expect, test } from "bun:test";

import { watchFonts } from "../src/browser-terminal/late-fonts.ts";

function page() {
  const fonts = new EventTarget();
  const loaded = (...families: string[]) => { fonts.dispatchEvent(Object.assign(new Event("loadingdone"), { fontfaces: families.map((family) => ({ family })) })); };
  return { document: { fonts } as unknown as Document, loaded };
}

test("only a font of the terminal's own list counts, however either is written", () => {
  const { document, loaded } = page();
  let arrived = 0;
  let list = `"JetBrains Mono", 'Fira Code',monospace`;
  const stop = watchFonts(document, () => list, () => { arrived += 1; });
  loaded("Inter");
  expect(arrived).toBe(0);
  loaded("Inter", `"jetbrains mono"`);
  loaded("Fira Code");
  expect(arrived).toBe(2);
  // The list is the terminal's now, not the one it opened with.
  list = "Hack";
  loaded("Fira Code");
  loaded("Hack");
  expect(arrived).toBe(3);
  stop();
  loaded("Hack");
  expect(arrived).toBe(3);
});

test("a page without the Font Loading API has nothing to watch", () => {
  watchFonts({} as Document, () => "monospace", () => {})();
});
