---
name: heavy-job-queue
description: Queue local builds, test suites, browser runs, and exclusive measurements on a shared host. Use when adding a heavy task recipe or running a heavy command without one.
---

# 重いコマンドを投入する

既存のタスクレシピを実行する。レシピがない場合は、OrcaのClaudeまたはCodex workerから`heavy-job submit`で投入できる。IDが返ったらターンを終了し、同じworkerで結果を受け取る。

```sh
heavy-job submit --class light -- cargo test
heavy-job submit --class browser --resource port:5180 -- bun run test:e2e
heavy-job submit --class measurement -- bash scripts/measure.sh
```

終了コードをその場で必要とする呼び出し元では`heavy-job run -- <command>`を使う。投入済みIDは`heavy-job status <id>`、`heavy-job log <id>`、`heavy-job cancel <id>`で確認、操作できる。

[PATH設定、タスクレシピへの組み込み、切り替え手順](references/rollout.md)
