# Cloud Workerの設定と復旧

## 未マージ時と通常運用

PR #152と[配布PR #151](https://github.com/posaune0423/dotagents/pull/151)が未マージの間は、#152の検証用checkoutにある`bots/skills/cloud-worker/scripts/dispatch.ts`を絶対パスで起動します。配布の検証には、承認済み[#151の06b316ef](https://github.com/posaune0423/dotagents/tree/06b316efa021aed9dc43bed5fdf215600e186f81/skills/cloud-skills)から取得した`resolve.ts`の絶対パスを`CLOUD_WORKER_RESOLVER`に指定します。旧通知に以前のスクリプトパスがある場合は、コマンドのパスをこの入口に替え、旧通知にある`CLOUD_WORKER_STATE`とジョブIDを引き継いで`status`で読み取ります。

両方がマージされた後は、所有者が維持するdotagentsのメインcheckoutから、選んだBotだけにスキルをリンクします。ローカル専用のマニフェストをBotの管理領域に置きます。

```json
{ "version": 1, "bots": [{ "id": "<owning-orca-bot-id>", "skills": [{ "name": "cloud-worker" }] }] }
```

```sh
just plan-bot-skills --bot "$ORCA_BOT_ID" --manifest "$BOT_SKILLS_MANIFEST"
just link-bot-skills --bot "$ORCA_BOT_ID" --manifest "$BOT_SKILLS_MANIFEST"
just verify-bot-skills --bot "$ORCA_BOT_ID" --manifest "$BOT_SKILLS_MANIFEST"
```

Botホームでは`bun --no-env-file skills/cloud-worker/scripts/dispatch.ts`を入口にします。通知の確認コマンドはメインcheckoutの絶対パスを使います。承認は`~/.config/dotagents/cloud-worker.json`、状態は`~/.local/state/dotagents/cloud-worker/`に保持し、作業Workerや一時cloneの寿命に依存しません。試行用DBを捨てると過去の起動・通知の記録も失われるため、旧ジョブの再送判断に流用しません。

## 起動先を確認する

次の手順は既存の個人用サブスクリプション、公開GitHubの直接取得、承認済みのmanaged環境が対象です。対象ブランチとSHA、環境内のリポジトリとGitHub Appの範囲、追加使用量課金を使わない契約内の残り枠を公式の設定画面で確認します。環境内に秘密や不要なコネクターがないことも確認します。

