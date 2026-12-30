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

このGraphQLクエリは1ページ分を表示する。`pageInfo.hasNextPage`が真なら`-f after=<endCursor>`を渡して次のページを取得する。thread内の残りのコメントは、`node(id: ...)`を`PullRequestReviewThread`としてコメントのカーソルを渡して取得する。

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

手順2を全ページで繰り返す。残ったIDが手順3で保留したthreadのIDと一致することを確認する。

### 7) CIを1回確認して待機を引き継ぐ

push後、`CREATE_PR_SKILL_DIR`に隣の`create-pr`スキルの絶対パスを設定し、手順1で決めたPRに対して[CIの引き継ぎコマンド](../create-pr/SKILL.md#4-check-ci-once-and-hand-off-the-wait)を実行する。

```bash
bun "$CREATE_PR_SKILL_DIR/scripts/wait-ci.ts" --pr "$PR"
```

CIやレビューの結果が未着なら、出力に従って引き継ぎ、ターンを終える。update-prから呼ばれた場合は、その手順側でこの確認を1回行う。
