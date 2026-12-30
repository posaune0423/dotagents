---
name: create-pr
description: Open a pull request or prepare its body from the current branch using the repository template. Use update-pr for CI or metadata, and resolve-review-comments for review threads.
---

Check the current branch, upstream, and existing PR with `git branch --show-current`, `git rev-parse --abbrev-ref @{upstream}`, and `gh pr view --json number,title,url`. Run `git status --short` before editing or staging.

Set `CREATE_PR_SKILL_DIR` to the absolute directory containing the **loaded copy of this SKILL.md**. Run its scripts by absolute path, keeping the working directory in the target repository. Do not assume that the repository has `.agents/skills/`.

Resolve and read the template before writing the body:

```bash
bash "$CREATE_PR_SKILL_DIR/scripts/pr-template.sh"
bash "$CREATE_PR_SKILL_DIR/scripts/pr-lang.sh"
```

Use the repository template or [default template](assets/default-pr-template.md) returned by the resolver. Fix template errors before proceeding. If multiple templates exist, select one with `--name <file.md>` and pass the same choice as `--template-name <file.md>` to the create or update helper.

All helper paths below are relative to `$CREATE_PR_SKILL_DIR/scripts/`.

## 1. Review, commit, push

Inspect `git diff` for behavior, coverage, silent failures, stale comments, and new types. Fix issues and run the repository checks. Follow [commit-style](../commit-style/SKILL.md) and push (`git push -u origin HEAD` on a branch without upstream).

## 2. Write the PR body for the reviewer

Review `git diff origin/main...` and `git log origin/main..`. Use the language reported by `pr-lang.sh` (default `en`). If asked to remember a language, run `pr-lang.sh --set <lang> [--for owner]` to update the gitignored `pr-lang.local`.

Keep every template heading in order and preserve code and commands. Replace each placeholder with evidence or a reason it does not apply. Tick only completed items. Under the default template:

- Describe user-facing behavior before and after, how it changed, and why. Point to the riskiest part and mark generated, moved, or renamed content. For a flow change across three or more components, include a Mermaid diagram and follow [diagram-contrast](../diagram-contrast/SKILL.md).
- Link an issue with `Fixes #N` or write `N/A`. For visible changes capture comparable before/after proof via the repository screenshot skill or Playwright. Mark unavailable proof `TODO(author)` and report the gap.
- List actual local, CI, and manual results separately. For performance without an impact, give the reason. State risk level, affected users, failure mode, and rollback. Note reviewer concerns from repo instructions, known gaps, and follow-ups. Use the repository check commands in the checklist.

Title: at most 72 characters, `${type}(${scope}): ${subject}` (or `${type}: ${subject}` without a scope) per the [commit-style](../commit-style/SKILL.md) skill. No emoji. With squash merges the title becomes the commit on the base branch.

## 3. Create or update the PR

Write the body to a temp file, then:

- **Existing PR:** `pr-body-update.sh --file <file>` (writes via GraphQL and verifies the result), then `pr-meta-sync.sh`.
- **New PR:** `gh-pr-create-with-meta.sh --base main --title "<title>" --body-file <file>`. Use this wrapper for template validation and assignment. It creates drafts by default. Use `CREATE_PR_DRAFT=0` when opening ready for review.
- Creation and metadata sync always add `@me` (the authenticated GitHub user). `CREATE_PR_ASSIGNEES` in `pr-defaults.env` adds other assignees; leaving it empty cannot disable self-assignment. Labels still use `CREATE_PR_LABELS` / `CREATE_PR_NO_LABEL=1`; without an explicit label, one GitHub stock label is inferred from the branch prefix and must exist on the repo.
- The helpers read back the saved body and assignees. A verification failure is not success: fix the existing PR at the reported URL and rerun verification with `pr-verify.sh <pr-url> <body-file>`. Never retry creation for a PR that already exists. Report the selected template path and verified assignees.

## 4. Check CI once and hand off the wait

After pushing, run the CI handoff command from the PR's checkout:

```bash
bun "$CREATE_PR_SKILL_DIR/scripts/wait-ci.ts"
```

It prints the URL, head, and one CI snapshot. For pending CI or review, report the snapshot. The Orca coordinator can register a single wake-up with the same command plus `--bot <name> --pr <url>` and `--dispatch <id>` when fixes should return to a worker. This wakes on a CI or PR event or at the 2-hour deadline. If only review is pending, use `watch-pr` per `orca skills get orca-cli --reference automations`.

Without connector coverage, Claude Code can use the printed `gh pr checks <pr> --watch` as a background call with completion notifications, then end the turn. Otherwise report the snapshot and any outstanding review wait separately.

Diagnose failures with `gh run view <run-id> --log-failed` and CI config. Fix failures and known conflicts, push, and check the new head. Use [resolve-review-comments](../resolve-review-comments/SKILL.md) for review feedback. Once CI is green, run `gh pr ready` if the PR is still a draft. Keep `gh` non-interactive with `GH_TOKEN` or `GITHUB_TOKEN` in CI.

## 5. Merge and cleanup

Merge only after CI is green, the PR is approved, and the user confirms: `gh pr merge --merge --delete-branch`.

Then, if `[ "$(git rev-parse --git-common-dir)" != "$(git rev-parse --git-dir)" ]` (a worktree), ask whether to clean up. Prefer the `ExitWorktree` tool with `action: "remove"`. Without it, capture `MAIN_WORKTREE="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"` and `BRANCH="$(git branch --show-current)"` first, since the current directory disappears; then `git -C "$MAIN_WORKTREE" worktree remove <path>` and `git -C "$MAIN_WORKTREE" branch -d "$BRANCH"`. Escalate to `--force` or `-D` only when the user confirms discarding work, and keep using `git -C "$MAIN_WORKTREE"` because `cd` does not persist between tool calls. Not in a worktree: `git checkout main && git pull`.

## Report

PR URL, assignees and labels, CI state, review threads still needing the user, cleanup state. Ask the user when a step cannot be resolved.
