# dotagents Repository Instructions

## Sources of Truth and Boundaries

- Keep repository-specific guidance in this file; author cross-repository personal defaults in `codex/AGENTS-ja.md`.
- Never edit `codex/AGENTS.md` as the primary source. Update `codex/AGENTS-ja.md` first, then translate the complete Japanese source into `codex/AGENTS.md` so the two files do not drift.
- Keep `claude/CLAUDE.md` and `gemini/GEMINI.md` as relative symlinks to `../codex/AGENTS.md` so all three tools share one source and links stay valid across checkouts.
- Keep root `CLAUDE.md` and `GEMINI.md` symlinked to `AGENTS.md` so tools that do not read `AGENTS.md` directly still load these instructions.
- Do not rename `codex/`, `claude/`, or `gemini/` to hidden directories; consumer projects use `.codex/`, `.claude/`, and `.cursor/`, while this repo keeps source directories non-hidden to avoid colliding with tool state.
- Manage Orca bot-only skills under `bots/skills/` through `bots/manifest.json` and the `*-bot-skills` recipes in `justfile`, not `just link-global`.
- Never move, delete, format, or stage `.claude/worktrees/`; it is machine-local Claude runtime state.

## Development Workflow

- Use TDD for script behavior: add a failing integration test, observe the failure, then implement the smallest fix. Keep repository script tests under `scripts/tests/` and skill scripts/tests inside each skill (`skills/<name>/scripts/`, `skills/<name>/tests/`) because `just test-skills` discovers tracked skill tests there.
- Keep `justfile` limited to dotagents maintenance tasks (linking, checks, CI). Do not add recipes that run or wrap a skill's scripts; document those commands in the skill itself.
- Run `just check` before handing off changes. It runs lint, format checks, ShellCheck, `shfmt`, and all test suites, including `scripts/tests/link-dotagents.test.sh`.

## Link Safety

- Global links must resolve into the main checkout, never a disposable worktree, because worktrees are deleted later and would leave broken links.
- Link only repository-managed entries. Keep `~/.codex/config.toml`, `~/.claude/settings.json`, credentials, histories, databases, plugins, and caches home-local because they hold machine-local secrets and state.
- Inspect a destination before replacing it. Preserve existing real files through the script's timestamped backup behavior; replacing an existing symlink is allowed.
- Use relative symlinks inside this repository (portable across worktrees) and absolute symlinks from home directories into the main checkout.
- Use relative symlinks for Antigravity skills in `~/.gemini/config/skills` to match the existing user-wide links.
- After changing link topology, update the link script, verifier, README, and integration test together so install, verification, docs, and tests stay in sync.

## Skill and Agent Maintenance

- Keep each reusable skill's contract in its `SKILL.md`, and put operational detail in supporting scripts and references to keep loaded context small.
- Preserve top-level discovery links for project-specific skills that must remain globally discoverable, because tools scan only top-level skill directories.
- Do not merge `claude/agents/*.md` and `codex/agents/*.toml` into one generated format; Claude and Codex subagent schemas and frontmatter semantics differ.
- Keep shared subagent names identical across Claude and Codex definitions in kebab-case so shared prompts and routing hooks can refer to one role name.
- Keep unrelated working-tree changes out of the task's diff, especially machine-local project skills and active worktree state.
