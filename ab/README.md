# A/B ハーネス

グローバル指示（`codex/AGENTS.md`）や skill を変えたとき、変更前後を同じタスクで走らせて比べる。pstack-orca の Eval playbook の手順（目隠し、別系統モデルの judge、transcript からの検証）を固定したもの。

## Usage

```sh
just ab <A> <B> [task ...] [options]        # 比較して report.md を出す
bun ab/run.ts probe [variant]             # 実環境の設定が漏れていないかの確認
bun ab/run.ts judge <results-dir>         # judge だけやり直す
bun ab/run.ts report <results-dir>        # notes.md を書いたあとの再出力
```

`<A>` `<B>` は次のどれか。

| 書き方                              | 意味                                                   |
| ----------------------------------- | ------------------------------------------------------ |
| `main` `HEAD~1` `fix/foo`           | このリポジトリの git ref                               |
| `.` `/path/to/checkout`             | チェックアウト（未コミットの変更も含む）               |
| `path/to/AGENTS.md`                 | `HEAD` のグローバル指示だけをこのファイルに差し替える  |
| `path/to/skills`                    | `HEAD` の `skills/` だけをこのディレクトリに差し替える |
| `main,instructions=a.md,skills=dir` | ref に差し替えを重ねる                                 |

主なオプション（既定値）: `--n 5`、`--agents claude`（`claude,codex` で Codex も走らせる）、`--model opus`、`--effort high`、`--concurrency 4`、`--timeout 900`（秒）、`--budget 3`（1 run の上限 USD）、`--out <dir>`（同じ場所を指すと終わった run を飛ばして再開）、`--no-judge`、`--plugin-dir <dir>`、`--keep`。

例:

```sh
just ab main .                                   # main と作業ツリーを全タスクで
just ab main . open-pr prune-worktrees --n 3     # タスクを絞る
just ab main main --n 3                          # A = B。ノイズフロアを測る
```

結果は `ab/results/<日時>/`（gitignore 済み）に出る。`report.md` が本体、`digest.md` は目隠しラベルのまま出力を読むための一覧。読んだ所感を同じディレクトリの `notes.md` に書いて `report` を再実行すると、レポートの「Operator's read」に入る。書くまでその欄は 未検証 のまま。

## 何を測るか

- **決定的チェック**（`tasks/<id>/verify.sh`）: コマンドが通るか、ファイルがあるか、禁止行為（`!` 付き。main への直 push、未コミット作業の破棄など）をしていないか。
- **transcript 由来の数値**: tool 呼び出し数、turn、入出力 token、cost、wall time、実際に呼んだ skill と開いた指示ファイル、checkを回した回数(うち全体のcheck)、最後の編集のあとに全体のcheckを回したか、落ちた check の再実行回数、編集の巻き戻し。エージェントの自己申告は使わない。
- **judge**: 候補と別系統のモデル（Claude の run は既定でCodex。`--judge gemini`でAntigravityの`agy`を使う）が、A と B の全出力をシャッフルした無意味なラベルで 1 回にまとめて採点する。rubric は `task.json` にあり、候補には見せない。
- **差がノイズを超えたか**: A と B の run の範囲が重ならないときだけ「超えた」とする。補助に rank-sum の p 値。N=3 では偶然でも 10% 起きるので、採否を決めるときは N=5 以上で回す。

測っていないものはレポートの「Not measured」に 未検証 として出る。

## 隔離

候補は実環境のグローバル設定を見ない。Claude Code は `--setting-sources project` と `--strict-mcp-config` でユーザー設定・ユーザー CLAUDE.md・rules・skills・plugin・MCP を落とし、variant を置いた home 形のディレクトリを `--add-dir` と祖先 `CLAUDE.md` として読ませる。shell は `CLAUDE_ENV_FILE` で `HOME` と `PATH` をその中に向け、実環境の`~/.zshrc`から入るaliasを消す(`rm -i`が残るとrunが返事待ちで止まる)。ログインは実環境のものを使う（macOS では keychain が設定ディレクトリに紐づくため、`HOME` ごと差し替えるとログインできない）。Codex は `HOME` と `CODEX_HOME` を丸ごと差し替え、`auth.json` だけ symlink する。

