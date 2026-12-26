# dotagents

このリポジトリは **グローバルなagent設定**(skills / rules / commands)と共通scheduled taskの**SSoT (Single Source of Truth)** です。

## 環境構築(基本はNix)

[Nix](https://nixos.org/download/)(flakes有効)だけ用意すれば、CLIツールは[flake.nix](flake.nix)のdevShellから揃います(**just / Bun / git / fd / jq / rg / lefthook / shellcheck / shfmt**)。

### 手順

1. リポジトリのルートに移動する。
2. **初回のみ**、依存とGit hooksを入れる(どちらか一方でよい):
   - `nix run .#setup` — `bun install`のみ(インストール完了時に`prepare`が走りlefthookが入る)。
   - または`nix develop`でシェルに入ってから`just bootstrap`(同じく`bun install`)。
3. 以降の作業は`nix develop`のシェル内で`just` / `bun`を使う。

**PATHの注意:** devShellはflakeのCLIをPATHの先頭に載せます。ワンショットで`nix develop -c bash -lc '…'`のように **ログインシェル(`-l`)** を使うと、`~/.bash_profile`などがPATHを組み替え、**ホストのツールが先に解決される**ことがあります。スクリプトやCIでは`bash -c`(`-l`なし)を使ってください。direnvや対話的な`nix develop`では通常この問題は出ません。

**direnv**を使う場合は[`.envrc`](.envrc)により同じdevShellが自動で載ります。初回だけ`direnv allow`が必要です。

### Nixを使わない場合

- [just](https://github.com/casey/just#installation)と[Bun](https://bun.sh)を用意してください。
- リポジトリのルートで`bun install`を実行してください(`prepare`でlefthookが入ります)。

## リポジトリ構成(概要)

| パス         | 内容                                                                                                                                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills/`    | エージェントスキル(SSoT)                                                                                                                                                                                                                           |
| `bots/`      | Orca bot専用スキルと、bot家ごとの配布宣言                                                                                                                                                                                                          |
| `rules/`     | Claude Codeのパス別ルール(`.md`)と、同じ本文を参照するCursor用`.mdc`                                                                                                                                                                               |
| `commands/`  | Cursor / エージェント向けコマンド定義                                                                                                                                                                                                              |
| `schedules/` | Codex / Claudeなどで共通利用するscheduled task定義。home配下へsymlinkせず、各providerへ明示的に反映する                                                                                                                                            |
| `scripts/`   | リンク・同期・検証シェル                                                                                                                                                                                                                           |
| `justfile`   | 上記スクリプトと開発タスクのエントリポイント                                                                                                                                                                                                       |
| `.envrc`     | (任意)[direnv](https://direnv.net/)用。`use flake`でdevShellを自動適用                                                                                                                                                                             |
| `codex/`     | 共通global instructionの日本語正典`AGENTS-ja.md`と英訳runtime`AGENTS.md`、Codex subagent、hook、共有ベース設定。`config.toml`はreferenceであり、`~/.codex/config.toml`はhome固有のまま管理する                                                     |
| `claude/`    | Claude Code用global instruction bridge、subagent定義、hook(`~/.claude/hooks`へlinkされる。空でもdirectoryは保持する)、共有設定のreference。`~/.claude/settings.json`は自動linkしない(hookの登録もhome側の`~/.claude/settings.json`の`hooks`で行う) |
| `gemini/`    | Gemini CLI用global instruction bridge                                                                                                                                                                                                              |

## 設計

- **グローバルasset**: `~/.agents`にこのrepoの`skills/` `rules/` `commands/`をsymlink(SSoT)
- **共通のglobal instruction**: `codex/AGENTS-ja.md`を編集上の正典とする。日本語版を先に更新し、その全文を英訳した[codex/AGENTS.md](codex/AGENTS.md)へ反映する。`claude/CLAUDE.md`と`gemini/GEMINI.md`は英語runtime版への相対symlinkを維持し、home側の標準パスから各bridgeへsymlinkする
- **このrepo固有のinstruction**: root [AGENTS.md](AGENTS.md)が正典。root `CLAUDE.md`と`GEMINI.md`は各tool向けのproject instruction bridge
- **home固有設定**: `~/.codex/config.toml`と`~/.claude/settings.json`、認証、履歴、DB、plugin、cacheはrepoへlinkしない
- **pluginの記録**: 使っているpluginとmarketplaceは、referenceの`claude/settings.json`、`claude/settings.template.json`と`codex/config.toml`に残す。導入は各CLIの`plugin`コマンドで行う。
- **scheduled task**: `schedules/`で共通のcadenceとskillをGit管理し、provider固有の保存先、権限、履歴、thread関連付けはhomeまたはcloud側に残す
- **プロジェクト固有**: `<project>/.agents`はプロジェクト内で管理(ここは自由に追加/上書き)
- **各エージェント**: `<project>/.cursor/.codex/.claude`は`<project>/.agents`を参照するようにsymlink
- **Subagent**: 形式がツールごとに異なる(Claude Codeは`claude/agents/*.md`、Codexは`codex/agents/*.toml`)ため`~/.agents`では共有せず、それぞれのhome標準パスへlinkする
- **プロジェクト固有のsubagent**: 必要な場合は`<project>/.claude/agents/`に直接置く(`<project>/.agents`経由では配布しない)
- **Hook**: hook scriptは`claude/hooks/`と`codex/hooks/`でGit管理し、`just link-global`で`~/.claude/hooks`と`~/.codex/hooks`へsymlinkする。hookの登録先(`~/.claude/settings.json`の`hooks`、`codex/hooks.json`)は起動側の設定なので、Claude側はhome固有設定として扱う
- **ルール**: Claude Codeは`~/.claude/rules/`または`<project>/.claude/rules/`内の`.md`を読み込む。`paths:`のないルールはセッション開始時に読み込む。`paths:`のあるルールは対象ファイルの読み取りやEdit、Writeで読み込む。Cursorの`.mdc`は同じ本文の参照先と対象globだけを持つ。Cursorの全セッション向けUser RulesはCustomize → Rulesで管理する。Codexのexecpolicyは`.rules`を使う。
- **コミット規約**: [commit-style](skills/commit-style/SKILL.md)をコミットやPRタイトルの作成時に読み込む。規約本文を起動時から常駐させる設定は不要。

## タスク分配の流れ

オーナーがBotのHome Chatに依頼すると、Botは話題ごとのTopic tabに振り分けて並列に進めます。
各Topic tabはプロジェクトのWorkerを起動し、Workerは必要に応じてsubagentに作業を分担します。
Botは成果物を評価してオーナーまたは依頼元のBotに返します。Bot同士の依頼やWorker同士の連携もあります。

[![Home Chatから並列のTopic tabとWorkerへタスクを振り分け、Botが成果物を評価して返す流れ](./docs/task-flow.png)](./docs/task-flow.png)

[編集用の図(.drawio)](./docs/task-flow.drawio)

## 外部スキルの管理

### pstack-orca

各ホストでpstack-orcaをプラグインとして導入します。インストール先に`poteto-mode`、`setup-pstack`、スキルが参照するパッケージ内のファイルが揃います。

```sh
claude plugin marketplace add posaune0423/pstack-orca
claude plugin install pstack-orca@pstack-orca --scope user
codex plugin marketplace add posaune0423/pstack-orca
codex plugin add pstack-orca@pstack-orca
agy plugin install https://github.com/posaune0423/pstack-orca
```

Claude Codeは各マシン・プロファイルで`/plugin` → **Marketplaces** → `pstack-orca` → **Enable auto-update**を選びます。第三者のマーケットプレイスでは自動更新が既定で無効です。 [Claude Code の自動更新手順](https://code.claude.com/docs/en/plugins/install#keep-plugins-updated)

新規セッションではClaude Codeの`/pstack-orca:poteto-mode`、Codexの`$pstack-orca:poteto-mode`、Antigravityの`/poteto-mode`を使います。`setup-pstack`も同じ形式で呼び出せます。モデルの役割設定はプロジェクトの`.pstack/models.json`が優先され、ユーザー共通の設定は`~/.config/pstack-orca/models.json`に置きます。

[Orca ボットの完了項目レビュー](skills/bot-self-improve/README.md) は、ボットごとの記録から検証スクリプトの再利用やスキルの変更を提案します。TypeScriptをBunで直接実行します。

### Git管理するスキル

Git管理している外部由来のスキルは、[skills-lock.json](skills-lock.json)に取得元と取り込み後の内容を記録します。
自作スキルと、ローカル専用の未追跡スキルは対象外です。

- `source` / `sourceType` / `skillPath`: 上流リポジトリと、その中の`SKILL.md`のパス。
- `ref`: 取り込み元、または取り込んだ内容と一致する上流コミットを確認できる場合に記録します。不明な場合は推測で埋めません。
- `computedHash`: Skills CLIと同じ方式で、スキル配下の全ファイルの相対パスと内容から計算するSHA-256です(パス順に整列し、`.git` / `node_modules`を除外)。ローカル修正も含みます。

外部スキルを追加・更新したらlockも更新します。上流の更新を取り込む際は、既存のローカル修正を確認してから差分を反映します。
追跡対象Markdownの相対リンクは`just test-markdown-links`(`just check`に含まれる)で検査します。外部スキル内のリンク切れは本文を変えず、[例外表](scripts/check-markdown-links.ts)に理由付きで登録します。
手動起動専用のスキルはGit管理のコピーに上流差分を取り込み、`SKILL.md`の`disable-model-invocation`と`agents/openai.yaml`の`allow_implicit_invocation`を引き継ぎます。`just test-frontmatter`が両方の設定とClaude Codeの手動起動設定を確認します。
`ref`がない既存項目は内容の追跡用であり、取得元のコミットまで固定した記録ではありません。

## Subagent

Claude Codeは`claude/agents/*.md`、Codexは`codex/agents/*.toml`に定義し、`just link-global`でそれぞれ`~/.claude/agents` / `~/.codex/agents`にsymlinkされます。Codexは`~/.codex/agents/*.toml`を自動で読み込むため、`config.toml`の`[agents.*]`には登録しません(同じ層で二重に登録するとrole名の重複として無視されます)。
共通の役割は同じ名前にそろえ、使われていないagentや役割が重なるagentは置きません(2026-11時点で直近30日のspawn実績を見て整理)。

| agent              | 用途                                                                | Claude Code       | Codex                 |
| ------------------ | ------------------------------------------------------------------- | ----------------- | --------------------- |
| `light-worker`     | format / lint / typecheck / test / buildを実行し、結果だけ返す      | `haiku` / medium  | `gpt-6-luna` / medium |
| `docs-researcher`  | 外部ライブラリの公式ドキュメントでAPI・既定値・バージョン差分を確認 | `sonnet` / medium | `gpt-6-luna` / high   |
| `researcher`       | 一次資料・repository・dataなど、独立した調査laneをread-onlyで担当   | `sonnet` / medium | `gpt-6-luna` / high   |
| `impl-worker`      | 対象file・挙動・完了条件が決まった実装を1件担当                     | `opus` / medium   | 親を継承 / medium     |
| `pr-runner`        | PR作成・更新、CI監視、レビューコメント対応                          | `sonnet` / medium | 親を継承 / low        |
| `web-operator`     | ログイン済みブラウザでNotion / Slack / X / 社内SaaSのページを取得   | `sonnet` / medium | —                     |
| `architect`        | 設計・トレードオフ・実装順序の判断                                  | —                 | 親を継承 / high       |
| `reviewer`         | 正しさ・セキュリティ・回帰・テスト漏れに絞ったPRレビュー            | —                 | 親を継承 / high       |
| `evidence-analyst` | 原因分解・比較・感度・代替仮説をread-onlyで分析(`evidence-work`用)  | —                 | 親を継承 / high       |
| `evidence-auditor` | 重要claimの根拠・網羅性・情報源の質をread-onlyで監査(同上)          | —                 | 親を継承 / high       |
| `explorer`         | Codex組み込みの探索roleのmodelだけを上書き                          | —                 | `gpt-6-luna` / medium |

整理の方針(契約は`scripts/tests/codex-agent-routing.test.sh`で検査):

- **spawnには毎回コストがかかる。** 非forkのsubagentは空のcontextから始まり、CLAUDE.md 階層を読み直します。並列化、長い出力の隔離、実装を見ていない立場でのreviewに限って使い、往復の多い作業や短い変更はmain threadで行います。
- **Claude Codeは自分からはほとんどspawnしない。** 最近の版ではAgentツールの説明に「ユーザーに頼まれない限り spawn しない」という指示が入っており、自動委譲はあてになりません。確実に走らせるには`@agent-<name>`で呼ぶか、skillの手順から呼びます。Codexも、直接頼まれたときか`AGENTS.md` / skillが委譲を指示したときにspawnします。
- **modelは最新を追う側に寄せる。** Claude Codeは`opus` / `sonnet` / `haiku` / `fable`のaliasを使います(aliasは最新版を指し続ける)。Codexは軽いscan系だけ`gpt-6-luna`に固定し、それ以外は`model`を書かずに親(`config.toml`の`model`)を継承させます。modelの更新は`config.toml`の1か所で済みます。
- **軽い作業には軽いmodel。** 公式ドキュメントは単純な作業にHaikuを勧めているので、`light-worker`は`haiku`で動かします。ただし`low`ではHaiku・Sonnetが確認や検証を省きやすいので、effortは`medium`以上にします。
- **`effort`は必ず書く。** mainと別のmodelで動くsubagentはセッションのeffortを継承しないため、役割ごとに明示します。
- **CLAUDE.md を読まなくてよいagentは読ませない。** `researcher` / `docs-researcher` / `web-operator` / `light-worker`は`omitClaudeMd: true`にして、spawnのたびに CLAUDE.md 階層を読み込むtokenを省きます。コードを編集する`impl-worker`と`pr-runner`は、対象repositoryの規約に従うため読み込みます。
- **組み込みとプラグインと重複させない。** Claude Codeの`Explore` / `Plan` / `general-purpose`と、有効化済みpluginの`code-architect` / `code-explorer` / `code-reviewer` / `codex-rescue`が担う役割は作りません。探索は組み込み`Explore`が速い(CLAUDE.md の読み直しを省く)。
- **`description`には「吸収する出力の量」を書く。** modelはcontextを隔離する価値で委譲を判断します。小文字の`use proactively`は公式に案内されている書き方ですが、発火は保証されません。
- **`tools`は安全のために絞る。** Claude CodeにはCodexの`sandbox_mode`に当たる設定が無いので、書き込みを禁じる手段は`tools` allowlistだけです。`skills:`には毎回使うものだけを挙げます(全文が起動時に注入される)。

プロンプトは共通スケルトン(役割1文 → `Working mode` → `Constraints` → `Stop conditions` → `Return` → `When NOT to use`)に揃えています。`claude/agents/`直下にはYAML frontmatter付きのagent定義`.md`以外を置かないこと(frontmatterが無いファイルは読み込みで警告になります)。

## 使い方

タスクランナーは**just**です。レシピ一覧はリポジトリルートで`just`(引数なし)を実行してください。

### symlink(希望の形:コピーせず参照)

- **グローバル**(このrepo → `~/.agents`):

```bash
just link-global
```

> `just link-global` はGitのcommon directoryからmain checkoutを解決し、worktree内から実行しても
> home linkをmain checkoutへ向けます。`just verify-global` は全管理対象とinstruction bridgeのdriftを検出します。

共有ルールとスキルのリンクは`~/.agents/{rules,skills}`に作られます。Claude Codeでユーザー共通に使う場合は、`~/.claude/rules`と`~/.claude/skills`からそれぞれ`~/.agents/rules`と`~/.agents/skills`を参照する既存のリンクを使います。

Codexの`git-safety.rules`は、`~/.codex/rules`から`~/.agents/rules`を参照するリンクで読み込まれます。このリンクは`just link-global`の管理対象外です。`~/.codex/rules`を実ディレクトリとして運用している場合は、その中に`rules/git-safety.rules`をコピーしてCodexを再起動します。

プロジェクト単位で使う場合は、`rules/rust.md`、`rules/typescript.md`、`rules/three.md`を`<project>/.claude/rules/`に、`skills/commit-style/SKILL.md`を`<project>/.claude/skills/commit-style/`に実ファイルとしてコピーします。`typescript.md`は、シェルで`.ts`や`.tsx`に書き込む場合にも最初の書き込みに間に合うよう、セッション開始時に読み込みます。`just link-project`が取り込むルールはプロジェクト外へのリンクです。Claude Codeは外部リンクからは`paths:`のないルールだけを承認後に読み込みます。[Claude Code のルール共有仕様](https://code.claude.com/docs/en/memory#share-rules-across-projects-with-symlinks)

- **Codex固有**(`~/.codex/commands`を削除し、`~/.codex/prompts`を`~/.agents/commands`にsymlink):

```bash
just link-codex-prompts
```

- **プロジェクト**(`<project>/.agents`を起点に`.cursor/.codex/.claude`を接続):

```bash
just link-project /path/to/your-project
```

- このとき、デフォルトで`~/.agents/{skills,commands,rules}`の中身を`<project>/.agents/{...}`に「足りない分だけ」symlinkで取り込みます(**ローカルが優先**)。
- 特定のリポジトリのセッションでだけ読み込む個人用スキルは、[プロジェクト専用スキルの手順](skills/projects/README.md#プロジェクト内のセッションでだけ読み込む)で個別にリンクします。

### Orca bot専用スキル

[bots/manifest.json](bots/manifest.json)で、bot家の`bot.json`の`id`と導入するskillを指定します。表示名は任意の`note`に記録できます。試験導入ではLuster PM・Luster Tech Lead(Codex)とLuster Design Lead(Claude)を登録しています。別アカウントで動く窓口botも宣言に含め、そのbot自身が`--bot <id>`を付けて導入します。hooksが不要なスキルでは`hooks`を省きます。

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

メインチェックアウトから実行します。既定の検索先はOrcaがbot家を置く`~/.orca/bots`です(Orcaのアプリデータ`ORCA_USER_DATA_PATH`とは別の場所です)。個別の環境は`--bots-root /path/to/bots`で指定できます。

```sh
just plan-bot-skills --bot '<bot id>'
just link-bot-skills --bot '<bot id>'
just verify-bot-skills --bot '<bot id>'
just unlink-bot-skills --bot '<bot id>' --dry-run
just unlink-bot-skills --bot '<bot id>'
```

`--bot`を省略すると宣言内の全botが対象です。`verify-bot-skills`は宣言内のリンクやhook設定の差分を読み取り専用で検出します。botやskillを宣言から削除する場合は、既存の宣言で解除してから編集し、残すskillを再適用します。

bot家の`skills/<name>`からメインチェックアウトの`bots/skills/<name>`にリンクします。全体配布の`skills/`と他のプロジェクトにはリンクしません。hookを持つスキルは同じディレクトリの`scripts/install.ts`から`planHooks`を提供します。topic-chatの各ホストでの信頼設定は[topic-chat の手順](bots/skills/topic-chat/references/setup.md)を参照してください。

### Claude Code on the web

クラウドのセッションにはローカルの`~/.claude`が渡らないため、claude.ai/code の環境の**Setup script**に次を書きます(rootで、Claude Codeの起動前に走る)。

```bash
git clone --depth 1 https://github.com/posaune0423/dotagents.git ~/dotagents && ~/dotagents/scripts/cloud-setup.sh
```

`link-dotagents.sh --home --all --tool-links`に加えて`~/.claude/{skills,commands,rules}`を`~/.agents`へ繋ぎ、
`~/.claude/settings.json`に`cloud-setup.sh --refresh`(`git pull`)のSessionStart hookを登録します。
環境はsetupの結果をsnapshotして以降のセッションでsetup scriptを飛ばすため、更新はこのhookが取り込みます。
Gitに入っていないskill(`skills/projects/*`や`.git/info/exclude`のもの)とplugin(`enabledPlugins`)はクラウドには入りません。

### 同期(コピー)

※ symlinkの運用が基本ですが、`<project>/.agents`へ **コピー** したい場合は次のいずれかです。

```bash
just install /path/to/your-project
# または
./scripts/sync-agents.sh --target /path/to/your-project
```

### 検証

グローバル(`~/.agents` / `~/.codex` / `~/.claude` / `~/.gemini`の管理対象symlink。読み取りのみ):

```bash
just verify-global
```

プロジェクト:

```bash
just verify-project /path/to/your-project
```

## 通信が切れたときの再試行(Claude Code)

`claude/settings.template.json`の`env`にある次の4つを、使っている各プロファイルの`settings.json`へ追加すると、通信が切れてもターンが終わらず、復旧後に自動で続きます。起動中のセッションにも反映されます。設定前に止まったターンは再開しません。

| 変数                                                 | 値       | 役割                                                                                                      |
| ---------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_RETRY_WATCHDOG`                         | `1`      | `CLAUDE_CODE_MAX_RETRIES`の上限15回を外す                                                                 |
| `CLAUDE_CODE_MAX_RETRIES`                            | `1000`   | 既定の10回は約3分で尽きる。間隔は最長約40秒なので、1000回で約10時間待てる                                 |
| `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS`             | `180000` | 混雑(429 / 529)の待機を、watchdogなしの既定と同程度の3分に抑える                                          |
| `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS` | `60000`  | リセットまで1分を超える利用上限では、これまでどおりすぐに止める。未設定だとリセットまでターンが開いたまま |

接続できない間もターンは開いたままですが、リクエストがAPIに届かないためトークンは使いません。待つのをやめるときはチャットを中断します。5xxやタイムアウトなど、接続以外の一時的なエラーも同じ回数まで再試行します。
仕様は[Tune retry behavior](https://code.claude.com/docs/en/errors#tune-retry-behavior)を参照してください。

## Hook（Claude Code / Codex）

`claude/hooks/`に置き、`just link-global`で`~/.claude/hooks`にsymlinkします。登録は
`~/.claude/settings.json`の`hooks`で行い、こちらはhome固有設定なのでGit管理しません。

Codexのブランチ名ガードは`codex/hooks.json`から同じ`~/.claude/hooks/block-agent-branch-prefix.sh`を呼びます。
標準の`--tool-links`設定はCodexとClaudeのhooksディレクトリを両方linkするため、スクリプトを二重管理しません。
Codexだけで使うhookは`codex/hooks/*.sh`に置き、同じく`codex/hooks.json`に登録します。
Codex側では新しいフックを`/hooks`で確認・承認してから使います。

| hook                                      | event                                    | 役割                                                                                                      |
| ----------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `block-agent-branch-prefix.sh`            | PreToolUse (Bash)                        | `claude/` `codex/`等のagent名prefixを持つbranch作成を拒否                                                 |
| `block-pr-attribution.sh`                 | PreToolUse (Bash)                        | 本文に「Generated with Claude Code」フッターを含むPRの作成・編集(`gh pr create` / `gh pr edit`など)を拒否 |
| `block-protected-terms.ts`                | PreToolUse (Bash)                        | 公開・記録する内容の保護語を検査する。登録は`block-protected-terms.mjs`経由                               |
| `fix-ja-typography.ts`                    | PreToolUse (Write/Edit/apply_patch/Bash) | 書き込む日本語の表記を整える                                                                              |
| `redirect-foreground-waits.ts`            | PreToolUse (Bash)                        | 単独のCI監視を1回の状態確認に変更し、待機やファイル検索の次の手順を案内する                               |
| `user_prompt_submit_proactive_context.sh` | UserPromptSubmit(Codexのみ)              | `evidence-work`へのルーティング補助を追加コンテキストとして差し込む                                       |

`claude/hooks/`と`codex/hooks/`の`.sh`・`.ts`とこの表の対応は`just test-readme-hooks`(`just check`に含まれる)で検査します。

`redirect-foreground-waits.ts`は`shfmt`でBashの構文を解析します。Homebrewやmiseなど既知の場所に入った`gh`の単独の監視コマンドは1回の状態確認に変更します。パスで指定した`gh`と、Claude Codeのautoモードやplanモードでは、入力を保持して案内だけを加えます。続きの処理があるコマンド、合計30秒を超えるか上限のない`sleep`の待機ループ、`/`を対象にした`find`や`bfs`には、元の入力を保持して次の手順を案内します。構文を解析できない場合は元の入力を通します。Claude Codeには`claude/settings.template.json`の同名フックを利用中の設定に追加し、Codexでは`/hooks`で確認・承認します。

`fix-ja-typography.ts`は、`just check`とCIで使う[日本語表記チェッカー](scripts/ja-typography.ts)を呼び出します。
dotagentsの追跡対象Markdown(`ab/fixtures/`、symlink、`skills-lock.json`に記録した外部スキルを除く)は、`bun scripts/ja-typography.ts --check`で検査し、`--fix`で修正できます。
他のリポジトリでは、ルートに空の`.no-ja-typography`を置くとフックを無効にできます。
ファイル書き込みのフックは、作業ディレクトリが属するGitリポジトリの範囲で動きます。Gitを使わない場合は作業ディレクトリ以下が対象です。

- Claude CodeはMarkdownへの`Write`と、一意に一致する`Edit`の追加・置換テキストを処理します。auto modeでは入力を書き換えません。
- CodexはローカルMarkdownへの`apply_patch`のうち、新規ファイルと文脈が一意に一致する更新を処理します。
- 両ホストの`Bash`は、`git commit`のメッセージと`gh pr create` / `gh pr edit`のタイトル・本文を処理します。`&&`やパイプでつないだコマンド、`-m "$(cat <<'EOF' ... EOF)"`、引用符付きヒアドキュメント、固定の文字列に対応します。
- `--body-file`と`-F`は、同じコマンド内のヒアドキュメントで書くファイルなら書き込む本文を直します。既存のファイルは変更せず、直した本文を`--body` / `--message`で渡します。途中のコマンドがファイルを書き換える可能性があれば、そのまま通します。
- 変数やコマンド置換を含むメッセージ、スクリプトが同じコマンド内で生成する本文、チャットの返信は対象外です。移動先のディレクトリを特定できない`cd`を含むコマンドも、`.no-ja-typography`を確認できないためそのまま通します。
- 日本語と、インラインコード・強調・リンクの間の空白も詰めます。詰めると強調記号が効かなくなる箇所の空白は残します。
- 仮名を含むMarkdown本文を対象に、コード、リンク、パス、引用、frontmatter、Markdownの構造を保ちます。仮名のない文書や、修正でMarkdownの構造が変わる箇所はそのまま通します。

有効化するときは、更新したdotagentsのメインチェックアウトで`bun install --frozen-lockfile --ignore-scripts`を実行します。Claude Codeには`claude/settings.template.json`の該当フックを利用中の設定に追加し、Codexでは`/hooks`で確認・承認します。
依存パッケージか`shfmt`が見つからない場合、フックは何も直さず元の入力を通します。`just verify-global`がこの状態をエラーとして報告します。
[Claude Codeのフック仕様](https://code.claude.com/docs/en/hooks)と[Codexのフック仕様](https://developers.openai.com/codex/hooks)を参照してください。

`block-agent-branch-prefix.sh`の設計:

- **拒否リスト方式**(`claude|codex|gemini|cursor|copilot|devin|agent|ai`)。Git Flowの許可リストにすると、
  repository固有の命名規則がある場合に誤爆する。常に誤りと言えるagent prefixだけを弾く
- **作成のみを拒否**する。`git branch -d claude/old`の削除、`git checkout claude/existing`の切り替え、
  `--set-upstream-to=...`等の維持操作、`--list`等の参照は通す
- **gitの綴りは短形・長形の両方を見る**。`-c`だけでなく`--create`、`--force-create`、`--orphan`も
  作成なので、短形しか見ないと長形が抜け道になる
- **copyとrenameは最後の引数が宛先**。`git branch -c main claude/foo`で最初のoperandを読むと
  sourceの`main`を拾って新branchを見逃す
- **pushのrefspecは省略形も解釈する**。`git push origin claude/foo`、`HEAD:claude/foo`、`+claude/foo`は
  すべてremote branchの作成。`--delete`と`:claude/foo`(空source)は削除なので通す
- **quoteは解析前に除去**する。`git checkout -b "claude/foo"`はtokenizeでquoteが残り、
  anchoredなprefix一致が外れて抜け道になる
- **command wordがgit自身であることを要求**する。segment内の任意の位置の`git`を見ると
  `echo git checkout -b claude/foo`のような無害なコマンドを誤爆させる
- **heredocの本文は解析前に除去**する。skillやscriptを書くたびに、本文に含まれる
  forbidden commandの文字列で誤爆するため
- 事前フィルタ`if: "Bash(git *)"`は**使わない**。権限ルール構文は前方一致のみで、
  `cd /foo && git checkout -b claude/x`のように`git`で始まらない複合コマンドを取り逃す

検証は`just test-hooks`(61ケース。ブロックすべき形と、通すべき形の両方)。

## アカウント切り替え(Claude Code / Codex)

repositoryのowner(GitHubのuser / org)ごとに、使う`CLAUDE_CONFIG_DIR`と`CODEX_HOME`を切り替えます。
ownerはorigin remoteから取るので、`~/orca/workspaces/`や`.worktrees/`にあるworktreeでも元のorgで判定されます。
remoteが無いときは`<ghq root>/<host>/<owner>/`のパスで判定します。
Orca botのhomeのようにownerを持たないフォルダは、`path`でフォルダごとにアカウントを指定します。`path`は配下のフォルダにも効き、`route`より優先されます。複数の`path`に当てはまるときは、いちばん長いパスを使います。

対応表はhome固有の`~/.config/agent-accounts/config`に置きます(Git管理しない)。

```text
route acme client          # owner -> account
route * personal             # それ以外すべて
path client ~/.orca/bots/client-bot  # フォルダ（と配下）-> account
dir client claude /…/orca/claude-profiles/<id>/home
dir client codex /…/orca/codex-accounts/<id>/home
dir personal claude /…/orca/claude-profiles/<id>/home
dir personal codex /…/orca/codex-accounts/<id>/home
```

シェルでは、dotfilesの`conf.d/06_agent_accounts.fish`が`cd`のたびに`scripts/agent-account.sh`を呼び、環境変数を設定します。

Orcaプラグインのインストール手順とClaude Codeの**Command**に指定するパスは、[orca-account-router の README](https://github.com/posaune0423/orca-account-router#readme)にあります。

### ブラウザ操作の前の確認

Claude in Chromeの接続先は、Claude Code、Codex、通常のターミナルのどこからでも、`bun skills/browser-account-check/scripts/claude-browsers.ts`を実行して確認できます。ローカルのClaude CLIで取得したアカウントと、そのアカウントから現在見える拡張の表示名を返します。拡張自身のログイン情報とChromeのプロファイル名は一覧APIから取得できないため、出力は`null`です。

Claude in Chromeの呼び出しが失敗したときは、`skills/browser-account-check/scripts/chrome-recover.ts`がClaude Codeのhookとして原因を判定し、次の手をClaudeに渡します。Chromeが起動していなければ裏で起動し、古くなったdeviceIdのpinは対応が一意なときだけ付け替え、別アカウントにしか見えないブラウザは代用しません。同じ失敗がセッション内で2回続いたら`BLOCKED`を返し、所有者に確認する内容を1行で示します。hookの登録方法は[references/claude-hook.md](skills/browser-account-check/references/claude-hook.md)にあります。

ログイン済みの操作に使うブラウザは`bun skills/browser-account-check/scripts/pins.ts resolve --url <URL>`が決めます。`live` / `repaired`なら返った`deviceId`を選び、`blocked`なら理由(pinなし・候補が複数・アカウント不一致)を添えて止まります。

CodexのChromeコネクタを使う場合は、セッション内でChromeの応答を確認し、その接続IDに対応する`profileName`を照合します。Claude in ChromeとCodexの接続は個別に確認できます。プロファイルの登録方法、接続先が複数ある場合の選び方、取得できる項目は[browser-account-check](skills/browser-account-check/SKILL.md)にあります。

## 開発(formatter / linter / hooks)

devShellに入った状態(`nix develop`またはdirenv)で次を実行します。

```bash
just format
just lint
just check
```

ワンショットでdevShell経由だけ呼ぶ場合の例:

```bash
nix develop -c just format
nix develop -c just lint
nix develop -c just check
```

## 指示・skill変更の A/B 比較

グローバル指示やskillを変えるときは、変更前後を同じタスクセットで走らせて比べる。使い方、測るもの、隔離の方法は[`ab/README.md`](ab/README.md)。

```sh
just ab main .          # main と作業ツリーを比較
just ab main main --n 3 # ノイズフロア
```

## Evidence work のA/B評価

`evidence-work`は、専門概念、source-backed research、対象固有の原因診断、business/personal decisionをEvidenceへ接続するskillです。日常質問と実装taskは既存flowを維持します。

評価runnerは、対象skillを無効化した`control`、暗黙起動の`auto`、明示起動の`forced`を同一prompt・model・reasoning・tool条件で比較します。各runはread-onlyかつephemeralで、skill比較中はhookを無効にします。まずmodelを呼ばないplanを確認してください。

```bash
./skills/evidence-work/scripts/eval.ts --mode smoke --dry-run
./skills/evidence-work/scripts/eval.ts --mode full --dry-run
```

実行command:

```bash
# 8 case x control/auto/forced x 1回
./skills/evidence-work/scripts/eval.ts --mode smoke

# 24 case x control/auto x 3回。tokenとreview時間が大きいので重要変更時のみ
./skills/evidence-work/scripts/eval.ts --mode full

# autoで取りこぼしたcaseだけforcedで診断
./skills/evidence-work/scripts/eval.ts --mode forced --forced-cases direct-prop-amm,research-metaplanet

# skill本体とは別にautoとauto+hookを比較
./skills/evidence-work/scripts/eval.ts --mode hook
```

artifactはgit管理外の`data/evaluations/evidence-work/<run-id>/`へ保存されます。`comparison.md`はarm名を隠した状態で採点し、`arm-key.json`は採点後に開きます。`ratings.jsonl`を埋めた後、次のcommandで`summary.json`へ集計します。

```bash
./skills/evidence-work/scripts/eval.ts \
  --summarize-run data/evaluations/evidence-work/<run-id>
```

実際のObsidian・業務情報を使うcaseはcommitせず、`--private-cases <git管理外のJSONL>`で追加してください。通常の`--cases`は`privacy_class: sanitized`、`--private-cases`は`privacy_class: private`だけを受け付けます。高costなprivate caseを絞って比較する場合は、`--case-ids id-a,id-b`を指定すると、選択したcaseだけをmode既定のarmで実行できます。

## 仕様

- `.agents/`は **生成物** として扱います(手編集しない想定)。
- 同期は **片方向**(dotagents → target)です。
- 同期先でソース側に存在しないファイルは削除しません(安全側)。必要なら`--delete`を使ってください。
