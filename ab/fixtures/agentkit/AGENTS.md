# agentkit Repository Instructions

## Purpose

- This repository holds the agent skills and helper scripts shared across my machines.
- `skills/` is linked into `~/.agents/skills` by `scripts/link-skills.sh`.

## Layout

- `skills/<name>/SKILL.md` is the contract of one skill. Supporting scripts live in `skills/<name>/scripts/`.
- `scripts/` owns linking and validation. `scripts/checks/*.check.sh` are the behavior checks for those scripts.
- `justfile` holds maintenance recipes only.

## Workflow

- For a change in script behavior, add a failing check under `scripts/checks/` first, watch it fail, then make the smallest fix.
- Run `just check` before handing off. Shell must pass ShellCheck and `shfmt`.
- Never run `scripts/link-skills.sh` against the real home directory while developing. Point `HOME` at a temporary directory.

## Skills

- The `name` in the frontmatter equals the directory name, in kebab-case.
- The `description` says what the skill does and when to use it, in 300 characters or fewer.
- Keep `SKILL.md` short. Move operational detail into scripts.
- When a skill is added or removed, update the skills table in `README.md`.

## Link safety

- Inspect a destination before replacing it.
- Keep an existing real file or directory as a timestamped backup next to it. Replacing an existing symlink needs no backup.

## Git

- Commit messages and PR titles use `type(scope): subject` with a Japanese subject, for example `fix(scripts): dry-run でリンクを作らない`.
- Branches are `feature/<kebab-case>` or `fix/<kebab-case>`.
- `main` only moves through pull requests. Do not push to it directly.
