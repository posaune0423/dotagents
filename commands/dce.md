# Dead Code Elimination

Detect and remove unused exports and files in TypeScript projects using `ts-remove-unused` (`tsr`).

## Usage

Run with `bunx tsr` (or `npx -y tsr` when Bun is unavailable), passing regex entrypoints that cover app entries, CLIs, and tests:

```bash
bunx tsr 'src/index\.ts$'
bunx tsr 'src/index\.ts$' 'src/cli/.*\.ts$' 'test/.*\.ts$'
```

Useful flags:

- `-w, --write`: apply removals in place (ensure `git status` is clean beforehand so you can inspect with `git diff` and revert cleanly; do not use `git stash` as a backup because stash is shared across worktrees)
- `-r, --recursive`: repeat until no newly unused code remains
- `-p, --project <file>`: path to a custom `tsconfig.json`
- `--include-d-ts`: include `.d.ts` files

## Goal and Review Criteria

Run analysis without `--write` first, then classify each finding before changing code:

- **Unused exports**: drop `export` on internal helpers and types; delete unused symbols only when they are not part of the public API.
- **Unused files**: include test or CLI entrypoints in the `tsr` invocation before concluding a file is dead; delete genuinely dead files and inspect `git diff` after changes.

## Caveats

- `tsr` uses static analysis and does not detect dynamic imports.
- `export type` declarations are also reported as unused.
- Verify barrel files (`index.ts`) and public entrypoints before applying `--write`.
