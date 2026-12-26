---
name: local-job-queue
description: ローカルのジョブをCPUとメモリの空きに合わせて順番に実行し、結果を通知する。CPUやメモリを多く使う処理(ビルド、テスト、ブラウザ実行)や排他的な測定を共有ホストで動かすときに使う。
---

# ローカルジョブを順番に実行する

既存のタスクレシピを実行する。レシピがない場合は、OrcaのClaudeまたはCodex workerから`local-job-queue submit`で投入できる。IDが返ったらターンを終了し、同じworkerで結果を受け取る。

```sh
local-job-queue submit --class light -- cargo test
local-job-queue submit --class browser --resource port:5180 -- bun run test:e2e
local-job-queue submit --class measurement -- bash scripts/measure.sh
```

60秒以内に終わる処理は`--timeout 60`を付けると、待機中の長いジョブより先に始まる。

Macが電池で動いている間は、残り30%未満でジョブを1件ずつ始め、10%未満では新しく始めない(`status`の`heldFor`が`battery`)。電源をつなぐと自動で再開する。

終了コードをその場で必要とする呼び出し元では`local-job-queue run -- <command>`を使う。投入済みIDは`local-job-queue status <id>`、`local-job-queue log <id>`、`local-job-queue cancel <id>`で確認、操作できる。

[PATH設定、タスクレシピへの組み込み、切り替え手順](references/rollout.md)