- Codex CLI `0.180.0`は保存環境を`exec --cloud --env`で選びます。起動時のブランチを指定する独立したCLIフラグはありません。対象refが一致する環境を確認してください。[Codex CLIリリース](https://github.com/openai/codex/releases/tag/rust-v0.180.0) · [Cloud環境](https://learn.chatgpt.com/docs/environments/cloud-environments)
  承認ルートの`environment`には選んだ保存環境のID全体を指定します。IDが`<workspace-id>~asenvcfg_...`なら`~`より前も含めます。短い`asenvcfg_...`は環境の正式IDがその形の場合に使います。`plan`はCLIに保存されているアカウントと公開refを照合します。保存環境の受付は`start`時にCLIが報告します。[Codexの保存環境IDのテスト](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/cloud-client/src/client_tests.rs#L430-L493)
- Claude Code `2.1.358`は`--settings`で`remote.defaultEnvironmentId`を1回分だけ指定します。Anthropic管理環境の`env_...`を使います。公式の機能フラグ設定でローカルGitバンドルの転送を無効にし、公式CLIを入力なしのPTYで起動します。非TTYの試行はCLIが拒否し、旧PTYの試行はタイムアウトでIDを取得できませんでした。現行のID保存はfixtureで確認済みです。[Claude Cloud](https://code.claude.com/docs/en/claude-code-on-the-web#start-a-cloud-session-from-your-terminal) · [環境の指定](https://code.claude.com/docs/en/settings-reference#remote-defaultenvironmentid) · [機能フラグ](https://code.claude.com/docs/en/env-vars#features-that-need-feature-flag-fetching)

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

通常のClaude起動では、既に使用を承認した専用の公開GitHub checkoutがあれば、その絶対パスをルートの`claudeCheckout`に設定します。CLIはorigin、ブランチ、HEAD、未追跡と無視ファイルを含む作業ツリーの状態を起動直前に照合します。パスを指定しない場合は公開GitHubから一時cloneを作ります。CLIがフォルダの信頼確認を表示したら`approval_required`で終了し、承認や入力は自動で行いません。既存の承認済みパスと環境で新規Cloud IDが表示されることが本番確認の残条件です。[Claudeのワークスペース信頼](https://code.claude.com/docs/en/hooks#hook-security)

Botホームで`start`と同じ引数を`plan`に渡すと、アカウント、項目、公開ref、配布版、自動回収の設定を確認できます。`plan`はジョブの作成、Cloud送信、通知を行いません。

```sh
bun --no-env-file skills/cloud-worker/scripts/dispatch.ts plan \
  --id check-release --provider codex --bot public --item "$ORCA_ITEM" \
  --repo posaune0423/dotagents --ref "$APPROVED_REF" --commit "$APPROVED_SHA" --with-skills
```

## スキルを固定する

`--with-skills`を指定すると、CLIは起動前に隣接する`skills/cloud-skills/resolve.ts`へ検証済みSHAを渡します。別ブランチの検証では、レビュー済みコミットをチェックアウトしたresolverの絶対パスを`CLOUD_WORKER_RESOLVER`に指定できます。resolverの終了コード、`<Git SHA>.<配布ハッシュ>`、配布候補名を照合し、公開GitHub上の指示だけを送ります。実行環境での認識には、同じSHAのスキルを起動前に配置し、プロバイダーのネイティブ一覧を確認する必要があります。resolverが見つからない場合や版が異なる場合、ジョブは`blocked`になります。

06b316efの共通7件は`cloud-skill-probe`、`diagram-contrast`、`grilling`、`json-canvas`、`mermaid-er-diagram`、`obsidian-bases`、`obsidian-markdown`です。`topic-chat`と`cloud-worker`はMacのBot用です。pstack-orcaは121件を静的に棚卸し済みで、Cloud配布は0件です。既存Bot側でのpstack-orca利用と、Cloudプロバイダーでの認識は別に確認します。[配布カタログとpstack-orcaの棚卸し](https://github.com/posaune0423/dotagents/tree/06b316efa021aed9dc43bed5fdf215600e186f81/skills/cloud-skills)

### 更新と切り戻し

1. 対象ブランチの`git ls-remote --exit-code --refs https://github.com/posaune0423/dotagents.git "refs/heads/$APPROVED_REF"`で新SHAを特定します。旧版の公開refと配布ハッシュを控えます。
2. 同じ承認済み環境で新SHAが最初にcheckoutされることを確認し、Botホームから両providerの`plan --with-skills`を各1回実行します。`skills.revision`のSHAとハッシュ、名前を照合します。追跡済み配置の検証は承認済みSHAのcheckoutで[配布PRの`--verify-native --expect`手順](https://github.com/posaune0423/dotagents/blob/06b316efa021aed9dc43bed5fdf215600e186f81/skills/cloud-skills/README.md#最初の検出に間に合わせる)を使います。
3. 次回の`start`には新しいジョブIDと新SHAを使います。進行中のジョブの版はDBに固定されています。切り戻すときは保持した旧公開refとSHAに対する承認を使い、旧ハッシュの`plan`を通してから別ジョブとして起動します。起動時に対象refを選べない環境では、起動後のcheckoutを初回認識の証拠にしません。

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
| `launch_unconfirmed`               | 起動受付IDが取得できませんでした。サービスでの作成有無を確認できるまで再送を保留します。                       |
| `unverified_result`                | 最終回答が不足、形式違い、repo/SHA不一致、または作業成否が未判定です。                                         |
| `cancelled` / `cancel_unconfirmed` | Mac上で起動前に停止したか、起動後に停止を要求しました。後者は元セッションでリモート停止を確認します。          |

起動後にMacが休止しても、同じジョブIDを再実行すると既存の状態が返ります。接続が切れたときは`resume --id <job>`でMac側の結果通知を確認します。リモートに再送は発生しません。Codexの元セッションを読み直すには、確認済みの個人用CLIで`codex resume --cloud <thread-uuid>`を使います。CodexのURLはCLI発行UUIDを使うWebリンクで、CLIが返すURLではありません。[Codexの復旧コマンド](https://github.com/openai/codex/releases/tag/rust-v0.174.0) · [CLI作成セッションのURLについての上流報告](https://github.com/openai/codex/issues/65731)

Claudeの`launch_unconfirmed`では、`cli_exited_without_receipt`はCLIが受付IDを表示せず終了した場合、`receipt_wait_deadline_elapsed`はMacが受付待ちの期限に達してCLIを停止した場合に記録します。受付待ちは最大60秒で、ジョブ期限が先ならそこで終了します。どちらもCloud側の受付は未確認です。診断には固定のコードを使い、端末の生出力は保存しません。

`cancel --id <job>`は、送信前なら起動を止めます。Codexの監視プロセスが生きていれば、接続中のCLIに割り込みを送ります。CLIが切れている場合やClaudeが受付で終了済みの場合は、元セッションの公式クライアントから停止します。`--timeout`はMac側の監視期限を秒で指定します。期限切れはリモート停止を保証しません。

元のBot・チャット・項目を再照合し、結果は項目へ1回だけ記録します。完了時は`orca agent send`が元のチャットへ別途1回だけ確認コマンドを送ります。確認コマンドにはMac上のスクリプトと状態ディレクトリの絶対パスが入り、Cloudの応答は入りません。Botのホームからも実行できます。Orcaから受領が判明しない通知は`unconfirmed`になり、自動で再投稿しません。Mac上の処理ごと終了した場合は、ジョブID、Cloud IDまたはURL、項目を先に確認します。

`outcome.collection`が`verified`なら、対象セッションの公開最終応答を回収できています。`outcome.taskStatus`はプロバイダーが構造化した作業の成否です。旧形式の自由文は作業未判定として保持します。`notification`は項目への記録、`wakeNotification`は元チャットの受領を示します。

## Claudeの結果を回収する

Claudeの公式CLIが出す受付IDはPTYから読み取り、CLI終了前にDBへ保存します。`browser-workflow`と`browser-account-check`に従い本人用と照合したChrome接続を、Claudeルートの`"claudeBrowser": {"connection": "<approved-browse-id>", "window": 123}`で承認します。`start`後のMacプロセスが期限まで同じURLを`browse` CLIで確認し、完了時に元の項目とチャットへ通知します。

同じCloud URLの現在のセッションで、直近の依頼に対応する表示済みのアシスタント応答に一致キーがあり、完了を確認できた場合だけ結果を回収します。サイドバーのタイトルが省略表示され入力待ちの表示がない場合は、配信終了マーカー、結果に対応する応答操作、利用可能な入力欄と音声入力を照合します。応答操作が結果行の外にある画面では、同一のトランスクリプト内で依頼・見出し・結果の並びと最終行の表示を確認し、記事キーが一致する結果と専用の末尾操作を照合します。メニュー名の結果先頭との一致も確認します。実行中、承認待ち、照合できない場合は保留します。

新しい依頼では最終結果をJSONコードブロックに指定します。既存の応答は、JSONの項目名やメタデータの引用符が曲線に変わっていても、`result`が元のJSON文字列として読める場合に回収できます。形式が曖昧な場合、承認が必要な場合、ストリーミング中や複数候補がある場合は`result_unavailable`に留まります。

期限やブラウザ切断は`collectionIssue`で確認できます。記録済みの受付IDがあるジョブは、修正版のBotホームで元のジョブIDのまま`collect`を実行すると、承認済みのURLを読み取り、照合後に結果を通知します。依頼行がまだ表示されていないときは、同じタブを最大3回読み直します。元チャットからの`resume`も自動回収が有効なら結果の照合を試みます。どちらもCloudへ再送しません。

```sh
bun --no-env-file skills/cloud-worker/scripts/dispatch.ts collect --id <job>
```

既存の承認済みセッションを回収する場合は、同じClaudeルートに`"existing": {"url": "<canonical-claude-session-url>", "resultKey": "<existing-public-result-marker>", "commit": "<approved-sha>"}`を追加します。`adopt`に`start`と同じジョブ、provider、repo、ref、commit、bot、itemを指定して記録し、`collect`で読み取ります。`adopt`はCloudへ送信しません。既存セッションが公式Defaultを使用している場合は、この読取専用ルートの`environment`に`default`を指定できます。

旧PTY試行の保存済み診断には`Learn more`とタイムアウトしかなく、信頼確認が原因か、リモート受付が発生したかは特定できません。`claude --resume`はローカル履歴、`--teleport`はCloud会話の取得、`-p --cloud <id>`はメッセージ送信です。送信不確定分を読むには、個人用画面にある対象の正規IDまたはURLと元の依頼との対応が必要です。[公式CLIのセッション管理](https://code.claude.com/docs/en/claude-code-on-the-web#continue-a-cloud-session-in-your-terminal)

起動受付と結果回収は、元の項目にそれぞれ最大1回通知します。受付の書き込みが不明でも、回収結果は通知できます。

## ローカル検証と切り戻し

`bash bots/skills/cloud-worker/tests/cloud-worker.test.sh`で型検査とCLIの試験を実行できます。試験のCLIと認証はfixtureで置き換え、契約枠を消費しません。この機能を止めるときはBotからの呼び出しを止め、導入時と同じ`--bot`と`--manifest`で`just unlink-bot-skills --dry-run`を確認してから`just unlink-bot-skills`で対象リンクを外し、承認ルートを無効にします。DBとCloudセッションは、旧ジョブの確認に使えます。
