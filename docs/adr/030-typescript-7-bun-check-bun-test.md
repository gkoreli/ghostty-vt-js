# ADR-030: TypeScript 7, with `bun check`, `bun test` and sources that run as written

**Status:** Accepted, 2026-12-03

## Context

- `mise run check` took about 12 s on a 32-core Linux machine. `tsc` 5.9.3 built the VT package twice (2.3 s each; its `test` script built again) and type-checked it twice (3.3 s for the library, 3.6 s for the demo). The 18 test files were scripts, one Bun process each (0.72 s). `bun test` found "0 tests" in them, so there were no per-test results, no `-t` filter and no `--changed`.
- The tests and scripts were never type-checked: no tsconfig included them.
- TypeScript 7.0.2 is the latest stable release on npm: the compiler ported to native code ([Announcing TypeScript 7.0](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)). It adopts 6.0's defaults (`types: []`, `rootDir: ./`, `strict`) and errors on the options 6.0 deprecated ([Announcing TypeScript 6.0](https://devblogs.microsoft.com/typescript/announcing-typescript-6-0/)).
- Bun 1.4.5's `bun check` "reports the same errors as `tsc` from TypeScript 7, and uses every CPU core". It never writes files: "Keep `tsc` to generate `.d.ts` files" ([bun.com/docs/runtime/check](https://bun.com/docs/runtime/check)).
- Node 24 runs TypeScript by stripping types. That needs syntax that only erases (no enums, no parameter properties) and `import type` for type-only imports.

## Decisions

1. **TypeScript 7.0.2 writes the build**, JavaScript and declarations: `tsc -p tsconfig.json`, 0.5 s.
2. **`bun check` type-checks**: the library with Node's types only (`tsconfig.json`, so a stray `Bun.*` in `src/` fails), and everything Bun runs with Bun's types (`tsconfig.demo.json`: the demo, the tests and the scripts).
3. **Tests are `bun:test` tests**, run with `bun test --parallel` against the sources, with no build first. The edit loop is `bun test --changed` (only the tests the changed files reach), `bun test -t <name>` and `bun test --watch`.
4. **The sources run as written.** `erasableSyntaxOnly`, `verbatimModuleSyntax`, and `.ts` import specifiers that `rewriteRelativeImportExtensions` turns into `.js` in the build. Node 24 runs `src/` with no build; the parse benchmark under Node now does. The public enums `OutputFormat`, `UnderlineStyle` and `CellFlags` became const objects with the same names and values, as the `browser-terminal` enums did in 1.0.
5. **Target and lib stay ES2024**, what every supported runtime has in full: Node 22 and later, and evergreen browsers. ES2025 adds APIs such as `RegExp.escape` that Node 22 lacks.

## Consequences

- `mise run check` takes 5.1 s instead of about 12 s. Each type check takes about 0.15 s, the build 0.5 s, and the 88 VT tests 0.3 to 0.4 s.
- The tests and scripts are type-checked; the first check found two real type errors in `scripts/update-wasm.ts`.
- `tsc` 7 rewrites specifiers in the JavaScript it writes, not in declarations, so `dist/**/*.d.ts` import `./x.ts`. Type checkers resolve those to the `.d.ts` beside them: a packed build checked clean in a consumer on TypeScript 5.4.5, 5.8.3 and 7.0.2, with `bundler` and `nodenext` resolution. (Generic `Uint8Array<ArrayBuffer>`, already in 1.0.0, needs TypeScript 5.7 or later.)
- Editors should use the workspace's TypeScript 7.
- A test file's top-level code runs when it is imported. Setup that awaits goes in `beforeAll`.
