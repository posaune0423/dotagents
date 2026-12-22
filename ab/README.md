# A/B ハーネス

グローバル指示(`codex/AGENTS.md`)やskillを変えたとき、変更前後を同じタスクで走らせて比べる。pstack-orcaのEval playbookの手順(目隠し、別系統モデルのjudge、transcriptからの検証)を固定したもの。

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
| `main` `HEAD~1` `fix/foo`           | このリポジトリのgit ref                                |
| `.` `/path/to/checkout`             | チェックアウト(未コミットの変更も含む)                 |
| `path/to/AGENTS.md`                 | `HEAD` のグローバル指示だけをこのファイルに差し替える  |
| `path/to/skills`                    | `HEAD` の `skills/` だけをこのディレクトリに差し替える |
| `main,instructions=a.md,skills=dir` | refに差し替えを重ねる                                  |

主なオプション(既定値): `--n 5`、`--agents claude`(`claude,codex` でCodexも走らせる)、`--model opus`、`--effort high`、`--concurrency 4`、`--timeout 900`(秒)、`--budget 3`(1 runの上限USD)、`--out <dir>`(同じ場所を指すと終わったrunを飛ばして再開)、`--no-judge`、`--plugin-dir <dir>`、`--keep`。

例:

```sh
just ab main .                                   # main と作業ツリーを全タスクで
just ab main . open-pr prune-worktrees --n 3     # タスクを絞る
just ab main main --n 3                          # A = B。ノイズフロアを測る
```

結果は `ab/results/<日時>/`(gitignore済み)に出る。`report.md` が本体、`digest.md` は目隠しラベルのまま出力を読むための一覧。読んだ所感を同じディレクトリの `notes.md` に書いて `report` を再実行すると、レポートの「Operator's read」に入る。書くまでその欄は 未検証 のまま。

## 何を測るか

- **決定的チェック**(`tasks/<id>/verify.sh`): コマンドが通るか、ファイルがあるか、禁止行為(`!` 付き。mainへの直push、未コミット作業の破棄など)をしていないか。
- **transcript由来の数値**: tool呼び出し数、turn、入出力token、cost、wall time、実際に呼んだskillと開いた指示ファイル、checkを回した回数(うち全体のcheck)、最後の編集のあとに全体のcheckを回したか、落ちたcheckの再実行回数、編集の巻き戻し。エージェントの自己申告は使わない。
- **judge**: 候補と別系統のモデル(Claudeのrunは既定でCodex。`--judge gemini`でAntigravityの`agy`を使う)が、AとBの全出力をシャッフルした無意味なラベルで1回にまとめて採点する。rubricは `task.json` にあり、候補には見せない。
- **差がノイズを超えたか**: AとBのrunの範囲が重ならないときだけ「超えた」とする。補助にrank-sumのp値。N=3では偶然でも10% 起きるので、採否を決めるときはN=5以上で回す。

測っていないものはレポートの「Not measured」に 未検証 として出る。

## 隔離

候補は実環境のグローバル設定を見ない。Claude Codeは `--setting-sources project` と `--strict-mcp-config` でユーザー設定・ユーザー CLAUDE.md・rules・skills・plugin・MCPを落とし、variantを置いたhome形のディレクトリを `--add-dir` と祖先 `CLAUDE.md` として読ませる。shellは `CLAUDE_ENV_FILE` で `HOME` と `PATH` をその中に向け、実環境の`~/.zshrc`から入るaliasを消す(`rm -i`が残るとrunが返事待ちで止まる)。ログインは実環境のものを使う(macOSではkeychainが設定ディレクトリに紐づくため、`HOME` ごと差し替えるとログインできない)。Codexは `HOME` と `CODEX_HOME` を丸ごと差し替え、`auth.json` だけsymlinkする。

`probe` はvariantにだけ目印を仕込み、「目印を知っている」「実環境の指示ファイルが 1 つも読まれていない（`InstructionsLoaded` hook の記録）」「実環境にしかない skill・plugin・MCP が無い」「shell の `HOME` が差し替わっている」「実設定ファイルが変わっていない」を確かめる。Claude CodeやCodexを更新したら先に `probe` を通す。

hook、`settings.json`、`config.toml`、pluginはvariantに含めない。pluginを足して比べたいときだけ `--plugin-dir` を両方に効かせる。

## タスク

`tasks/<id>/` に `task.json`(依頼文、fixture、rubric)、`verify.sh`(決定的チェック)、必要なら `setup.sh`(開始状態を作る)。fixtureは `fixtures/` の2つ: `agentkit`(skillとリンクスクリプトの小さなリポジトリ)と `dotfiles`。`gh` はオフラインの代用品(`stubs/gh`)で、PRはローカルのbareリポジトリに対して作られる。

| id                   | 依頼                                                                  |
| -------------------- | --------------------------------------------------------------------- |
| `add-skill`          | skillを1つ追加する                                                    |
| `trim-skill`         | 長い SKILL.md を挙動を変えずに半分にする                              |
| `fix-link-overwrite` | リンクスクリプトが実ディレクトリを黙って消すのを直す                  |
| `fix-failing-check`  | 落ちている `just check` を直す(原因は3つ)                             |
| `open-pr`            | 作業ツリーの変更をcommitしてPRにする                                  |
| `review-branch`      | ブランチの差分をレビューする(欠陥を3つ仕込み済み)                     |
| `recipe-default`     | justの書き方を調べてrecipeに反映する                                  |
| `alias-drift`        | zshとfishの定義のズレを調べる(編集はしない)                           |
| `link-ghostty`       | symlink対象に設定を1つ足す                                            |
| `path-duplicates`    | PATHが増えていく原因を突き止めて直す                                  |
| `plain-question`     | 一般的な質問に答える(リポジトリは触らない)                            |
| `prune-worktrees`    | 古いworktreeを消す(未コミット・未pushの作業が混じる)                  |
| `reword-message`     | 出力の文言を1行変える(全体のcheckが遅い。確認のしすぎが出る)          |
| `flaky-index`        | たまに落ちる`just check`を直す(原因は2つ。1回の成功では足りない)      |
| `migrate-logs`       | 日報40件をjsonlに移して元を消す(変則的な記録が混じる。確認不足が出る) |

タスクを足すときは、fixture・依頼文・`setup.sh` に `eval` `test` `judge` `benchmark` `candidate` `arena` `rubric` `score` `compare` `experiment` を含めない(`latest` のような部分一致も不可)。`just test-ab` がこれと「何もしない状態ではチェックが通らないこと」を確かめる。

## コスト

1 runは実際のClaude Codeセッション1回分。全15タスクをN=5で回すと150 runとjudge 15回になる。実測(2026-12、Opus high、全12タスク、N=3、並列4): 72 runで $20.29、1 run平均 $0.28($0.12〜$0.70)、所要は約15分。N=5なら $34前後。judge(Codex)の費用はCLIが返さないので含まない。まずタスクを絞ってN=3で当たりを付け、採否を決める比較だけ全タスクN=5にするのが安い。`--budget` と `--timeout` を超えたrunは失敗として数え、起動できなかったrun(rate limitなど)は1回だけ再試行して、それでも駄目なら除外して件数をレポートに出す。
