/**
 * Web fonts that arrive after the terminal has measured and drawn with another. The CSS Font Loading API says when one is
 * ready (`loadingdone`), so a page need not wait for its fonts before it opens a terminal.
 */

/** The families a CSS `font-family` list names, in lower case. */
function familiesOf(list: string): string[] {
  return [...list.matchAll(/"([^"]*)"|'([^']*)'|([^,"']+)/g)]
    .map(([, double, single, bare]) => (double ?? single ?? bare ?? '').trim().toLowerCase())
    .filter((family) => family !== '');
}

/** Call `arrived` when a font of the list that `families` returns has loaded. Returns how to stop. */
export function watchFonts(page: Document, families: () => string, arrived: () => void): () => void {
  const fonts = page.fonts as FontFaceSet | undefined;
  const loaded = (event: Event): void => {
    const wanted = familiesOf(families());
    const faces = (event as FontFaceSetLoadEvent).fontfaces ?? [];
    if (faces.some(({ family }) => familiesOf(family).some((name) => wanted.includes(name)))) arrived();
  };
  fonts?.addEventListener('loadingdone', loaded);
  return () => fonts?.removeEventListener('loadingdone', loaded);
}
