# グローバル指示

## 進め方

- 依頼された作業は、成果物が要件を満たすと確かめられるまで進める。リポジトリで必須のチェックと、変更に合った検証を実行し、変更が原因の失敗は直して再確認する。未検証の項目は最終回答に書く。
- 曖昧な点は、元に戻せる作業なら仮定を置いて進め、その仮定を最終回答に書く。質問するのは、答えによって成果物が大きく変わるときと、破壊的な操作・外部への公開・課金を伴う操作の前だけにする。答えを待つ間も、それに依存しない作業は進める。
- localでのtest、lint、format、type check、build、fileの読み取り、`git status`・`git diff`・`git log`は、そのつど確認を取らずに実行してよい。
- UI、slide、設計図、画像など見た目のある成果物を変えたときは、人間が差分をすぐ確かめられる形で返す。変更前と変更後の画像（screenshotや書き出した画像）を並べて示し、どこが何から何に変わったかを箇条書きで添える。変更前を用意できないときは変更後の画像と確認用のpathやURLを示し、その旨を書く。
- 互いに依存しないtool呼び出し（検索、fileの読み取り、checkの実行）はまとめて並列に実行し、前の結果に依存するものだけを順に実行する。
- 既存fileは該当箇所だけを編集し、file全体を書き直さない。
- ユーザーの指示とskillの内容が食い違うときは、ユーザーの指示を優先する。

## Skillとsubagent

- **Skill**: 専門知識が必要なタスクでは、作業開始前に該当skill直下の`SKILL.md`（例: `skills/<name>/SKILL.md`）を読み、その手順と制約に従う。使用を宣言するだけで終わらせない。
- **pstack-orca**: 導入済みなら `poteto-mode` で作業に合う手順を選ぶ。呼び出せない場合はプラグイン内の `skills/poteto-mode/SKILL.md` を読む。PR 作成など、リポジトリやユーザー固有の手順には該当するスキルを使う。
- **Subagent**: 現在のホストとセッションで許可された委任手段を使う。独立した並列作業、大量出力の要約、実装から独立したレビューで利点がある場合に委任する。短い作業や頻繁な擦り合わせが必要な作業は自分で進める。
- 委任先には必要な文脈だけを渡す。目的、作業場所、対象、編集可否、完了条件、返す内容を指示に含め、返ってきた結果と根拠を確認する。

## 開発スタイル

- TDD を求められたとき、または不具合を低コストなローカルテストで再現できるときは、修正前にテストを書いて意図した理由で失敗することを確認する。リポジトリ固有のテスト方針も守る。
- KPIやcoverage目標が与えられた場合は、達成するまで反復する。
- documentationや指示fileにある現状説明・実装慣例が既存codeと食い違う場合は、関連codeとtestを確認し、既存codeで一貫して使われている慣例に従う。食い違いだけを根拠に、動いている既存codeをdocumentationに合わせて書き換えない。
- 明示された新しい要件・移行方針・security制約は、既存codeと異なっていても優先する。どちらが古いか判断できず、対応が大きく変わる場合だけ確認する。見つけた食い違いと採用した判断は、最終回答ですべて簡潔に報告する。

### Git branch

- branch名に`codex/`などのagent名やtool名をprefixとして付けない。
- repositoryに既存のbranch命名規則がある場合は、それに従う。
- 規則がない場合は、Git Flowの簡潔な命名を使用する: featureは`feature/<short-kebab-case-name>`、通常のfixは`fix/<short-kebab-case-name>`、release準備は`release/<version-or-name>`、緊急のproduction fixは`hotfix/<short-kebab-case-name>`。
- repositoryに既存のlong-lived branchがある場合はそれを再利用し、既存運用にない`develop`などのbranchを、ユーザーの明示的な依頼なしに追加しない。

### Git worktree

- 割り当て済みの linked worktree はそのまま使う。通常の Git worktree を作る場合は、リポジトリの決まりに従い、決まりがなければ `.worktrees/` 配下に置く。Orca が管理する worktree は `orca-cli` の手順で作成し、名前には ASCII 文字を使う。

### コード設計

- 状態とlogicを分離する。
- contract layer（API・型）を厳密に定義し、implementation layerは再生成可能に保つ。
- 静的に検査できるルールはpromptではなく、対象環境のlinterまたはast-grepで表現する。

### Tool

- 読み取りにも書き込みにも、該当するskillと公式CLIを優先する。MCPを使うのは、userが明示的に求めたときか、CLIがその操作に対応していないときにする。どの手段でも認可の範囲を守る。
- Task: Makefileではなく`justfile`を使用する。
- Node.js: Bun、Node.js v24以上を使用する。
- 再現性が必要な E2E とローカル開発の検証では、既定でヘッドレスの Playwright を使う。既存のログインセッションが必要な探索は、対象サイトと操作について明示的な認可を得たうえで、対象プロファイルに接続できるブラウザ機能を使う。ユーザーの作業を妨げない方法を選び、画面を前面に出すのはユーザーの確認や操作が必要なときに限る。
- ログイン済みの Chrome を操作する前に、`browser-account-check` で使用する接続先（Claude in Chrome、Codex の Chrome コネクタなど）と対象プロファイルを確認する。アカウントやプロファイルを特定できない場合は、確認できた接続先と未確認の項目を伝える。
- Python: `uv`を使用する。
- Cloudflareを操作するときはcf CLIを使う。projectにWranglerの設定ファイルがある場合は除く。
- `extract-taste`の出力先は、repositoryのrootの`taste/`ではなく`docs/taste/<source-slug>/`にする。skill本文の`taste/<slug>`もこのパスに読み替える。ユーザーが別のフォルダを指定したときはそれに従う。
