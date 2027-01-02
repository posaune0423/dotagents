# Cloudスキルの配布と検証

MacのBotは起動ごとに公開GitHubのrefを解決します。公開7件は取得したdotagentsコミットのプロジェクトスキルとして提供します。CodexとClaudeは追跡済みの相対リンクから同じ正本を読みます。

## 起動前

```sh
bun skills/cloud-skills/resolve.ts --provider codex --repo posaune0423/dotagents --ref main --bot public --json
```

`--provider claude`も同じ形式です。結果は`{revision, skills, instructions}`で、`revision`は`<Git SHA>.<配布ファイル一覧と内容のSHA-256>`です。`skills`は配布候補名で、実サービスによる認識は別途確認します。開始する環境、アカウント、refは呼び出し元が確認し、接続先や取得方法を切り替えません。

公開GitHubから参照できるブランチかタグを毎回照会し、取得するコミットを固定します。SHA指定時もそのSHAを公開しているrefが必要です。注釈タグは、タグ名を指定した場合もタグオブジェクトSHAを指定した場合も、参照先のコミットSHAにそろえます。GitHubに接続できない、refが曖昧、配布資産や依存が欠落している場合は終了コードが非0になります。公開コミットがローカルにあればGitのオブジェクトを再利用します。無ければ認証ヘルパーやMacのGit設定を使わずにdotagentsのコミットを取得し、一時bare repoを削除します。

## 最初の検出に間に合わせる

起動側で期待SHAを固定し、プロバイダーが起動時にそのコミットをチェックアウトする環境を選びます。Codexは`.agents/skills/`、Claudeは`.claude/skills/`から、このリポジトリの正本への相対リンクを検出します。追跡済みリンクがある版では、セットアップやタスク内のファイル生成は不要です。

```sh
bun skills/cloud-skills/resolve.ts --provider codex --repo posaune0423/dotagents \
  --ref "$EXPECTED_SHA" --bot public --json --verify-native --expect "$EXPECTED_REVISION"
```

このコマンドは実際のHEAD、配布ハッシュ、両方の追跡済みリンク、リンク先の全エントリを読み取り専用で照合します。Gitで無視されるファイルも含め、選択したコミットにないエントリや内容のずれがあれば失敗します。`native-ready`はファイル配置の確認です。旧版の`--install`は、明示的に配布を再現する使い捨ての検証用チェックアウトで使います。追跡済みリンクがある版で`--install`を使っても既存ファイルは書き換えません。

Codex Cloudは準備済みの環境を再利用し、リポジトリの更新時にインストールを再実行しません。Claudeの環境セットアップにもキャッシュがあり、一部のCloudプロジェクトスレッドではスキルを読み込まない場合があります。期待SHAのチェックアウトが最初のスキル検出より後だった場合、その実行で記録できるのは後続ターンの検出です。更新・切り戻しは選択した版から始める別タスクで実施し、戻す版の公開refを保持します。

