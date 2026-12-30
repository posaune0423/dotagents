---
name: commit-style
description: Draft or review a Git commit message or pull request title using Conventional Commits. Use before committing changes.
---

# Commit Style

Follow the repository's own commit command or rule first, such as `.claude/commands/commit.md`, `.agents/commands/commit.md`, or commitlint. Otherwise use [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/):

```
<type>(<scope>): <subject>

<body>

<footer>
```

The type and subject are required. Use the repository's language, an imperative subject (e.g. 「〜する」), and omit the trailing period. Commit subjects and PR titles never use emoji, even if old commits do. Use `<type>: <subject>` if there is no clear scope. For cross-scope changes pick the most affected area or `core`. Typical scopes include `db` (schema/migrations/ORM), `api`, `web`, `infra` (including CI), and `deps`.

Use these types in this order when splitting commits:

| Type     | Use                                    |
| -------- | -------------------------------------- |
| chore    | Other maintenance                      |
| build    | Build or dependency changes            |
| ci       | CI configuration                       |
| docs     | Documentation only                     |
| style    | Formatting without a meaning change    |
| refactor | Code cleanup without a behavior change |
| perf     | Performance improvement                |
| feat     | New feature                            |
| fix      | Bug fix                                |
| test     | Add or fix tests                       |
| revert   | Revert an earlier commit               |

An optional body explains why. An optional footer records `Refs: #1234`, `Closes: #5678`, or `BREAKING CHANGE: ...`.

Stage by intent, using explicit paths. Respect `.gitignore` and exclude `.env`, credentials, and local editor state (`.cursor/**` except commands). For agent commits set the author and committer identity:

```bash
git add -A -- <file1> <file2> <fileN>
GIT_AUTHOR_NAME="..." GIT_AUTHOR_EMAIL="..." GIT_COMMITTER_NAME="..." GIT_COMMITTER_EMAIL="..." git commit -m "${type}(${scope}): ${subject}" -m "${body}"
```
