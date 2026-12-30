---
name: resolve-review-comments
description: Use when asked to address PR review comments. Collect threads, make minimal fixes, resolve addressed threads, and verify CI.
---

# Resolve Review Comments

対象repoで`gh`を使う。既定ブランチが必要なら`gh repo view`で確認する。指定されたPR番号を優先し、指定がなければ現在のbranchのPRを使う。シェルの呼び出し間で変数が引き継がれないときは`OWNER`、`NAME`、`PR`を再設定する。

### 1) PRのコメントとレビュー本文を回収する

```bash
PR="$(gh pr view --json number --jq .number)"  # 別の PR なら番号を直接入れる
REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
OWNER="${REPO%/*}"
NAME="${REPO#*/}"
gh pr view "$PR" --json url,title,comments,reviews --jq '{url,title,commentsCount:(.comments|length),reviewsCount:(.reviews|length)}'
gh pr view "$PR" --comments
```

### 2) 未解決のReview threadを列挙する(GraphQL)

threadはGraphQLで取得する。threadやコメントが1ページに収まらなければ、`pageInfo`とカーソルで続きを取得する。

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

### 3) 対応方針(最小修正)

- **即対応する**: 明確なバグ、typo、設定の矛盾、テスト追加で仕様固定できるもの
- **保留する**: 設計判断が必要、要件が不明、影響範囲が大きい(ユーザーに確認が必要)

対応したら、そのリポジトリ自身の検証(`justfile`、`package.json`のscripts、CIのworkflowにあるもの)を、CIと同じフラグや環境変数で回す。

### 4) 対応内容をPRにコメントする(任意だが推奨)

```bash
gh pr comment "$PR" --body '対応しました: <要点を箇条書き> / 関連コミット: <短い SHA>'
```

### 5) 対応済みthreadをResolveする

Resolveはthread単位で行う。未解決一覧の`id`をそのまま使う。

```bash
THREAD_ID='PRRT_xxx'
gh api graphql -f query='mutation($thread:ID!){
  resolveReviewThread(input:{threadId:$thread}){ thread{id isResolved} }
}' -F thread="$THREAD_ID" --jq '.data.resolveReviewThread.thread'
```

複数ある場合は、上を繰り返す(またはシェルで連結して順番に実行する)。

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

### 7) CIを1回確認して待機を引き継ぐ

push後、`CREATE_PR_SKILL_DIR`に隣の`create-pr`スキルの絶対パスを設定し、手順1で決めたPRに対して[CIの引き継ぎコマンド](../create-pr/SKILL.md#4-check-ci-once-and-hand-off-the-wait)を実行する。

```bash
bun "$CREATE_PR_SKILL_DIR/scripts/wait-ci.ts" --pr "$PR"
```

CIやレビューの結果が未着なら、出力に従って引き継ぎ、ターンを終える。update-prから呼ばれた場合は、その手順側でこの確認を1回行う。

## 注意点

- `gh pr view --comments`はPRのissue commentsを表示する。**review threadsのresolveはGraphQL**で行う。
- `reviewThreads(first:100)`で足りない場合はpagination対応が必要(通常は100で足りる前提)。
- 失敗ログが必要な場合は`gh run view <run-id> --log-failed`を使い、根本原因を最小修正で潰す。