[Codex Cloudの環境と更新](https://learn.chatgpt.com/docs/environments/cloud-environments) · [Codexのプロジェクトスキル](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills) · [ClaudeのCloud設定の適用範囲](https://code.claude.com/docs/en/cloud-environments#what-carries-over-from-your-setup) · [Claudeのプロジェクトスキルとsymlink](https://code.claude.com/docs/en/skills#choose-where-skills-load)

### Codexの初期作業ディレクトリがGitルートの親にある場合

この手順は、初期作業ディレクトリが`/workspace`、唯一のチェックアウトが公開`/workspace/dotagents`である本人限定環境を対象にします。書き込み可能な専用の親領域があり、既存のワークスペース検査を通ることが前提です。ローカルのCodex CLIは作業ディレクトリから上に`.agents/skills`を探します。公開前の環境セットアップで、Mac側のresolverが返した承認済みSHAと`revision`を指定します。[Codex CLIの探索範囲](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

親や上位に`.git`がある、プラットフォーム管理の配置先が読み取り専用、想定外の兄弟ディレクトリやリンクがあるなど、検査や配置に失敗した場合はこの手順を中止します。タスクの再送や環境の再公開をせず、現在の公開版を維持します。共有のホームディレクトリへの配置や設定変更で代替しません。

```sh
cd /workspace/dotagents
bun --no-env-file skills/cloud-skills/resolve.ts --provider codex --repo posaune0423/dotagents \
  --ref "$EXPECTED_SHA" --bot public --json --install --workspace-root /workspace \
  --expect "$EXPECTED_REVISION"
```

`installed`は承認コミットの配布ファイルを`/workspace/.agents/skills`から参照できるようにした結果です。同じ内容での再実行は`already-current`です。管理外の`skills`パスや改変されたスナップショットは検査で拒否されます。配置結果とローカルCLIの探索結果は、実Cloudの初期認識とは別に記録します。

更新・切り戻しでは、親に`skills`がない新しいセットアップ領域と承認済みの公開コミットを選び、同じ手順で版を照合して公開します。すでに別の配布内容がある場合は失敗します。リポジトリの自動更新でセットアップは再実行されないため、次の起動でも初期HEADと承認SHAを照合します。最初のネイティブ一覧にプロジェクト由来の7件が出るかを記録し、ツールの絞り込み検索やファイルの直読とは区別します。[環境の公開と更新](https://learn.chatgpt.com/docs/environments/cloud-environments#reuse-and-update-saved-state)

切り戻し先のコミットに`--workspace-root`がない場合は、このオプションを含む承認済みの公開コミットを`/workspace`外に取得し、その`resolve.ts`を絶対パスで指定します。作業ディレクトリは切り戻し先の`/workspace/dotagents`に保ち、`EXPECTED_SHA`と`EXPECTED_REVISION`には切り戻し先の値を渡します。

## 棚卸し

[配布カタログ](catalog.json)は公開Gitにある共通スキルとBot専用スキルを対象にしています。`files`は配布内容、`requires`は同時に必要なスキル、`tools`はCloudで必要なCLIです。スキルや配布ファイルの追加・削除は、対応するカタログの更新も必要です。ファイルの内容だけが変わった場合は、次の起動時に新しい版を解決します。

| `held`                    | 配布を保留する条件                                                              |
| ------------------------- | ------------------------------------------------------------------------------- |
| `dependency`              | 追加パッケージ、CLI、ネットワーク接続、外部の参照、または特定ホストの機能が必要 |
| `orca` / `mac`            | OrcaのBot/セッション、端末、またはMac上のアプリやファイルが必要                 |
| `account` / `side-effect` | 認証、外部送信、インストール、Git/GitHubなどへの書き込みが必要                  |
| `personal` / `operator`   | 個人・業務の情報を扱うか、Mac側での運用に使う                                   |

Bot専用`cloud-worker`はMac上のOrca Botで起動と回収を担い、`topic-chat`はBotのローカル状態とOrcaに依存します。どちらもCloud配布の対象外です。`botOffers`は明示したBotスコープでのみ有効です。追跡外のローカルスキル、アカウント同期項目、個人メモリ、会話、実機の設定、絶対パスにある参照、他のプラグインは対象外です。

[pstack-orcaの棚卸し](pstack-inventory.md)は公開コミットの静的確認です。ホストのランタイムアダプターやパッケージ外の共通ファイルを含むため、個々のスキルをこの配布に混ぜません。既に認識されている公式プラグインを検証する場合のみ、プラグイン名とソースを別に報告します。追加取得やアカウントへの登録を前提にしません。

## 実測の記録

1. 起動側で旧版と新版の公開ref、SHA、配布ハッシュを記録します。同じrefへの次回起動で期待SHAが変わり、旧タスクが旧SHAのままか確認します。
2. Cloud上で`git rev-parse HEAD`が期待SHAと一致することを確認します。一致した場合にだけ、最初のネイティブスキル一覧でプロジェクトの出典と名前を確認します。プロバイダーのUIやホストが一覧を提供しない場合は、認識を未確認と記録します。
3. モデルから呼び出せる代表例として、既存の合成入力`skills/diagram-contrast/tests/fixtures/pass.drawio`の色コントラスト検証を自然文で頼みます。プロンプトにスキル名、実行コマンド、期待結果を入れず、ツール履歴で`diagram-contrast`の起動とプロジェクト出典を確認します。出力の期待値は終了コード0、テキスト4/4、線1/1です。ファイルの直読やCLIの直接実行は、それぞれ読取・実行の証跡として記録します。
4. ユーザー明示呼び出し専用の`cloud-skill-probe`は、Codexで`$cloud-skill-probe`、Claudeで`/cloud-skill-probe`をユーザー入力できる場合に検証します。モデルの自動呼び出しの確認には使いません。期待値は承認SHAのGitオブジェクトを手元で読み、新旧レイアウトを区別します。Cloudへのプロンプトには期待値を含めません。
5. スキルの静的棚卸し、配置結果、ネイティブ認識、ネイティブ呼び出し、代表実行を、プロバイダーと版ごとに集計します。

```sh
git show "${EXPECTED_SHA}:skills/cloud-skills/cloud-skill-probe/references/result.md" 2>/dev/null ||
  git show "${EXPECTED_SHA}:skills/cloud-skills/probe/references/result.md"
```

差分と更新は`bash skills/cloud-skills/tests/cloud-skills.test.sh`で確認できます。
