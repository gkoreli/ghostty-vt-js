# Releasing

The repository publishes two independent npm packages:

- `@gkoreli/ghostty-vt-js`
- `@gkoreli/ghostty-mcp`

The VT package must reach the public npm registry at the exact dependency version before the MCP package is published.

## Trusted publishing

Configure the same GitHub Actions trusted publisher on both npm packages:

| Setting | Value |
|---|---|
| Organization or user | `gkoreli` |
| Repository | `ghostty-vt-js` |
| Workflow filename | `publish.yml` |
| Environment | `npm` |
| Allowed action | `npm publish` |

The GitHub repository has an `npm` environment restricted to the `main` branch. The workflow has `id-token: write`, runs on a GitHub-hosted Linux runner (`ubuntu-26.04`, see [CI runners](development.md#ci-runners)), and uses npm 12.2.3. It requires no npm token and requests npm provenance for every automated release.

After both trusted publishers work, set each package's publishing access to require 2FA and disallow traditional tokens.

## Release

1. Update the package to a stable `X.Y.Z` version greater than every version already published for that package, and update its changelog. If MCP should consume a new VT version, update both package versions in the same commit.
2. Run `mise run check` and `bun run pack:dry-run`.
3. Commit and push the release source to `main`.

A push that changes either package manifest starts `publish.yml` at that exact commit. The workflow:

1. requires the release commit to be part of `main` and validates both manifest versions;
2. installs the frozen Bun workspace and runs the complete repository checks;
3. skips versions already present on npm, making retries safe;
4. refuses to publish a missing version unless it is greater than every stable version already published for that package;
5. verifies or creates each immutable package tag at the checked-out release source commit after detecting that package's version change in the push range;
6. publishes VT first and waits until the public registry resolves it;
7. verifies that Bun rewrote MCP's `workspace:*` dependency to the exact VT version;
8. publishes MCP and waits for public registry visibility;
9. creates each version's GitHub Release on its tag if it is missing, with the version's CHANGELOG section as notes (`packages/ghostty-vt-js/scripts/release-notes.ts`: paragraphs on one line, and each relative link made absolute at the tag, since a release body's relative links resolve against the repository root). The repository's latest release is always ghostty-vt-js's.

A tag is created before its missing package version is submitted to npm. If publication fails, the tag preserves the exact release source for a safe rerun; it may temporarily exist before the corresponding registry version.

The `npm-publish` concurrency group uses GitHub's `queue: max` behavior. Up to 100 release runs wait without replacing an existing pending version, and only one release transaction runs at a time.

## Verify a performance report

Use `bun run check:benchmarks` to replay the recordings. Publishing a package
does not by itself require new live timings. When a build was measured before
publication, compare the npm archive with the packed candidate. Check the
JavaScript, declarations, signed engine and built browser imports. Keep the
original recording identity and document what matched. For the 1.19.0 release
see [verification and reproduction](benchmarks/1.19.0.md#verify-the-results).
[ADR-049](adr/049-end-to-end-terminal-comparisons.md#reuse-completed-measurements--2026-12-28)
covers the case where a peer changes between studies.

When a replay fix changes bytes, verify the receiver against a terminal
that never requested replay. Include the next write, a resize and the
program's replies. A total across all failed streams can miss a newly
incorrect reply. The [1.22.1 comparison](benchmarks/1.22.1.md#reproduce)
records the earlier failure alongside the corrected result.

## Recovery

Prefer rerunning the failed workflow run, which preserves its original release commit. If that run is unavailable, dispatch **Auto tag and publish npm packages** from `main` with the full 40-character release commit SHA:

```bash
gh workflow run publish.yml --ref main -f release_commit=<40-character-main-commit>
```

The workflow rejects a commit outside `main`, skips versions already published, and accepts existing tags whose tagged manifest records the expected version. If the reconciled commit changes that package version, its existing tag must also point to that exact commit; only an unchanged package's tag may remain on an older release commit. The workflow can therefore resume after a partial npm publication or tag failure without overwriting registry versions or Git history. If a newer package version has already been published, recovery of a missing older version stops at the monotonic-version check rather than moving npm's `latest` tag backward.

A tag whose tagged manifest does not record the version in its name is a hard failure and must be corrected with a new package version. Never move or force-push a release tag.

A run that never gets a runner (GitHub annotates it "The job was not acquired by Runner of type hosted") holds the `npm-publish` queue, so a dispatch waits behind it. Cancel that run, then dispatch with the commit that changed the version: a missing tag is only created for a version that changed between the release commit and its parent. The dispatched run uses the workflow from `main` and the toolchain pinned at the release commit, whose Bun version the workflow reads from `packageManager`.

A dispatched commit older than `main`'s workflow files can't have its tag created by the workflow: GitHub refuses to let the workflow's own token push a ref to a commit whose `.github/workflows` differ from the default branch's ("refusing to allow a GitHub App to create or update workflow … without `workflows` permission"). Create the tag by hand at the release commit with an account whose token has the `workflow` scope (`git tag ghostty-vt-js-vX.Y.Z <commit> && git push origin refs/tags/ghostty-vt-js-vX.Y.Z`), then rerun the failed job: the workflow verifies the existing tag and publishes. This is how 1.0.0 was published on 2026-12-03.

## Initial package bootstrap

npm requires a package settings page before its trusted publisher can be configured. The initial `@gkoreli/ghostty-vt-js@0.3.2` and `@gkoreli/ghostty-mcp@0.3.0` versions were published interactively. New packages added to the monorepo require the same one-time bootstrap before they can join the automated workflow.

## Rollback

npm versions are immutable. Fix a bad release with a new version. Use npm deprecation for a version consumers should avoid; do not reuse or overwrite a published version.
