---
name: resolve-review-comments
description: Collects PR review comments and unresolved threads, applies minimal fixes, resolves addressed review threads, and verifies CI is green. Use when the user says "review comment", "レビューコメント", "resolve", or asks to respond to PR review feedback.
---

# Resolve Review Comments

## Goals

- **Gather** PR **review comments/threads** and fix what you can with minimal changes
- **Resolve** review threads that have been addressed so that only threads deferred to the user stay open
- Confirm **CI is green** after your changes

## Prerequisites

- The `gh` CLI is available
- You know which PR to work on (step 1 reads the number for the current branch's PR)
- This repository’s default branch may not be `main` (confirm with `gh repo view`)

## Workflow

Shell variables do not carry over between separate tool calls. When a later block runs in a new call, set `OWNER`, `NAME`, and `PR` at its top to the values chosen in step 1; keep a PR number the user gave instead of reading the current branch's PR again.

### 1) Collect PR comments and review bodies

```bash
PR="$(gh pr view --json number --jq .number)"  # for another PR, set the number directly
REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
OWNER="${REPO%/*}"
NAME="${REPO#*/}"
gh pr view "$PR" --json url,title,comments,reviews --jq '{url,title,commentsCount:(.comments|length),reviewsCount:(.reviews|length)}'
gh pr view "$PR" --comments
```

### 2) List unresolved review threads (GraphQL)

Reuse the `OWNER`, `NAME`, and `PR` set in step 1.

```bash
gh api graphql -f query='
query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      reviewThreads(first:100){
        nodes{
          id
          isResolved
          isOutdated
          comments(first:10){nodes{author{login} bodyText createdAt}}
        }
      }
    }
  }
}' -F owner="$OWNER" -F name="$NAME" -F number="$PR" \
--jq '.data.repository.pullRequest.reviewThreads.nodes[]
  | select(.isResolved==false)
  | {id,isOutdated,authors:(.comments.nodes|map(.author.login)|unique),snippet:(.comments.nodes[0].bodyText|tostring|.[0:140])}'
```

### 3) How to respond (minimal fixes)

- **Fix now**: Clear bugs, typos, inconsistent config, things you can lock down with tests
- **Defer**: Design decisions, unclear requirements, large blast radius (needs user confirmation)

After fixing, run the repository's own checks (from its `justfile`, `package.json` scripts, or CI workflow) with the same flags and environment variables CI uses.

### 4) Post a summary comment on the PR (optional but recommended)

```bash
gh pr comment "$PR" --body 'Addressed: <bullet summary> / Related commits: <short SHA>'
```

### 5) Resolve threads that are done

Resolve is per thread. Use the `id` from the unresolved list as-is.

```bash
THREAD_ID='PRRT_xxx'
gh api graphql -f query='mutation($thread:ID!){
  resolveReviewThread(input:{threadId:$thread}){ thread{id isResolved} }
}' -F thread="$THREAD_ID" --jq '.data.resolveReviewThread.thread'
```

If there are several, repeat the above (or loop in the shell).

### 6) Confirm that only deferred threads remain

The count must equal the number of threads you deferred to the user in step 3.

```bash
gh api graphql -f query='
query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      reviewThreads(first:100){ nodes{ isResolved } }
    }
  }
}' -F owner="$OWNER" -F name="$NAME" -F number="$PR" \
--jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved==false)] | length'
```

### 7) Check CI once and hand off the wait

After pushing, set `CREATE_PR_SKILL_DIR` to the absolute path of the sibling `create-pr` skill and run its [CI handoff command](../create-pr/SKILL.md#4-check-ci-once-and-hand-off-the-wait) for the PR chosen in step 1:

```bash
bun "$CREATE_PR_SKILL_DIR/scripts/wait-ci.ts" --pr "$PR"
```

Follow its handoff and end the turn if checks or review are pending. If called from update-pr, let that workflow do this step once.

## Notes

- `gh pr view --comments` shows PR issue comments. **Resolving review threads uses GraphQL**.
- If `reviewThreads(first:100)` is not enough, you need pagination (100 is usually enough).
- For failure logs use `gh run view <run-id> --log-failed`, then fix the root cause with minimal changes.
