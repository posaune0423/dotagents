---
name: resolve-review-comments
description: Use when asked to address PR review comments. Collect threads, make minimal fixes, resolve addressed threads, and verify CI.
---

# Resolve Review Comments

Use `gh` with the target repository. If the default branch matters, confirm it with `gh repo view`. Keep any explicit PR number. Otherwise read the PR for the current branch. Reestablish `OWNER`, `NAME`, and `PR` when shell tool calls do not share variables.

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

The query shows one page. If `pageInfo.hasNextPage`, rerun with `-f after=<endCursor>`. To read remaining comments on a thread, query `node(id: ...)` as `PullRequestReviewThread` with the comment cursor.

```bash
gh api graphql -f query='
query($owner:String!,$name:String!,$number:Int!,$after:String){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      reviewThreads(first:100,after:$after){
        pageInfo{hasNextPage endCursor}
        nodes{
          id
          isResolved
          isOutdated
          comments(first:10){
            pageInfo{hasNextPage endCursor}
            nodes{author{login} bodyText createdAt}
          }
        }
      }
    }
  }
}' -F owner="$OWNER" -F name="$NAME" -F number="$PR" \
--jq '.data.repository.pullRequest.reviewThreads
  | {pageInfo, unresolved:[.nodes[]
    | select(.isResolved==false)
    | {id,isOutdated,authors:(.comments.nodes|map(.author.login)|unique),
       commentPageInfo:.comments.pageInfo,snippet:(.comments.nodes[0].bodyText|tostring|.[0:140])}]}'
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

Repeat step 2 across all pages. The remaining thread IDs must match the threads you deferred in step 3.

### 7) Check CI once and hand off the wait

After pushing, set `CREATE_PR_SKILL_DIR` to the absolute path of the sibling `create-pr` skill and run its [CI handoff command](../create-pr/SKILL.md#4-check-ci-once-and-hand-off-the-wait) for the PR chosen in step 1:

```bash
bun "$CREATE_PR_SKILL_DIR/scripts/wait-ci.ts" --pr "$PR"
```

Follow its handoff and end the turn if checks or review are pending. If called from update-pr, let that workflow do this step once.
