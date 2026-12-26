/**
 * A GitHub release's notes from a package's CHANGELOG section (publish.yml's "Create missing GitHub releases").
 *
 * GitHub resolves a relative link in a release body against the repository's root URL, not against the CHANGELOG,
 * so `../../docs/adr/035-….md` became `github.com/<repo>/docs/adr/035-….md`, a 404. Each relative link is written
 * as the file it names at the release's tag: `github.com/<repo>/blob/<tag>/docs/adr/035-….md`.
 *
 * Usage: bun scripts/release-notes.ts <package dir> <version> <tag> [repository], from the repository's root; the
 * repository defaults to $GITHUB_REPOSITORY. Prints the notes.
 */

import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

/** Where a document's relative links point: the repository, the git ref, and the document's folder in it. */
export interface LinkBase {
  readonly repository: string;
  readonly ref: string;
  readonly directory: string;
}

/** A link destination that names a file of the repository by a path relative to the document. */
const isRelative = (destination: string) => !/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(destination);

/**
 * The repository path a relative destination names from `directory`, and its fragment. Throws for a path that
 * leaves the repository.
 */
export function repositoryPath(directory: string, destination: string): { path: string; fragment: string } {
  const hash = destination.indexOf('#');
  const relative = hash === -1 ? destination : destination.slice(0, hash);
  const path = posix.normalize(posix.join(directory, relative));
  if (path === '..' || path.startsWith('../')) throw new Error(`${destination} from ${directory} leaves the repository`);
  return { path, fragment: hash === -1 ? '' : destination.slice(hash) };
}

/**
 * The Markdown with each relative link and image made absolute at `base.ref`: links to the file's page (`blob`),
 * images to its bytes (`raw`). Code spans and fenced code are left as written.
 */
export function absoluteLinks(markdown: string, base: LinkBase): string {
  let fence = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (line.trimStart().startsWith('```')) {
        fence = !fence;
        return line;
      }
      if (fence) return line;
      // Match whichever starts first. A code span can contain a literal link,
      // and a link label can itself contain code, including square brackets.
      return line.replace(/`[^`]*`|(!?)\[((?:`[^`]*`|[^\]`])*)\]\(([^)\s]+)\)/g,
        (link, image: string, text: string, destination?: string) => {
          if (!destination || !isRelative(destination)) return link;
          const { path, fragment } = repositoryPath(base.directory, destination);
          const kind = image ? 'raw' : 'blob';
          return `${image}[${text}](https://github.com/${base.repository}/${kind}/${base.ref}/${path}${fragment})`;
        });
    })
    .join('\n');
}

/** The repository paths the relative links of a Markdown text in `directory` name, outside code. */
export function relativeLinks(markdown: string, directory: string): string[] {
  const found: string[] = [];
  absoluteLinks(markdown, { repository: 'r', ref: 'ref', directory }).replace(
    /\]\(https:\/\/github\.com\/r\/(?:blob|raw)\/ref\/([^)#]+)/g,
    (_, path: string) => {
      found.push(path);
      return '';
    },
  );
  return found;
}

/** The CHANGELOG section of `version`, without its heading. Throws when there is none. */
export function changelogSection(changelog: string, version: string): string {
  const lines = changelog.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) throw new Error(`the CHANGELOG has no section for ${version}`);
  const next = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines.slice(start + 1, next === -1 ? undefined : next).join('\n');
}

/**
 * Join each wrapped paragraph or list item into one line: GitHub shows a release body's single newlines as line
 * breaks. Headings, list items, quotes, tables and fenced code keep their lines.
 */
export function unwrapParagraphs(markdown: string): string {
  const out: string[] = [];
  let fence = false;
  for (const line of markdown.split('\n')) {
    const previous = out.at(-1) ?? '';
    if (line.trimStart().startsWith('```')) fence = !fence;
    else if (!fence && line.trim() && previous.trim() && !/^\s*([-*+] |\d+\. |#|>|\|)/.test(line) && !/^\s*(#|\||```)/.test(previous)) {
      out[out.length - 1] = `${previous.trimEnd()} ${line.trim()}`;
      continue;
    }
    out.push(line);
  }
  return out.join('\n').trim();
}

/** A release's notes: its CHANGELOG section, unwrapped, with absolute links, and the package's npm page. */
export function releaseNotes(changelog: string, version: string, packageName: string, base: LinkBase): string {
  const section = absoluteLinks(unwrapParagraphs(changelogSection(changelog, version)), base);
  return `${section}\n\n**npm:** https://www.npmjs.com/package/${packageName}/v/${version}\n`;
}

if (import.meta.main) {
  const [directory, version, ref, repository = process.env.GITHUB_REPOSITORY] = process.argv.slice(2);
  if (!directory || !version || !ref || !repository) {
    console.error('usage: bun scripts/release-notes.ts <package dir> <version> <tag> [repository]');
    process.exit(2);
  }
  const changelog = readFileSync(`${directory}/CHANGELOG.md`, 'utf8');
  const { name } = JSON.parse(readFileSync(`${directory}/package.json`, 'utf8')) as { name: string };
  process.stdout.write(releaseNotes(changelog, version, name, { repository, ref, directory: posix.normalize(directory) }));
}
