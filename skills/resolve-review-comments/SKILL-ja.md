---
name: resolve-review-comments
description: Collects PR review comments and unresolved threads, applies minimal fixes, resolves addressed review threads, and verifies CI is green. Use when the user says "review comment", "レビューコメント", "resolve", or asks to respond to PR review feedback.
---

# Resolve Review Comments

## 目的

- PR の **レビューコメント/スレッドを回収**し、対応できるものを最小修正で直す
- 対応済みの**Review threadをResolve**し、未解決はユーザーに確認する保留分だけにする
- 変更後に **CI が green** であることを確認する

## 前提

- `gh` CLI が利用できる
- 対象の PR が分かっている（現在の branch の PR なら下の手順 1 で番号を取れる）
- このリポジトリのデフォルトブランチが `main` とは限らない（`gh repo view` で確認する）

## 手順

shell の変数は別々の tool 呼び出しの間では引き継がれない。後の block を新しい呼び出しで実行するときは、手順 1 で決めた `OWNER`・`NAME`・`PR` を block の先頭で設定し直す。ユーザーが指定した PR 番号は、現在の branch の PR を読み直して上書きしない。

### 1) PR のコメントとレビュー本文を回収する

```bash
PR="$(gh pr view --json number --jq .number)"  # 別の PR なら番号を直接入れる
REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
OWNER="${REPO%/*}"
NAME="${REPO#*/}"
gh pr view "$PR" --json url,title,comments,reviews --jq '{url,title,commentsCount:(.comments|length),reviewsCount:(.reviews|length)}'
gh pr view "$PR" --comments
```

### 2) 未解決の Review thread を列挙する（GraphQL）

手順 1 で決めた `OWNER`・`NAME`・`PR` をそのまま使う。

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

### 3) 対応方針（最小修正）

- **即対応する**: 明確なバグ、typo、設定の矛盾、テスト追加で仕様固定できるもの
- **保留する**: 設計判断が必要、要件が不明、影響範囲が大きい（ユーザーに確認が必要）

対応したら、そのリポジトリ自身の検証（`justfile`、`package.json` の scripts、CI の workflow にあるもの）を、CI と同じフラグや環境変数で回す。

### 4) 対応内容を PR にコメントする（任意だが推奨）

```bash
gh pr comment "$PR" --body '対応しました: <要点を箇条書き> / 関連コミット: <短い SHA>'
```

### 5) 対応済み thread を Resolve する

Resolve は thread 単位で行う。未解決一覧の `id` をそのまま使う。

```bash
THREAD_ID='PRRT_xxx'
gh api graphql -f query='mutation($thread:ID!){
  resolveReviewThread(input:{threadId:$thread}){ thread{id isResolved} }
}' -F thread="$THREAD_ID" --jq '.data.resolveReviewThread.thread'
```

複数ある場合は、上を繰り返す（またはシェルで連結して順番に実行する）。

### 6) 未解決threadが保留分だけになったことを確認する

件数が、手順3でユーザーに確認するため保留したthreadの数と一致すること。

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

### 7) CI を確認する

```bash
gh pr checks "$PR"
gh pr checks "$PR" --watch --interval 25
```

## 注意点

- `gh pr view --comments` は PR の issue comments を表示する。**review threads の resolve は GraphQL** で行う。
- `reviewThreads(first:100)` で足りない場合は pagination 対応が必要（通常は 100 で足りる前提）。
- 失敗ログが必要な場合は `gh run view <run-id> --log-failed` を使い、根本原因を最小修正で潰す。
