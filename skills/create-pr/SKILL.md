---
name: create-pr
description: >-
  Create or update a PR from the current branch to main with a reviewer-first
  body that follows the repo's PR template, then hand off pending CI and review.
  Review threads go through skills/resolve-review-comments/SKILL.md; failing
  checks are fixed from logs and CI config.
---

Start with `git status --short`, `git branch --show-current`, the upstream (`git rev-parse --abbrev-ref @{upstream}`), and any existing PR (`gh pr view --json number,title,url`).

Set `CREATE_PR_SKILL_DIR` to the absolute directory containing the **loaded copy of this SKILL.md**. Run its scripts by absolute path, keeping the working directory in the target repository. Do not assume that the repository has `.agents/skills/`.

Resolve and read the template before writing the body:

```bash
bash "$CREATE_PR_SKILL_DIR/scripts/pr-template.sh"
bash "$CREATE_PR_SKILL_DIR/scripts/pr-lang.sh"
```

The template resolver returns the repository template when one exists, otherwise [assets/default-pr-template.md](assets/default-pr-template.md). There is no template-free path. Errors must remain visible: never use `2>/dev/null || echo none`. For multiple repository templates, select the applicable file with `--name <file.md>` and pass the same choice as `--template-name <file.md>` when creating or updating the PR.

All script names below refer to `$CREATE_PR_SKILL_DIR/scripts/`.

## 1. Review, commit, push

Review the change first: test coverage, silent failures, stale comments, new types, general quality. Fix what you find. Then `git diff`, load the [commit-style](../commit-style/SKILL.md) skill, commit per the user's instructions and the skill, and push (`git push -u origin HEAD` when there is no upstream).

## 2. Write the PR body for the reviewer

Read the whole PR, not the last commit: `git diff origin/main...` and `git log origin/main..`.

The reader has ten minutes and no context. Every sentence must save them time or it goes.

