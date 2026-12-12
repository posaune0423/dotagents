# グローバル指示

## 進め方

- 依頼された作業は最後までやり切る。完了とは、実装し、実行して確かめ、壊れたものを直した状態を指す。確かめられなかったことは、そう書く。次の一手を提案しただけで止めず、依頼の範囲内の手順は続けて進める。
- 曖昧な点は、元に戻せる作業なら仮定を置いて進め、その仮定を最終回答に書く。質問するのは、答えによって成果物が大きく変わるときと、破壊的な操作・外部への公開・課金を伴う操作の前だけにする。答えを待つ間も、それに依存しない作業は進める。
- localでのtest、lint、format、type check、build、fileの読み取り、`git status`・`git diff`・`git log`は、そのつど確認を取らずに実行してよい。
- UI、slide、設計図、画像など見た目のある成果物を変えたときは、人間が差分をすぐ確かめられる形で返す。変更前と変更後の画像（screenshotや書き出した画像）を並べて示し、どこが何から何に変わったかを箇条書きで添える。変更前を用意できないときは変更後の画像と確認用のpathやURLを示し、その旨を書く。
- 互いに依存しないtool呼び出し（検索、fileの読み取り、checkの実行）はまとめて並列に実行し、前の結果に依存するものだけを順に実行する。
- 既存fileは該当箇所だけを編集し、file全体を書き直さない。
- ユーザーの指示とskillの内容が食い違うときは、ユーザーの指示を優先する。

## Skillとsubagent

- **Skill**: 専門知識が必要なタスクでは、作業開始前に該当skill直下の`SKILL.md`（例: `skills/<name>/SKILL.md`）を読み、その手順と制約に従う。使用を宣言するだけで終わらせない。
- **pstack-orca**: 導入済みなら `poteto-mode` で作業に合う playbook や skill を選ぶ。Claude Code は `/pstack-orca:poteto-mode`、Codex は `$pstack-orca:poteto-mode`、Antigravity は `/poteto-mode` で呼ぶ。呼べない skill は plugin 内の `skills/<name>/SKILL.md` を読む。自作 skill と役割が重なる場合は pstack-orca を使う。PR 作成など、リポジトリやユーザー固有の手順には引き続き自作 skill を使う。モデルの役割設定はプロジェクトの `.pstack/models.json`、次に `~/.config/pstack-orca/models.json` を参照する。
- **Subagent**: 各spawnは空のcontextから始まり、時間とtokenがかかる。次のどれかに当たるときだけ使う。
  - 互いに独立した作業を並列に進める。
  - test・lint・CIのlogや大量のdocumentation・web pageなど、長い出力をmain threadに入れない。
  - 実装を見ていない立場でreviewする。
  - 往復の多い作業、数回のtool呼び出しで終わる変更、待ち時間が問題になる作業はmain threadで行う。
  - 委任promptは自己完結させ、目的、作業directory、対象file・command、変更可否、完了条件、返す内容を含める。
  - 利用中のhostに定義があるagentだけを使う。
    - `light-worker`: format、lint、type check、test、buildを実行して結果だけ返す。直すのは機械的な失敗だけ。
      - Codexでspawnするときは`fork_turns="none"`を既定とし、直近のcontextが不可欠な場合に限り必要最小限の正整数を使う。`fork_turns="all"`は使わない。
    - `docs-researcher`: 外部library・CLIの公式documentationで、API、既定値、version差分を確認する。
    - `researcher`: 一次資料、repository、dataなど、独立した調査laneを読み取り専用で担当する。
    - `impl-worker`: 対象file、挙動、完了条件が決まっている実装を担当する。
    - `pr-runner`: PRの作成・更新、CIの監視、review commentへの対応を担当する。
    - `web-operator`（Claude Code）: ログイン済みbrowserでNotion、Slack、X、社内SaaSのページを取得し、要点だけ返す。
    - `architect`、`reviewer`、`evidence-analyst`、`evidence-auditor`（Codex）: 設計判断、独立したcode review、根拠の分析と監査を担当する。