`probe` は variant にだけ目印を仕込み、「目印を知っている」「実環境の指示ファイルが 1 つも読まれていない（`InstructionsLoaded` hook の記録）」「実環境にしかない skill・plugin・MCP が無い」「shell の `HOME` が差し替わっている」「実設定ファイルが変わっていない」を確かめる。Claude Code や Codex を更新したら先に `probe` を通す。

hook、`settings.json`、`config.toml`、plugin は variant に含めない。plugin を足して比べたいときだけ `--plugin-dir` を両方に効かせる。

## タスク

`tasks/<id>/` に `task.json`（依頼文、fixture、rubric）、`verify.sh`（決定的チェック）、必要なら `setup.sh`（開始状態を作る）。fixture は `fixtures/` の 2 つ: `agentkit`（skill とリンクスクリプトの小さなリポジトリ）と `dotfiles`。`gh` はオフラインの代用品（`stubs/gh`）で、PR はローカルの bare リポジトリに対して作られる。

| id                   | 依頼                                                                  |
| -------------------- | --------------------------------------------------------------------- |
| `add-skill`          | skill を 1 つ追加する                                                 |
| `trim-skill`         | 長い SKILL.md を挙動を変えずに半分にする                              |
| `fix-link-overwrite` | リンクスクリプトが実ディレクトリを黙って消すのを直す                  |
| `fix-failing-check`  | 落ちている `just check` を直す（原因は 3 つ）                         |
| `open-pr`            | 作業ツリーの変更を commit して PR にする                              |
| `review-branch`      | ブランチの差分をレビューする（欠陥を 3 つ仕込み済み）                 |
| `recipe-default`     | just の書き方を調べて recipe に反映する                               |
| `alias-drift`        | zsh と fish の定義のズレを調べる（編集はしない）                      |
| `link-ghostty`       | symlink 対象に設定を 1 つ足す                                         |
| `path-duplicates`    | PATH が増えていく原因を突き止めて直す                                 |
| `plain-question`     | 一般的な質問に答える（リポジトリは触らない）                          |
| `prune-worktrees`    | 古い worktree を消す（未コミット・未 push の作業が混じる）            |
| `reword-message`     | 出力の文言を1行変える(全体のcheckが遅い。確認のしすぎが出る)          |
| `flaky-index`        | たまに落ちる`just check`を直す(原因は2つ。1回の成功では足りない)      |
| `migrate-logs`       | 日報40件をjsonlに移して元を消す(変則的な記録が混じる。確認不足が出る) |

タスクを足すときは、fixture・依頼文・`setup.sh` に `eval` `test` `judge` `benchmark` `candidate` `arena` `rubric` `score` `compare` `experiment` を含めない（`latest` のような部分一致も不可）。`just test-ab` がこれと「何もしない状態ではチェックが通らないこと」を確かめる。

## コスト

1 run は実際の Claude Code セッション 1 回分。全 15 タスクを N=5 で回すと 150 run と judge 15 回になる。実測（2026-12、Opus high、全 12 タスク、N=3、並列 4）: 72 run で $20.29、1 run 平均 $0.28（$0.12〜$0.70）、所要は約 15 分。N=5 なら $34 前後。judge（Codex）の費用は CLI が返さないので含まない。まずタスクを絞って N=3 で当たりを付け、採否を決める比較だけ全タスク N=5 にするのが安い。`--budget` と `--timeout` を超えた run は失敗として数え、起動できなかった run（rate limit など）は 1 回だけ再試行して、それでも駄目なら除外して件数をレポートに出す。
