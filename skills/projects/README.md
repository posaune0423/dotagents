# skills/projects — プロジェクト専用スキルの置き場

新規のbot専用スキルは[botの配布手順](../../README.md#orca-bot-only-skills)を使う。このディレクトリは既存の依存があるスキルのために残している。`just link-project`の共有インポートからは除外し、既存の個別スキルは以下の手順でリンクする。

**特定のプロジェクトでだけ使うskillで、まだteamに共有していない(=そのプロジェクトの
リポジトリにcommitしていない)もの**を置く。

`skills/`直下は「どのプロジェクトでも使える共有 skill」のSSoTなので、
特定リポジトリの事情(channel ID、社内URL、そのリポジトリのdevDependency依存など)が
埋まっているものはここに隔離する。

## git管理

**中身は`.gitignore`対象**。このREADMEだけtrackedにしてディレクトリと意図を残している
(そのため`.gitkeep`は置いていない)。手元でだけ使い、共有はしない。

## プロジェクト内のセッションでだけ読み込む

1. 実体をメインチェックアウトの`skills/projects/<repo名>/.skills/<skill名>/`に置く。Codexは`skills/`の下を再帰的に探索するので、`.skills/`に入れてグローバルの探索対象から外す。
2. dotagentsで`scripts/link-project-skills.sh --target /path/to/worktree --project <repo名>`を実行する。Claude Code用の`.claude/skills/`とCodex用の`.agents/skills/`に個別のリンクを作る。Gitの`info/exclude`にリンクのパスを登録する。既存のプロジェクトスキルが同名なら、そのまま使う。
3. グローバルから移す場合は、移行先に準備用のコピーを置き、元のスキルを読み込める状態で切り替えを検証する。必要なworktreeすべてにリンクを作り、新規worktreeでも通常起動でプロジェクト側のスキルを読み込めることを確認してから、グローバル側の旧リンクや旧ディレクトリを外す。切り戻す場合は先にグローバル側の配置を復元する。

### Orcaのworktreeに自動でリンクする

- **作成済み**のworktreeは、対象リポジトリごとに`scripts/link-project-skills.sh --target /path/to/primary-checkout --project <repo名> --existing-under /path/to/orca/workspaces/<repo名>`を一度実行する。Gitに登録済みで、その親ディレクトリ配下にある同一リポジトリのworktreeが対象。
- **新規作成**では、OrcaのリポジトリごとのローカルSetup Scriptに下記を追加する。`Run by default`と`Wait for setup`を選ぶ。既存のローカルsetupコマンドは残し、共有の`orca.yaml`も実行する場合は`Run both`を選ぶ。自動化で新規作成する場合はsetupを明示的に`run`にする。Setupをスキップしたworktreeには作成済み向けのコマンドを実行できる。[Orca のセットアップ仕様](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/orca-yaml.mdx)

```bash
bash /path/to/main/dotagents/scripts/link-project-skills.sh --target "$ORCA_WORKTREE_PATH" --project project-bucket
```

Orcaの設定はリポジトリごとに一度必要。Gitの`post-checkout`を使う構成ならGit CLIでの新規作成も対象になるが、`core.hooksPath`が指す先への組み込みと既存フックとの合成が必要になる。作成済みworktreeへの一括リンクはいずれの方式でも必要。[Git フックの仕様](https://git-scm.com/docs/githooks)

## 配置

```text
skills/
├── projects/
│   ├── README.md                        ← これ（tracked）
│   └── <repo名>/
│       ├── .skills/
│       │   └── <プロジェクト専用skill名>/
│       │       └── SKILL.md
│       └── <グローバルskill名>/
│           └── SKILL.md
└── <グローバルskill名> -> projects/<repo名>/<グローバルskill名>
```

## グローバルでも読み込む個人用スキル

### Claude Codeでグローバルに読み込む条件

Claude Codeのグローバル探索は`skills/<name>/SKILL.md`を見る。`projects/`に実体を置いたスキルは、`skills/<skill名>`からsymlinkを張ると読み込まれる。

実測(`claude -p`で確認):

| 配置                                       | 認識 |
| ------------------------------------------ | ---- |
| `skills/<name>/SKILL.md`                   | ✅   |
| `skills/projects/<repo>/<name>/SKILL.md`   | ❌   |
| `skills/<name>` → `projects/<repo>/<name>` | ✅   |

### グローバル用スキルの追加手順

1. 実体を`skills/projects/<repo名>/<skill名>/`に作る
2. `ln -sfn projects/<repo名>/<skill名> skills/<skill名>`でsymlinkを張る
3. dotagentsのローカルなGit除外設定(`git rev-parse --git-path info/exclude`)に`/skills/<skill名>`を追加する。実体は`/skills/projects/*`で除外済み。

## 依存パッケージ

ここのskillはnode_modulesを持たない。npmパッケージが要る場合は、**作業中のリポジトリの
devDependencyをcwd起点で借りる**実装にして、解決できないときは何をcwdにすべきか
エラーメッセージで示すこと。

## teamに共有する段になったら

- **そのプロジェクト固有のまま共有する**: プロジェクト側リポジトリの`.claude/skills/`に移して
  commitする。dotagentsの実体と、それを参照する個人用リンクを片付ける
- **どのプロジェクトでも使える形に一般化する**: `skills/<skill名>/`に実体を移し、
  ローカルなGit除外設定から旧リンクのパスを消してcommitする
