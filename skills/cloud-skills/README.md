# Cloudスキルの配布と検証

MacのBotは起動ごとに公開GitHubのrefを解決します。Cloudでは取得済みの同じdotagentsコミットから、確認済みのスキルと同梱ファイルだけをプロジェクトのスキル検出先に配置できます。前のタスクのファイルやBotホームは参照しません。

## 起動前

```sh
bun skills/cloud-skills/resolve.ts --provider codex --repo posaune0423/dotagents --ref main --bot public --json
```

`--provider claude`も同じ形式です。結果は`{revision, skills, instructions}`で、`revision`は`<Git SHA>.<配布ファイル一覧と内容のSHA-256>`です。`skills`は配布候補名で、実サービスによる認識は別途確認します。開始する環境、アカウント、refは呼び出し元が確認し、接続先や取得方法を切り替えません。

公開GitHubから参照できるブランチかタグを毎回照会し、取得するコミットを固定します。SHA指定時もそのSHAを公開しているrefが必要です。GitHubに接続できない、refが曖昧、配布資産や依存が欠落している場合は終了コードが非0になります。公開コミットがローカルにあればGitのオブジェクトを再利用します。無ければ認証ヘルパーやMacのGit設定を使わずにdotagentsのコミットを取得し、一時bare repoを削除します。

## Cloudタスクに配置する

開始前にコマンドを実行できる、許可済みの使い捨てチェックアウトで実行します。必要なCLIはGitとBunです。`BOT_SLUG`は環境側で指定する配布スコープです。全Bot共通分だけなら`public`を使います。

```sh
bun skills/cloud-skills/resolve.ts --provider codex --repo posaune0423/dotagents \
  --ref "$EXPECTED_SHA" --bot "$BOT_SLUG" --json --install --expect "$EXPECTED_REVISION"
```

現物のHEADとハッシュが一致し、必要なCLIがある場合にだけ、Codexは`.agents/skills/`、Claudeは`.claude/skills/`へファイルを書きます。再実行時は内容を照合して同じ場合の書き込みを省きます。未管理の既存ディレクトリ、内容の破損、別の配布版があればエラーを返します。配布用ディレクトリは新しいチェックアウトのタスク内で管理し、Gitでステージしないでください。共通の設定、アカウントのスキル一覧、個別repoの既存設定には変更が入りません。

現在のCodex Cloudの環境は準備済みの状態を再利用し、リポジトリのリフレッシュだけでインストールを再実行しません。Claudeの環境セットアップにもキャッシュがあります。先行配置ができる既存環境でのみ起動時からのネイティブ認識を検証してください。Claudeにはプロジェクトの`SessionStart`から`reloadSkills`を返す公式手段があります。別途許可された環境以外にフックを書き込みません。スキル実行中の版を保持するため、更新・切り戻しは指定SHAをチェックアウトした新規タスクで行います。切り戻し対象版の公開refをGitHub上に保持してください。

[Codex Cloudの環境と更新](https://learn.chatgpt.com/docs/environments/cloud-environments) · [Codexのスキル検出パス](https://learn.chatgpt.com/docs/build-skills) · [ClaudeのCloudセットアップ](https://code.claude.com/docs/en/cloud-environments#setup-scripts) · [ClaudeのCloudスキル](https://code.claude.com/docs/en/skills#use-skills-in-cowork-and-cloud-sessions) · [SessionStartの再検出](https://code.claude.com/docs/en/hooks#reload-skills-that-a-hook-installs)

## 棚卸し

[配布カタログ](catalog.json)は公開Gitにある共通スキルとBot専用スキルを対象にしています。`files`は配布内容、`requires`は同時に必要なスキル、`tools`はCloudで必要なCLIです。スキルや配布ファイルの追加・削除は、対応するカタログの更新も必要です。ファイルの内容だけが変わった場合は、次の起動時に新しい版を解決します。

| `held`                    | 配布を保留する条件                                                              |
| ------------------------- | ------------------------------------------------------------------------------- |
| `dependency`              | 追加パッケージ、CLI、ネットワーク接続、外部の参照、または特定ホストの機能が必要 |
| `orca` / `mac`            | OrcaのBot/セッション、端末、またはMac上のアプリやファイルが必要                 |
| `account` / `side-effect` | 認証、外部送信、インストール、Git/GitHubなどへの書き込みが必要                  |
| `personal` / `operator`   | 個人・業務の情報を扱うか、Mac側での運用に使う                                   |

Bot専用`topic-chat`はBotのローカル状態とOrcaに依存するため、Cloud配布は0件です。`botOffers`は明示したBotスコープでのみ有効です。追跡外のローカルスキル、アカウント同期項目、個人メモリ、会話、実機の設定、絶対パスにある参照、他のプラグインは対象外です。

[pstack-orcaの棚卸し](pstack-inventory.md)は公開コミットの静的確認です。ホストのランタイムアダプターやパッケージ外の共通ファイルを含むため、個々のスキルをこの配布に混ぜません。既に認識されている公式プラグインを検証する場合のみ、プラグイン名とソースを別に報告します。追加取得やアカウントへの登録を前提にしません。

## 実測の記録

1. 起動側で旧版と新版の公開ref、SHA、配布ハッシュを記録します。同じrefへの次回起動で期待SHAが変わり、旧タスクが旧SHAのままか確認します。
2. Cloud上で`git rev-parse HEAD`が期待SHAと一致することを確認します。一致した場合にだけ、最初のネイティブスキル一覧でプロジェクトの出典と名前を確認します。プロバイダーのUIやホストが一覧を提供しない場合は、認識を未確認と記録します。
3. 一覧確認後にCodexでは`$cloud-skill-probe`、Claudeでは`/cloud-skill-probe`を明示して、返った値とSHAをローカルの`git show <SHA>:skills/cloud-skills/cloud-skill-probe/references/result.md`と照合します。期待値はCloudへのプロンプトに入れません。CLIを使う代表検証では`diagram-contrast`を合成データに対して実行し、実際の終了コードと出力を記録します。
4. スキルの静的棚卸し、配置結果、ネイティブ認識、代表実行を、プロバイダーと版ごとに集計します。ローカルのBunテストや任意ファイルの読めた件数はCloudの認識・実行件数に含めません。

差分と更新は`bash skills/cloud-skills/tests/cloud-skills.test.sh`で確認できます。
