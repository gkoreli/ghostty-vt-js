// The release notes publish.yml writes from a CHANGELOG section (scripts/release-notes.ts).
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { absoluteLinks, changelogSection, relativeLinks, releaseNotes, repositoryPath, unwrapParagraphs } from "../scripts/release-notes.ts";

const base = { repository: "gkoreli/ghostty-vt-js", ref: "ghostty-vt-js-v1.6.0", directory: "packages/ghostty-vt-js" };
const ROOT = join(import.meta.dir, "../../..");

test("a relative link becomes the file at the release's tag; others are kept", () => {
  const markdown = [
    "See [ADR-035](../../docs/adr/035-shell.md) and [the numbers](../../docs/performance.md#the-numbers).",
    "Kept: [npm](https://www.npmjs.com/x), [above](#added), [root](/README.md), `[code](../../x.md)`.",
    "![picture](../../docs/media/a.png)",
    "```",
    "[fenced](../../y.md)",
    "```",
  ].join("\n");
  expect(absoluteLinks(markdown, base).split("\n")).toEqual([
    "See [ADR-035](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.6.0/docs/adr/035-shell.md) and [the numbers](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.6.0/docs/performance.md#the-numbers).",
    "Kept: [npm](https://www.npmjs.com/x), [above](#added), [root](/README.md), `[code](../../x.md)`.",
    "![picture](https://github.com/gkoreli/ghostty-vt-js/raw/ghostty-vt-js-v1.6.0/docs/media/a.png)",
    "```",
    "[fenced](../../y.md)",
    "```",
  ]);
});

test("code inside a label keeps the link while a link inside code stays literal", () => {
  const source = "Read [`TerminalReader`](../../docs/getting-started.md#read-an-existing-session) and [`rows[0]`](./NEXT.md). `[x](./literal)`";
  expect(relativeLinks(source, base.directory)).toEqual(["docs/getting-started.md", "packages/ghostty-vt-js/NEXT.md"]);
  expect(absoluteLinks(source, base)).toContain("[`TerminalReader`](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.6.0/docs/getting-started.md#read-an-existing-session)");
});

test("a link that leaves the repository is refused", () => {
  expect(repositoryPath("packages/ghostty-vt-js", "./NEXT.md")).toEqual({ path: "packages/ghostty-vt-js/NEXT.md", fragment: "" });
  expect(() => repositoryPath("packages/ghostty-vt-js", "../../../outside.md")).toThrow("leaves the repository");
});

test("the notes are the section, each paragraph on one line, with the npm page", () => {
  const changelog = "# Changelog\n\n## [1.6.0] - 2026-12-07\n\nIntro that\nwraps.\n\n### Added\n\n- An item\n  that wraps ([ADR](../../docs/a.md)).\n\n## [1.5.0] - 2026-12-05\n\nOlder.\n";
  expect(releaseNotes(changelog, "1.6.0", "@gkoreli/ghostty-vt-js", base)).toBe(
    "Intro that wraps.\n\n### Added\n\n- An item that wraps ([ADR](https://github.com/gkoreli/ghostty-vt-js/blob/ghostty-vt-js-v1.6.0/docs/a.md)).\n\n**npm:** https://www.npmjs.com/package/@gkoreli/ghostty-vt-js/v/1.6.0\n",
  );
  expect(() => changelogSection(changelog, "9.9.9")).toThrow("no section for 9.9.9");
  expect(unwrapParagraphs("| a |\n| b |\n> c\n> d")).toBe("| a |\n| b |\n> c\n> d");
});

test("every relative link in each package's CHANGELOG names a file in the repository", () => {
  const paths = ["packages/ghostty-vt-js", "packages/ghostty-mcp"].flatMap((directory) =>
    relativeLinks(readFileSync(join(ROOT, directory, "CHANGELOG.md"), "utf8"), directory));
  expect(paths.length).toBeGreaterThan(0);
  expect(paths.filter((path) => !existsSync(join(ROOT, path)))).toEqual([]);
});
