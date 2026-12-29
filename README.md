# dotagents

エージェント共通の指示、スキル、ルール、コマンド、定期タスクをGitで管理します。

## セットアップ

flakesを有効にした[Nix](https://nixos.org/download/)を使います。[flake.nix](flake.nix)のdevShellにjust、Bun、検証ツールが揃います。

```sh
nix run .#setup    # 初回のみ
nix develop
```

- `nix run .#setup`は`bun install`で依存を揃え、`prepare`でGit hookを導入します。devShell内でセットアップする場合は、同じ`bun install`を実行する`just bootstrap`を使えます。
- [direnv](https://direnv.net/)でdevShellに入る場合は、初回に`direnv allow`を実行します。[.envrc](.envrc)がdevShellを読み込みます。
- 単発実行は`nix develop -c just check`の形を使います。シェルを挟む場合は`bash -c`でdevShellのPATHを維持します。
- Nixを使わない場合は[just](https://github.com/casey/just#installation)、[Bun](https://bun.sh)、検証用CLIを用意し、`bun install`を実行します。

## 構成と設計

| パス                              | 内容                                               |
| --------------------------------- | -------------------------------------------------- |
| `skills/`、`rules/`、`commands/`  | 共通スキル、Claude CodeとCursorのルール、コマンド  |
| `bots/`                           | Orca bot専用スキルと配布先の宣言                   |
| `codex/`、`claude/`、`gemini/`    | 共通指示、ホスト別の設定例、subagent、hook         |
| [schedules/](schedules/README.md) | 定期タスクの共通定義。各プロバイダーに明示的に反映 |
| `scripts/`、`justfile`            | リンク、同期、検証、開発用レシピ                   |

- 共通指示は[codex/AGENTS-ja.md](codex/AGENTS-ja.md)を先に編集し、全文を英訳して[codex/AGENTS.md](codex/AGENTS.md)に反映します。`claude/CLAUDE.md`と`gemini/GEMINI.md`は英語版への相対symlinkです。
- リポジトリ固有の指示は[AGENTS.md](AGENTS.md)に置きます。ルートの`CLAUDE.md`と`GEMINI.md`はその相対symlinkです。
- `~/.codex/config.toml`、`~/.claude/settings.json`、認証情報、履歴、DB、プラグイン、キャッシュはhome側で管理します。秘密情報はコミットしないでください。プラグインの記録は`claude/settings.json`、`claude/settings.template.json`、`codex/config.toml`を参照してください。
- subagentは`claude/agents/*.md`と`codex/agents/*.toml`で個別に管理し、共通の役割名を揃えます。Codexは`~/.codex/agents/*.toml`を自動で読むため、`config.toml`の`[agents.*]`に重複登録しないでください。プロジェクト専用のClaude Code subagentは`<project>/.claude/agents/`に置きます。
- コミットとPRタイトルは[commit-style](skills/commit-style/SKILL.md)に従います。

## タスク分配の流れ

BotはOrcaのHome Chatで依頼を受け、作業が必要ならTopic tabに振り分けます。Slackのメンションや返信はスレッドに対応するチャットで扱い、元のスレッドに返します。

[<img src="./docs/task-flow.png" width="640" alt="OrcaとSlackスレッドから担当チャットへ依頼し、Workerの成果物を依頼元へ返す流れ">](./docs/task-flow.png#gh-light-mode-only)
[<img src="./docs/task-flow-dark.png" width="640" alt="OrcaとSlackスレッドから担当チャットへ依頼し、Workerの成果物を依頼元へ返す流れ">](./docs/task-flow-dark.png#gh-dark-mode-only)

[Orca](https://github.com/stablyai/orca) · [pstack-orca](https://github.com/posaune0423/pstack-orca) · [編集用の図](./docs/task-flow.drawio) · [書き出しとロゴの出典](./docs/task-flow.md)

Orcaで直接開いた新規チャットでは、その場で作業します。担当チャットは必要に応じてWorkerを起動し、Workerはsubagentに分担できます。複数の話題やProjectを並行して進められ、同じRunのWorker同士は[Orcaのメール](https://orca.dev/docs/cli/orchestration#messaging-notes)で連携できます。

Botは成果物を確認し、追加作業があれば担当チャットに戻し、完了すれば依頼元に返します。Bot間の依頼も依頼元のBotに返します。[起動元ごとの扱い](./bots/skills/topic-chat/SKILL.md#起動元ごとの扱い)

## 外部スキル

### [pstack-orca](https://github.com/posaune0423/pstack-orca)

```sh
# Claude Code
claude plugin marketplace add posaune0423/pstack-orca
claude plugin install pstack-orca@pstack-orca --scope user

# Codex
codex plugin marketplace add posaune0423/pstack-orca
codex plugin add pstack-orca@pstack-orca

# Antigravity
agy plugin install https://github.com/posaune0423/pstack-orca
```

`poteto-mode`はClaude Codeで`/pstack-orca:poteto-mode`、Codexで`$pstack-orca:poteto-mode`、Antigravityで`/poteto-mode`を使います。`setup-pstack`も同じ形式です。モデル設定はプロジェクトの`.pstack/models.json`が`~/.config/pstack-orca/models.json`より優先されます。

- Claude Codeの自動更新は各プロファイルの`/plugin` → **Marketplaces** → `pstack-orca` → **Enable auto-update**で有効にします。[自動更新の手順](https://code.claude.com/docs/en/plugins/install#keep-plugins-updated)
- ボットの完了項目からスキルの改善候補を出す手順は[bot-self-improve](skills/bot-self-improve/README.md)を参照してください。

### Git管理する外部スキル

追加・更新時はローカル修正を確認し、[skills-lock.json](skills-lock.json)に取得元と取り込み後の内容を記録します。自作・未追跡のスキルは対象外です。

- `source` / `sourceType` / `skillPath`は取得元、`ref`は確認できたコミット、`computedHash`はローカル修正を含むSkills CLI方式のSHA-256です。
- 手動起動専用のスキルは`disable-model-invocation`と`allow_implicit_invocation`を維持します。`just test-frontmatter`で検査します。
- 相対リンクは`just test-markdown-links`で検査します。外部スキルのリンク切れは[例外表](scripts/check-markdown-links.ts)に理由付きで登録します。

## リンクと同期

レシピ一覧は`just`で確認できます。

| 操作                       | コマンド                               |
| -------------------------- | -------------------------------------- |
| グローバルリンクを作成     | `just link-global`                     |
| グローバルリンクを検証     | `just verify-global`                   |
| プロジェクトのリンクを作成 | `just link-project /path/to/project`   |
| プロジェクトのスキルを検証 | `just verify-project /path/to/project` |
| コピーで同期               | `just install /path/to/project`        |

- `link-global`は`~/.agents`の共通アセットと各ホストの管理対象をメインチェックアウトにリンクします。worktreeから実行しても同じです。既存の実ファイルやディレクトリは日時付きで退避します。
- dotfilesのsubmoduleを使っている場合も、グローバルリンクの作成・検証とbot専用スキルの導入は単独のdotagentsメインチェックアウト(例`~/ghq/github.com/posaune0423/dotagents`)を使います。
- `~/.claude/{rules,skills}`と`~/.codex/rules`から`~/.agents`を参照するリンクは別途管理します。`~/.codex/rules`が実ディレクトリの場合は`rules/git-safety.rules`をコピーし、Codexを再起動します。
- `just link-codex-prompts`は`~/.codex/commands`を削除し、`~/.codex/prompts`とCodexのhook設定・ディレクトリをリンクします。
- `link-project`は`<project>/.agents`の既存項目を優先し、足りない共通項目だけをリンクします。各ホストの既存の`skills/`、`commands/`、`rules/`ディレクトリは日時付きで退避し、`.agents/`へのリンクに置き換えます。使い続ける項目は事前に`.agents/`へ統合します。[プロジェクト専用スキルの手順](skills/projects/README.md#プロジェクト内のセッションでだけ読み込む)
- Claude Codeのプロジェクトで`paths:`付きルールを使う場合は、`.claude/rules/`に実ファイルを置きます。[Claude Codeのルール共有仕様](https://code.claude.com/docs/en/memory#share-rules-across-projects-with-symlinks)
- コピー同期の`.agents/`は生成物です。同期はdotagentsからの片方向で、同期先だけにあるファイルは既定で残ります。削除も同期する場合は`./scripts/sync-agents.sh --target /path/to/project --delete`を使います。

### Orca bot専用スキル

[bots/manifest.json](bots/manifest.json)で`bot.json`の`id`と配布するスキルを指定します。`hooks`は必要なスキルだけに指定します。

```json
{
  "version": 1,
  "bots": [
    {
      "id": "<bot id>",
      "skills": [{ "name": "topic-chat", "hooks": { "hosts": ["codex"], "promptReminder": false } }]
    }
  ]
}
```

メインチェックアウトで実行します。既定のbotホームは`~/.orca/bots`です。`--bots-root /path/to/bots`で変更できます。

```sh
just plan-bot-skills --bot '<bot id>'
just link-bot-skills --bot '<bot id>'
just verify-bot-skills --bot '<bot id>'
just unlink-bot-skills --bot '<bot id>' --dry-run
just unlink-bot-skills --bot '<bot id>'
```

- `--bot`省略時は宣言内の全botが対象です。別アカウントのbotは、そのbot自身が`--bot <id>`を付けて導入します。
- botホームの`skills/<name>`から`bots/skills/<name>`にリンクします。hookを持つスキルは`scripts/install.ts`で`planHooks`を提供します。[topic-chatの導入・信頼設定](bots/skills/topic-chat/references/setup.md)
- 宣言からbotやスキルを外すときは、編集前に旧宣言で解除し、編集後に残すスキルを再適用します。

### Claude Code on the web

環境のSetup scriptに登録します。追跡対象の設定をリンクし、SessionStartで更新します。

```sh
git clone --depth 1 https://github.com/posaune0423/dotagents.git ~/dotagents && ~/dotagents/scripts/cloud-setup.sh
```

ローカル専用の未追跡スキルとプラグインは各クラウド環境で別途管理します。

## Hook

`just link-global`で各ホストのhookをリンクします。Claude Codeは`claude/settings.template.json`を元にhome側の`settings.json`へ登録します。Codexは[codex/hooks.json](codex/hooks.json)に登録し、`/hooks`で承認します。[Claude Codeの仕様](https://code.claude.com/docs/en/hooks) · [Codexの仕様](https://developers.openai.com/codex/hooks)

| スクリプト                                | 役割                                                |
| ----------------------------------------- | --------------------------------------------------- |
| `block-agent-branch-prefix.sh`            | エージェント名を接頭辞に持つブランチの作成を拒否    |
| `block-pr-attribution.sh`                 | Claude Codeの生成フッターを含むPRの作成・編集を拒否 |
| `block-protected-terms.ts`                | 保護語の検査。`block-protected-terms.mjs`経由で登録 |
| `fix-ja-typography.ts`                    | 日本語表記を整形                                    |
| `redirect-foreground-waits.ts`            | 単独のCI監視を1回の確認に変更                       |
| `user_prompt_submit_proactive_context.sh` | Codexに`evidence-work`の起動判断を補足              |

- メインチェックアウトの[セットアップ](#セットアップ)でTypeScript hookの依存も揃います。
- [日本語表記チェッカー](scripts/ja-typography.ts)は`bun scripts/ja-typography.ts --check`で検査し、`--fix`で修正します。他のリポジトリでhookを無効にするにはルートに`.no-ja-typography`を置きます。
- Claude Codeの通信再試行は`claude/settings.template.json`の`env`を利用中のプロファイルに反映します。[再試行の仕様](https://code.claude.com/docs/en/errors#tune-retry-behavior)

## アカウント切り替え

[scripts/agent-account.sh](scripts/agent-account.sh)はoriginのownerから`CLAUDE_CONFIG_DIR`と`CODEX_HOME`の切り替え先を返します。`path`はownerの`route`より優先し、最長一致が有効です。対応表は`~/.config/agent-accounts/config`に置きます。

```text
route acme client
route * personal
path client ~/.orca/bots/client-bot
dir client claude /path/to/client/claude/home
dir client codex /path/to/client/codex/home
dir personal claude /path/to/personal/claude/home
dir personal codex /path/to/personal/codex/home
```

- シェルでの切り替えはdotfilesの`conf.d/06_agent_accounts.fish`、Orcaでの導入は[orca-account-router](https://github.com/posaune0423/orca-account-router#readme)を参照してください。
- ログイン済みブラウザを使う前に、[browser-account-check](skills/browser-account-check/SKILL.md)で接続先とプロファイルを確認します。[Claude Codeの復旧hook設定](skills/browser-account-check/references/claude-hook.md)

## 開発とA/B比較

```sh
just format
just lint
just check
```

指示やスキルの変更は同じタスクで比較します。[A/B比較の手順](ab/README.md)

```sh
just ab main .          # mainと作業ツリー
just ab main main --n 3 # 同条件のばらつき
```

[evidence-work](skills/evidence-work/SKILL.md)の評価は、`smoke`で`control`、`auto`、`forced`を各1回、`full`で`control`と`auto`を各3回実行します。まず`--dry-run`で実行計画を確認します。

```sh
./skills/evidence-work/scripts/eval.ts --mode smoke --dry-run
./skills/evidence-work/scripts/eval.ts --mode smoke
./skills/evidence-work/scripts/eval.ts --mode full
./skills/evidence-work/scripts/eval.ts --mode forced --forced-cases direct-prop-amm,research-metaplanet
./skills/evidence-work/scripts/eval.ts --mode hook
```

結果は`data/evaluations/evidence-work/<run-id>/`に保存します。`arm-key.json`を開く前に`comparison.md`を採点し、`ratings.jsonl`を埋めます。`eval.ts --summarize-run <run-directory>`で集計します。私用・業務情報はコミットせず、Git管理外のJSONLを`--private-cases`で渡します。

## 商標

Slack is a trademark and service mark of Slack Technologies, Inc., registered in the U.S. and in other countries.
