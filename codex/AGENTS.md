# Global Instructions

## How to work

- Continue until you can verify that the deliverable meets the request. Run the repository's required checks and verification suited to the change. Fix failures caused by the change and check again. Report any unverified items in the final response.
- When something is ambiguous and the work is reversible, proceed on an assumption and state it in the final answer. Ask only when the answer would materially change the deliverable, or before a destructive, public, or paid action. While waiting for an answer, keep working on whatever does not depend on it.
- Local test, lint, format, type check, and build runs, file reads, and `git status`, `git diff`, and `git log` need no per-step confirmation.
- After changing anything visual, such as a UI, slides, a diagram, or an image, respond so a human can check the difference at a glance. Show before and after images (screenshots or exported images) side by side, and list what changed where, from what to what. When a before image is not available, show the after image with a path or URL to check it, and say so.
- Batch independent tool calls (searches, file reads, check runs) and run them in parallel. Run only calls that depend on an earlier result in sequence.
- Edit existing files at the affected lines; do not rewrite whole files.
- When the user's instructions and a skill disagree, follow the user's instructions.

## Skills and subagents

- **Skill**: For tasks requiring specialized knowledge, read the relevant skill's `SKILL.md` before starting work (for example, `skills/<name>/SKILL.md`) and follow its procedures and constraints. Do not stop at merely declaring skill use.
- **pstack-orca**: Where installed, use `poteto-mode` to choose the workflow for the task. Read the plugin's `skills/poteto-mode/SKILL.md` if you cannot invoke it. Use the relevant skill for repository- or user-specific procedures such as opening PRs.
- **Subagents**: Use delegation tools available and authorized in the current host and session. Delegate when independent parallel work, summarizing large outputs, or a review independent of the implementation would help. Handle short tasks and work that needs frequent coordination yourself.
- Give delegates only the context they need. Specify the goal, working location, scope, edit permissions, completion criteria, and what to return. Check the results and supporting evidence.

## Development Style

- When TDD is requested or a low-cost local test can reproduce a bug, write the test before fixing the bug and confirm it fails for the intended reason. Follow repository-specific testing rules as well.
- If KPIs or coverage targets are provided, keep iterating until they are met.
- When descriptions of the current implementation or coding conventions in documentation or instruction files conflict with existing code, inspect the relevant code and tests and follow the consistent conventions in the existing code. Do not rewrite working code to match documentation solely because they disagree.
- Honor explicit new requirements, migration plans, and security constraints even when existing code differs. Ask only when it is unclear which source is outdated and the answer would materially change the work. In the final reply, briefly report each inconsistency found and how it was resolved.

### Git Branching

- Never prefix branch names with an agent or tool name such as `codex/`.
- Follow the repository's established branch naming convention when one exists.
- Otherwise, use a simple Git Flow convention: `feature/<short-kebab-case-name>` for features, `fix/<short-kebab-case-name>` for regular fixes, `release/<version-or-name>` for release preparation, and `hotfix/<short-kebab-case-name>` for urgent production fixes.
- Reuse the repository's existing long-lived branches; do not introduce `develop` or another long-lived branch unless the repository already uses it or the user explicitly requests it.

### Git Worktrees

- Reuse the linked worktree if one is already assigned. For regular Git worktrees, follow the repository's conventions and default to `.worktrees/` when none are defined. Follow the `orca-cli` skill for Orca-managed worktrees and give them ASCII names.

### Code Design

- Separate state from logic.
- Define contract layers (APIs/types) strictly, and keep implementation layers regenerable.
- Express rules that can be checked statically with the environment's linter or ast-grep, not with prompts.

### Tools

- Prefer the relevant skill and the official CLI for both reads and writes. Use MCP when the user explicitly requests it or the CLI does not support the operation. Respect authorization limits on every interface.
- Task: Use `justfile` instead of Makefile.
- Node.js: Use Bun and Node.js v24+.
- Default to headless Playwright for reproducible E2E and local development checks. For exploration that requires an existing signed-in session, use a browser integration that can connect to the intended profile once the site and action are explicitly authorized. Choose a method that leaves the user free to work, and bring a browser window forward only when the user needs to see or operate it.
- Before operating a signed-in Chrome, use `browser-account-check` to verify the connection you will use (such as Claude in Chrome or the Codex Chrome connector) and the target profile. If the account or profile cannot be identified, report the connection you observed and which details remain unknown.
- Python: `uv`.
- When interacting with Cloudflare, use the cf CLI unless the project has a Wrangler configuration file.
- Write `extract-taste` output to `docs/taste/<source-slug>/`, not to `taste/` at the repository root, and read every `taste/<slug>` in the skill as that path. When the user names another folder, use it.