- **Language.** Write the title and body in the PR language above (default `en`). Template headings, code, and commands stay as they are. When the user asks to remember a language for a repo or org, run `pr-lang.sh --set <lang> [--for owner]`; it persists in the gitignored `pr-lang.local` (format: `pr-lang.local.example`).
- **Template first.** Use the body returned by `pr-template.sh` and keep every heading, in order, with no additions or drops. Replace each HTML comment with content or `N/A: <reason>`. Tick a checkbox only when it is true.
- **Default template.** Without a repository template the default is [Orca's PR template](https://github.com/stablyai/orca/blob/main/.github/pull_request_template.md), generalized; every section is required.
  - **What Changed:** before and after for users and callers, plus the mechanism changed. A before/after table beats a paragraph. Add a Mermaid diagram only when a flow across three or more components changes. When you include one, follow [diagram-contrast](../diagram-contrast/SKILL.md) so it reads in light and dark mode. Point the reviewer at the riskiest hunk and what to skip (generated, moved, renamed).
  - **Why:** the problem in one or two sentences, and why this approach beats the alternatives you weighed.
  - **Linked Issue:** `Fixes #N`, or `N/A`. Never leave a bare `Fixes #`.
  - **Visual Proof:** any visible change gets before/after. Capture them yourself when the app can run locally. Use the project's screenshot skill when available, or use Playwright. Otherwise leave `TODO(author)` and say so in the report.
  - **Testing:** each command you ran and its result, local, CI, and manual kept apart. Claim only what you ran.
  - **Performance:** at minimum finish `None, because ...` with a real reason.
  - **Risk:** what breaks for whom, then `**Level:** Low|Medium|High` and how to back it out.
  - **Notes:** the concerns this repo's reviewers always check (from its AGENTS.md, CLAUDE.md, or CONTRIBUTING), known gaps, and follow-ups; `None` if there are none.
  - **Checklist:** replace the placeholder with the repo's own check commands (for example `bun run check` or `make test`).
- Keep only what the reviewer needs to judge the change. No marketing tone, no diff narration.

Scripts check the template's headings and order; you check the contents against the actual diff.

Title: at most 72 characters, `${type}(${scope}): ${subject}` (or `${type}: ${subject}` without a scope) per the [commit-style](../commit-style/SKILL.md) skill. No emoji. With squash merges the title becomes the commit on the base branch.

## 3. Create or update the PR

Write the body to a temp file, then:

- **Existing PR:** `pr-body-update.sh --file <file>` (writes via GraphQL and verifies the result), then `pr-meta-sync.sh`.
- **New PR:** `gh-pr-create-with-meta.sh --base main --title "<title>" --body-file <file>`. It validates required template headings before creating a draft (`CREATE_PR_DRAFT=0` opts out). Always use this wrapper, never plain `gh pr create`, `--fill`, or an alternative API that skips validation and assignment.
- Creation and metadata sync always add `@me` (the authenticated GitHub user). `CREATE_PR_ASSIGNEES` in `pr-defaults.env` adds other assignees; leaving it empty cannot disable self-assignment. Labels still use `CREATE_PR_LABELS` / `CREATE_PR_NO_LABEL=1`; without an explicit label, one GitHub stock label is inferred from the branch prefix and must exist on the repo.
- The helpers read back the saved body and assignees. A verification failure is not success: fix the existing PR at the reported URL and rerun verification with `pr-verify.sh <pr-url> <body-file>`. Never retry creation for a PR that already exists. Report the selected template path and verified assignees.

## 4. Check CI once and hand off the wait

After pushing, run the CI handoff command from the PR's checkout:

```bash
bun "$CREATE_PR_SKILL_DIR/scripts/wait-ci.ts"
```

The command reads checks once, prints the PR URL and head, and tells you what to do next. In an Orca worker, report pending CI or review to the coordinator with `worker_done` and end the turn. The coordinator runs the same command with `--bot <name> --pr <url>` to register one `orca automations watch-pr` wake-up. It fires on the first CI result, review, comment, conflict, merge, or close, or at its 2-hour deadline, and answers in the chat that registered it. Add `--dispatch <id>` to route a needed fix back to the assigned worker. When checks are complete and only a review is pending, run `watch-pr` directly with the prompt in `orca skills get orca-cli --reference automations`.

When a repo lacks connector coverage, an interactive Claude Code session with task completion notifications can run the printed `gh pr checks <pr> --watch` command once with Bash's `run_in_background: true`. End the turn and resume on the notification. Other sessions report the snapshot and end. Report any pending review separately.

Read failed run logs with `gh run view <run-id> --log-failed`. Fix the cause, push, and run the handoff command for the new head. Resolve known conflicts against the base branch. Address new feedback with [resolve-review-comments](../resolve-review-comments/SKILL.md). If CI is green and the PR is a draft, mark it ready with `gh pr ready`.

Keep `gh` non-interactive; CI needs `GH_TOKEN` or `GITHUB_TOKEN`.

## 5. Merge and cleanup

Merge only after CI is green, the PR is approved, and the user confirms: `gh pr merge --merge --delete-branch`.

Then, if `[ "$(git rev-parse --git-common-dir)" != "$(git rev-parse --git-dir)" ]` (a worktree), ask whether to clean up. Prefer the `ExitWorktree` tool with `action: "remove"`. Without it, capture `MAIN_WORKTREE="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"` and `BRANCH="$(git branch --show-current)"` first, since the current directory disappears; then `git -C "$MAIN_WORKTREE" worktree remove <path>` and `git -C "$MAIN_WORKTREE" branch -d "$BRANCH"`. Escalate to `--force` or `-D` only when the user confirms discarding work, and keep using `git -C "$MAIN_WORKTREE"` because `cd` does not persist between tool calls. Not in a worktree: `git checkout main && git pull`.

## Report

PR URL, assignees and labels, CI state, review threads still needing the user, cleanup state. Ask the user when a step cannot be resolved.
