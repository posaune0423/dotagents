# Cloud Workerの設定と復旧

## 起動先を確認する

次の手順は既存の個人用サブスクリプション、公開GitHubの直接取得、承認済みのmanaged環境が対象です。対象ブランチとSHA、環境内のリポジトリとGitHub Appの範囲、追加使用量課金を使わない契約内の残り枠を公式の設定画面で確認します。環境内に秘密や不要なコネクターがないことも確認します。

- Codex CLI `0.180.0`は保存環境を`exec --cloud --env`で選びます。起動時のブランチを指定する独立したCLIフラグはありません。対象refが一致する環境を確認してください。[Codex CLIリリース](https://github.com/openai/codex/releases/tag/rust-v0.180.0) · [Cloud環境](https://learn.chatgpt.com/docs/environments/cloud-environments)
- Claude Code `2.1.358`は`--settings`で`remote.defaultEnvironmentId`を1回分だけ指定します。Anthropic管理環境の`env_...`を使います。公式の機能フラグ設定でローカルGitバンドルの転送を無効にします。Macで公開GitHubから浅いクローンを一時作成し、公式CLIをPTYで起動します。非対話実行はCLIが拒否します。個人用環境での新規作成は、PTYでの試行でもセッションIDを取得できず未確認です。[Claude Cloud](https://code.claude.com/docs/en/claude-code-on-the-web#start-a-cloud-session-from-your-terminal) · [環境の指定](https://code.claude.com/docs/en/settings-reference#remote-defaultenvironmentid) · [機能フラグ](https://code.claude.com/docs/en/env-vars#features-that-need-feature-flag-fetching)

既存の個人用CLI資格情報ディレクトリを指定し、ローカルでアカウントの照合値を取得します。Codexは公開app-serverの`account/read`、Claudeは`auth status --json`を使います。出力は照合用ハッシュとプラン名です。このコマンドはモデルを起動しません。[Codexアカウントの応答](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server/README.md#account-identity) · [Claude認証CLI](https://code.claude.com/docs/en/cli-reference)

```sh
bun --no-env-file skills/cloud-worker/scripts/dispatch.ts identity --provider codex --account-home "$PERSONAL_CODEX_HOME"
bun --no-env-file skills/cloud-worker/scripts/dispatch.ts identity --provider claude --account-home "$PERSONAL_CLAUDE_CONFIG_DIR"
```

Botの所有者は確認済みの組み合わせを`~/.config/dotagents/cloud-worker.json`に登録し、ファイルのモードを`0600`にします。`CLOUD_WORKER_CONFIG`で別ファイルを指定できます。承認期限は確認した利用枠の有効期間に合わせます。元のOrca項目の所有Bot IDは`orca bot item show <n> --json`の`.result.item.owner.botId`で確認します。`bot`には配布に使うスキルのスコープを指定します。照合値と設定はMac内に保持します。

```json
{
  "routes": [
    {
      "provider": "codex",
      "bot": "public",
      "botId": "<owning-orca-bot-id>",
      "repo": "owner/public-repo",
      "ref": "main",
      "environment": "<saved-codex-cloud-environment-id>",
      "accountHome": "/absolute/path/to/existing/personal-codex-home",
      "accountFingerprint": "<identity-output-fingerprint>",
      "scope": "personal-subscription",
      "github": "public-direct",
      "includedUsage": true,
      "verifiedUntil": "<expiry with UTC offset>"
    }
  ]
}
```

Claudeは`provider`を`claude`にし、そのアカウントの照合値・ディレクトリ・`env_...`を設定します。`public-direct`と`includedUsage`は所有者が確認した事実です。CLIにはプラン内残量や利用環境の設定を両社共通で照合するインターフェースがありません。設定・ログインの変更後は、次の起動前に確認し直します。

## スキルを固定する

`--with-skills`を指定すると、CLIは起動前に隣接する`skills/cloud-skills/resolve.ts`へ検証済みSHAを渡します。別ブランチの検証では、レビュー済みコミットをチェックアウトしたresolverの絶対パスを`CLOUD_WORKER_RESOLVER`に指定できます。resolverの終了コード、`<Git SHA>.<配布ハッシュ>`、配布候補名を照合し、公開GitHub上の指示だけを送ります。実行環境での認識には、同じSHAのスキルを起動前に配置し、プロバイダーのネイティブ一覧を確認する必要があります。resolverが見つからない場合や版が異なる場合、ジョブは`blocked`になります。

## 受領、再開、停止

`start`はMac上の子プロセスに引き渡して戻ります。状態は`~/.local/state/dotagents/cloud-worker/jobs.sqlite`に保持します。managed Cloudセッションの状態とIDは`status`と元の項目で確認できます。`orca bot work list`、`orca orchestration worker-list`、`orca agent list`にはOrca自身が管理するWorkerとセッションが表示されます。

プロンプト、環境変数、ログイン情報、ツール出力、CLIの生ログは保存対象外です。Codexの保存対象は確認済みHEADを含む最終JSONにある公開用の`result`だけです。よくある資格情報の形式は保存を拒否します。公開データのみを使用する作業と環境に限定してください。

| 状態                               | 次の操作                                                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `succeeded`                        | 完了状態、repo、SHAが一致し、対応する最終応答に`taskStatus: "succeeded"`がありました。                         |
| `refused`                          | 対象の最終応答が作業拒否を明示しました。                                                                       |
| `approval_required`                | 同じCloudセッションで承認内容を確認します。                                                                    |
| `quota_exceeded`                   | 既存の利用枠の回復を確認します。                                                                               |
| `blocked` / `failed`               | 登録、CLI、refの確認結果を読みます。Cloud確定失敗の場合は元セッションを確認します。                            |
| `result_unavailable`               | Claudeは起動受付済みです。公式CLIに終了状態と最終応答の取得が確認できていないため、同じCloud URLで確認します。 |
| `interrupted` / `timed_out`        | Cloudで処理が続いた可能性があります。元セッションを確認します。                                                |
| `unverified_result`                | 最終回答が不足、形式違い、repo/SHA不一致、または作業成否が未判定です。                                         |
| `cancelled` / `cancel_unconfirmed` | Mac上で起動前に停止したか、起動後に停止を要求しました。後者は元セッションでリモート停止を確認します。          |

起動後にMacが休止しても、同じジョブIDを再実行すると既存の状態が返ります。接続が切れたときは`resume --id <job>`でMac側の結果通知を確認します。リモートに再送は発生しません。Codexの元セッションを読み直すには、確認済みの個人用CLIで`codex resume --cloud <thread-uuid>`を使います。CodexのURLはCLI発行UUIDを使うWebリンクで、CLIが返すURLではありません。[Codexの復旧コマンド](https://github.com/openai/codex/releases/tag/rust-v0.174.0) · [CLI作成セッションのURLについての上流報告](https://github.com/openai/codex/issues/65731)

`cancel --id <job>`は、送信前なら起動を止めます。Codexの監視プロセスが生きていれば、接続中のCLIに割り込みを送ります。CLIが切れている場合やClaudeが受付で終了済みの場合は、元セッションの公式クライアントから停止します。`--timeout`はMac側の監視期限を秒で指定します。期限切れはリモート停止を保証しません。

元のBot・チャット・項目を再照合し、結果は項目へ1回だけ記録します。完了時は`orca agent send`が元のチャットへ別途1回だけ確認コマンドを送ります。確認コマンドにはMac上のスクリプトと状態ディレクトリの絶対パスが入り、Cloudの応答は入りません。Botのホームからも実行できます。Orcaから受領が判明しない通知は`unconfirmed`になり、自動で再投稿しません。Mac上の処理ごと終了した場合は、ジョブID、Cloud IDまたはURL、項目を先に確認します。

`outcome.collection`が`verified`なら、対象セッションの公開最終応答を回収できています。`outcome.taskStatus`はプロバイダーが構造化した作業の成否です。旧形式の自由文は作業未判定として保持します。`notification`は項目への記録、`wakeNotification`は元チャットの受領を示します。

## Claudeの結果を回収する

Claudeの公式CLIは起動・続行の受付を返します。`collect`は、`browser-workflow`と`browser-account-check`に従って事前に本人用と照合した既存のChrome接続を、`browse` CLIで使用します。Claudeルートに`"claudeBrowser": {"connection": "<approved-browse-id>", "window": 123}`を加え、接続IDとウィンドウを指定します。

同じCloud URLの現セッションが入力待ちで、直近の依頼と対応するアシスタント応答に一致キーがある場合だけ結果を回収します。表示や形式が変わった場合、承認が必要な場合、複数候補がある場合は`result_unavailable`に留まります。回収処理は1回で終了します。稼働中の場合は完了後に同じ`collect`を実行します。

```sh
bun --no-env-file skills/cloud-worker/scripts/dispatch.ts collect --id <job>
```

既存の承認済みセッションを回収する場合は、同じClaudeルートに`"existing": {"url": "<canonical-claude-session-url>", "resultKey": "<existing-public-result-marker>", "commit": "<approved-sha>"}`を追加します。`adopt`に`start`と同じジョブ、provider、repo、ref、commit、bot、itemを指定して記録し、`collect`で読み取ります。`adopt`はCloudへ送信しません。既存セッションが公式Defaultを使用している場合は、この読取専用ルートの`environment`に`default`を指定できます。

起動受付と結果回収は、元の項目にそれぞれ最大1回通知します。受付の書き込みが不明でも、回収結果は通知できます。

## ローカル検証と切り戻し

`bash skills/cloud-worker/tests/cloud-worker.test.sh`で型検査とCLIの試験を実行できます。試験のCLIと認証はfixtureで置き換え、契約枠を消費しません。この機能の取り消しはBotの呼び出しを止め、承認ファイルから該当ルートを外すことで行います。作成済みのCloudセッションはそれぞれの公式クライアントで扱います。