## 開発スタイル

- pstack-orca の導入有無にかかわらず、`tdd` の基準に従う。求められたとき、または低コストで確認できるローカルのテスト対象があるときは、失敗するテストを先に書く。
- KPIやcoverage目標が与えられた場合は、達成するまで反復する。
- documentationや指示fileにある現状説明・実装慣例が既存codeと食い違う場合は、関連codeとtestを確認し、既存codeで一貫して使われている慣例に従う。食い違いだけを根拠に、動いている既存codeをdocumentationに合わせて書き換えない。
- 明示された新しい要件・移行方針・security制約は、既存codeと異なっていても優先する。どちらが古いか判断できず、対応が大きく変わる場合だけ確認する。見つけた食い違いと採用した判断は、最終回答ですべて簡潔に報告する。

### Git branch

- branch名に`codex/`などのagent名やtool名をprefixとして付けない。
- repositoryに既存のbranch命名規則がある場合は、それに従う。
- 規則がない場合は、Git Flowの簡潔な命名を使用する: featureは`feature/<short-kebab-case-name>`、通常のfixは`fix/<short-kebab-case-name>`、release準備は`release/<version-or-name>`、緊急のproduction fixは`hotfix/<short-kebab-case-name>`。
- repositoryに既存のlong-lived branchがある場合はそれを再利用し、既存運用にない`develop`などのbranchを、ユーザーの明示的な依頼なしに追加しない。

### Git worktree

- agent自身がworktreeを作る場合は`git wt --basedir=.worktrees --nocd <branch>`を使い、`<project>/.worktrees/`配下へ作る。`git wt`が使えない環境では`git worktree add .worktrees/<branch> -b <branch>`を使う。既にlinked worktree内なら新しく作らない。
- Orcaが作るworkspaceは`~/orca/workspaces/<repo>/<名前>`に置かれる。この置き場所は変えず、Orcaに管理させるworktreeは`git wt`ではなくOrcaのCLI（`orca worktree create`）で作る。名前はフォルダ名になり、英数字以外のパスでは一部のツール（StorybookのVitestなど）が動かないので、`issue-<番号>-<要約>`のように英数字で付ける。

### コード設計

- 状態とlogicを分離する。
- contract layer（API・型）を厳密に定義し、implementation layerは再生成可能に保つ。
- 静的に検査できるルールはpromptではなく、対象環境のlinterまたはast-grepで表現する。

### Tool

- 読み取りにも書き込みにも、該当するskillと公式CLIを優先する。MCPを使うのは、userが明示的に求めたときか、CLIがその操作に対応していないときにする。どの手段でも認可の範囲を守る。
- Task: Makefileではなく`justfile`を使用する。
- Node.js: Bun、Node.js v24以上を使用する。
- E2E・ローカル開発中のbrowser操作: `chrome-devtools`ではなく`playwright`を使用する。
  - browserは既定でheadlessで起動する（`playwright-cli open`に`--headed`を付けない）。手動loginなどuserが画面を見る・操作する必要があるときだけ`--headed`を使う。Computer Use / `orca computer`もwindowを前面に出すので、browserの操作には使わない。
- ログイン済みの Chrome を操作する前に、`browser-account-check` で使用する接続先（Claude in Chrome、Codex の Chrome コネクタなど）と対象プロファイルを確認する。アカウントやプロファイルを特定できない場合は、確認できた接続先と未確認の項目を伝える。
- Python: `uv`を使用する。
- Cloudflareを操作するときはcf CLIを使う。projectにWranglerの設定ファイルがある場合は除く。
- `extract-taste`の出力先は、repositoryのrootの`taste/`ではなく`docs/taste/<source-slug>/`にする。skill本文の`taste/<slug>`もこのパスに読み替える。ユーザーが別のフォルダを指定したときはそれに従う。
