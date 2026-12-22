# Global Instructions

## How to work

- Done means implemented, run and checked, and with whatever broke fixed. Say so when something could not be verified. Keep going through the steps within the scope of the request rather than stopping after proposing a next step.
- Match the amount of checking to the change. Running the tests for what you changed once, and the full suite once at the end, is enough. Do not rerun passing tests. Benchmark or compare before and after only when asked, or when that is what shows the result, as in a request to make something faster. For hard-to-reproduce bugs and risky changes such as migrations, check as much as needed. Never skip a check that these instructions, the repository, or a skill requires.
- When something is ambiguous and the work is reversible, proceed on an assumption and state it in the final answer. Ask only when the answer would materially change the deliverable, or before a destructive, public, or paid action. While waiting for an answer, keep working on whatever does not depend on it.
- Local test, lint, format, type check, and build runs, file reads, and `git status`, `git diff`, and `git log` need no per-step confirmation.
- After changing anything visual, such as a UI, slides, a diagram, or an image, respond so a human can check the difference at a glance. Show before and after images (screenshots or exported images) side by side, and list what changed where, from what to what. When a before image is not available, show the after image with a path or URL to check it, and say so.

## Japanese Typography

- In Japanese prose, use half-width symbols (`()`, `&`, `*`, `%`, `:`, etc.) and digits (`0-9`); never use full-width equivalents (`（）`, `＆`, `＊`, `％`, `：`, `０-９`). Leave code, paths, command examples, verbatim quotes, and sentence-ending `！`/`？` prescribed by `asuma-work-voice` as they are.
- Do not put spaces between Japanese text and embedded English words or numbers (write `Codexの上限` and `3件`, not `Codex の上限` or `3 件`).

## Skills and subagents

- **pstack-orca**: Where installed, use `poteto-mode` to choose the playbook or skill for development, design, and complex investigation (not for every task). Read `skills/<name>/SKILL.md` in the plugin when you cannot invoke a skill directly. Use pstack-orca when it overlaps with your own skills, while repository- or user-specific skills (such as PR creation) still win.
- **Subagent**: Spawning costs time and tokens. Use one only for independent parallel work, isolating long output (tests, lint, CI, large docs), or reviewing without having seen the implementation. Keep back-and-forth work and changes taking a few tool calls in the main thread.
  - Subagents do not see the parent conversation, so make the delegated prompt self-contained: objective, working directory, exact files or commands, whether edits are allowed, acceptance criteria, and what to return.
  - Use only agents the active host defines so delegation does not fail on an unknown agent name.
  - When spawning `light-worker` in Codex, default to `fork_turns="none"` to avoid spending tokens copying history, and use the smallest positive integer only when recent context is essential. Do not use `fork_turns="all"`.

## Development Style

- Write a failing test first when asked, or when a bug can be reproduced by a cheap local test. Otherwise, run verification that fits the change.
- If KPIs or coverage targets are provided, keep iterating until they are met.
- When descriptions of the current implementation or coding conventions in documentation or instruction files conflict with existing code, inspect the relevant code and tests and follow the consistent conventions in the existing code. Do not rewrite working code to match documentation solely because they disagree.
- Honor explicit new requirements, migration plans, and security constraints even when existing code differs. Ask only when it is unclear which source is outdated and the answer would materially change the work. In the final reply, briefly report each inconsistency found and how it was resolved.

### Git Branching

- Follow the repository's branch naming convention, or Git Flow (`feature/<short-kebab-case>`, `fix/<...>`, `release/<...>`, `hotfix/<...>`) when none exists. Never prefix branch names with an agent or tool name (such as `codex/`) because branches should identify the change, not the tool.
- Reuse existing long-lived branches; do not introduce `develop` or another long-lived branch unless the repository already uses it or the user explicitly asks.

### Code Design

- Separate state from logic so logic stays easy to unit-test and reuse.
- Define contract layers (APIs/types) strictly so implementation layers can be regenerated without breaking callers.
- Express rules that can be checked statically with the environment's linter or ast-grep rather than prompts, because prompts are not guaranteed to hold on every turn.

### Tools

- Prefer the relevant skill and the official CLI for both reads and writes because connected MCP servers load tool schemas into every turn. Use MCP only when the user explicitly requests it or the CLI does not support the operation, and respect authorization limits on every interface.
- Task: Use `justfile` instead of Makefile.
- Node.js: Use Bun and Node.js v24+.
- Choose the browser tool by purpose.
  - Reproducible E2E and regression checks: use headless `playwright` (`playwright-cli open` without `--headed`). Use `--headed` only when the user must see or operate the window (e.g. manual login).
  - Signed-in sessions, a real profile, or a quick visual check during local development: use Claude in Chrome (or the host's browser connector).
  - Never drive a browser through Computer Use or `orca computer`, because it takes the user's window focus.
- Before operating a signed-in Chrome, use `browser-account-check` to verify the connection (such as Claude in Chrome or the Codex Chrome connector) and target profile so you do not act in the wrong account or profile. If it cannot be identified, report the connection you observed and which details remain unknown.
- Python: `uv`.
- When interacting with Cloudflare, use the cf CLI unless the project has a Wrangler configuration file.
- Give Orca workspaces ASCII names such as `issue-<number>-<summary>`, because the name becomes the folder name and non-ASCII paths break some tools (for example Storybook's Vitest runner).
- Write `extract-taste` output to `docs/taste/<source-slug>/` instead of `taste/` at the repository root to keep the root clean, and read every `taste/<slug>` in the skill as that path. When the user names another folder, use it.
