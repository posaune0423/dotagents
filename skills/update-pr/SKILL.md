---
name: update-pr
description: Maintain an existing pull request by updating its body or metadata, handling CI or conflicts, or applying review fixes. Use resolve-review-comments for review threads.
---

# Update Pull Request

Start with `git status --short`, `git branch --show-current`, and `gh pr view --json number,title,url`.

Set `CREATE_PR_SKILL_DIR` to the absolute directory of the sibling `create-pr` skill (adjacent to the loaded copy of this `SKILL.md`), keeping the working directory in the target repository. Do not assume the repository has `.agents/skills/`.

## Phase 1: Identify the PR

Use `gh pr list --head "$(git branch --show-current)"` to find the PR, or `gh pr view <PR_NUMBER>` if given a number. Read `gh pr view <PR_NUMBER> --comments` and `gh pr diff <PR_NUMBER>` for context.

## Phase 2: Apply changes

Use [resolve-review-comments](../resolve-review-comments/SKILL.md) for review triage and resolution. For CI failures or conflicts go to Phase 3. Take only one CI snapshot for the updated head.

Load the [commit-style](../commit-style/SKILL.md) skill, commit fixes using Conventional Commits, and push:

```bash
git add -- <file1> <file2>  # only the files this fix changed
git commit -m "fix(<scope>): <brief description>"
git push
```

When the changes alter what the PR does, rewrite the body per `create-pr` step 2 (repository template, else its default) and save it with `bash "$CREATE_PR_SKILL_DIR/scripts/pr-body-update.sh" --file <file>`.

### Optional: reply or re-request review

If you need to reply to specific comments:

```bash
# Reply to a review comment
gh api repos/{owner}/{repo}/pulls/<PR_NUMBER>/comments/<COMMENT_ID>/replies \
  -f body="Done - updated the implementation as suggested"
```

```bash
# Re-request review from specific reviewers
gh pr edit <PR_NUMBER> --add-reviewer <username>
```

### Optional: keep assignees/labels in sync with create-pr defaults

After pushing, if the PR should match `$CREATE_PR_SKILL_DIR/pr-defaults.env`:

```bash
bash "$CREATE_PR_SKILL_DIR/scripts/pr-meta-sync.sh"
```

## Phase 3: Check CI once and hand off the wait

Resolve known conflicts against the base branch. Diagnose reported CI failures using the logs and CI config. Push fixes and follow [create-pr's CI check and handoff](../create-pr/SKILL.md#4-check-ci-once-and-hand-off-the-wait) once for that head. On a review event, return to Phase 2.

## Phase 4: Merge and cleanup (if the user wants to merge)

Merge only after CI is green, the PR is approved, and the user confirms:

```bash
gh pr merge --merge --delete-branch
```

After a successful merge, check if we're in a git worktree:

- Run: `[ "$(git rev-parse --git-common-dir)" != "$(git rev-parse --git-dir)" ]`
- **If in a worktree**: Ask the user if they want to clean up the worktree. If yes:
  1. In Claude Code, use the `ExitWorktree` tool with `action: "remove"`. It removes the worktree and returns the session to the main checkout, so no path bookkeeping is needed.
  2. Without that tool, capture the main worktree and branch first, because the current directory stops existing once the worktree is deleted: `MAIN_WORKTREE="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"` and `BRANCH="$(git branch --show-current)"`. Then run `git -C "$MAIN_WORKTREE" worktree remove <worktree-path>` followed by `git -C "$MAIN_WORKTREE" branch -d "$BRANCH"`. Both already refuse to discard work: `remove` stops on a dirty worktree and `branch -d` on an unmerged branch. Escalate to `--force` or `-D` only when the user confirms discarding it.
  3. Run every later command against the captured path (`git -C "$MAIN_WORKTREE" ...`); a shell `cd` does not persist between tool calls.
- **If not in a worktree**: Switch back to main with `git checkout main && git pull`

## Squashing commits (if requested)

Do not run `git rebase -i`, because an agent cannot drive an interactive editor. Confirm with the user before rewriting published history, verify the index and working tree are clean first (stop if either has changes so unrelated staged edits are not folded into the squashed commit), then squash non-interactively against the merge-base:

```bash
test -z "$(git status --porcelain)"
git fetch origin main
git reset --soft "$(git merge-base HEAD origin/main)"
git commit -m "<type>(<scope>): <subject>"
git push --force-with-lease
```

## Completion

Report to the user:

- PR URL
- CI status (passed / failing / pending) and who owns any outstanding wait
- Assignees and labels if you ran `pr-meta-sync.sh`
- Any unresolved review comments that need user attention
- Cleanup status (worktree removed or branch switched) if you merged

If any step fails in a way you cannot resolve, ask the user for help.
