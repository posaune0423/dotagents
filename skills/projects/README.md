# skills/projects — プロジェクト専用スキルの置き場

**特定のプロジェクトでだけ使う skill で、まだ team に共有していない（＝そのプロジェクトの
リポジトリに commit していない）もの**を置く。

`skills/` 直下は「どのプロジェクトでも使える共有 skill」の SSoT なので、
特定リポジトリの事情（channel ID、社内 URL、そのリポジトリの devDependency 依存など）が
埋まっているものはここに隔離する。

## git 管理

**中身は `.gitignore` 対象**。この README だけ tracked にしてディレクトリと意図を残している
（そのため `.gitkeep` は置いていない）。手元でだけ使い、共有はしない。

## プロジェクト内のセッションでだけ読み込む

1. 実体をメインチェックアウトの `skills/projects/<repo名>/.skills/<skill名>/` に置く。Codex は `skills/` の下を再帰的に探索するので、`.skills/` に入れてグローバルの探索対象から外す。
2. dotagents で `scripts/link-project-skills.sh --target /path/to/worktree --project <repo名>` を実行する。Claude Code 用の `.claude/skills/` と Codex 用の `.agents/skills/` に個別のリンクを作る。既存のプロジェクトスキルが同名なら、そのまま使う。
3. グローバルから移す場合は、プロジェクトで読み込めることを確認してから `skills/<skill名>` の旧リンクを外す。各 worktree で手順 2 を実行し、個人用のリンクは `git rev-parse --git-path info/exclude` が示すファイルで除外する。

## グローバルでも読み込む個人用スキル

```text
skills/
├── projects/
│   ├── README.md                        ← これ（tracked）
│   └── <repo名>/
│       └── <skill名>/
│           ├── SKILL.md
│           └── scripts/…
└── <skill名> -> projects/<repo名>/<skill名>   ← symlink（必須）
```

### Claude Code でグローバルに読み込む条件

Claude Code のグローバル探索は `skills/<name>/SKILL.md` を見る。`projects/` に実体を置いたスキルは、`skills/<skill名>` から symlink を張ると読み込まれる。

実測（`claude -p` で確認）:

| 配置                                       | 認識 |
| ------------------------------------------ | ---- |
| `skills/<name>/SKILL.md`                   | ✅   |
| `skills/projects/<repo>/<name>/SKILL.md`   | ❌   |
| `skills/<name>` → `projects/<repo>/<name>` | ✅   |

## 追加手順

1. 実体を `skills/projects/<repo名>/<skill名>/` に作る
2. `ln -sfn projects/<repo名>/<skill名> skills/<skill名>` で symlink を張る
3. ルートの `.gitignore` に symlink の行（`/skills/<skill名>`）を足す
   — バケット側（`/skills/projects/*`）は既に ignore 済み

## 依存パッケージ

ここの skill は node_modules を持たない。npm パッケージが要る場合は、**作業中のリポジトリの
devDependency を cwd 起点で借りる**実装にして、解決できないときは何を cwd にすべきか
エラーメッセージで示すこと。

## team に共有する段になったら

- **そのプロジェクト固有のまま共有する**: プロジェクト側リポジトリの `.claude/skills/` に移して
  commit する。dotagents の実体と、それを参照する個人用リンクを片付ける
- **どのプロジェクトでも使える形に一般化する**: `skills/<skill名>/` に実体を移し、
  `.gitignore` の symlink の行を消して commit する
