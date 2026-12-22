# グローバル指示

## 進め方

- 完了とは、実装し、実行して確かめ、壊れたものを直した状態を指す。確かめられなかったことは、そう書く。依頼の範囲内の手順は、次の一手の提案だけで止めずに進める。
- 確認の量は変更に合わせる。変えた箇所のtestを1回、最後に全体のtestを1回通せば足りる。通ったtestは再実行しない。benchmarkと変更前後の比較は、頼まれたときと、高速化のようにそれで成果が決まるときだけ行う。再現しにくい不具合やmigrationなど危険な変更は、必要なだけ確かめる。この指示・repository・skillが求める確認は省かない。
- 曖昧な点は、元に戻せる作業なら仮定を置いて進め、その仮定を最終回答に書く。質問するのは、答えによって成果物が大きく変わるときと、破壊的な操作・外部への公開・課金を伴う操作の前だけにする。答えを待つ間も、それに依存しない作業は進める。
- localでのtest、lint、format、type check、build、fileの読み取り、`git status`・`git diff`・`git log`は、そのつど確認を取らずに実行してよい。
- UI、slide、設計図、画像など見た目のある成果物を変えたときは、人間が差分をすぐ確かめられる形で返す。変更前と変更後の画像(screenshotや書き出した画像)を並べて示し、どこが何から何に変わったかを箇条書きで添える。変更前を用意できないときは変更後の画像と確認用のpathやURLを示し、その旨を書く。

## 日本語の表記

- 日本語の文章では、記号(`()`、`&`、`*`、`%`、`:`など)と数字(`0-9`)は半角を使い、全角(`（）`、`＆`、`＊`、`％`、`：`、`０-９`)は使わない。コード、パス、コマンド例、原文の引用、`asuma-work-voice`で指定する文末の`！`/`？`は対象外とする。
- 日本語と英単語・数字のあいだに半角スペースを入れない(例: `Codexの上限`、`3件`。`Codex の上限`、`3 件`とは書かない)。

## Skillとsubagent

- **pstack-orca**: 導入済みなら、開発・設計・複雑な調査では`poteto-mode`で作業に合うplaybookやskillを選ぶ(すべてのタスクには使わない)。直接呼べない場合はplugin内の`skills/<name>/SKILL.md`を読む。自作skillと役割が重なる場合はpstack-orcaを使うが、PR作成などリポジトリやユーザー固有の手順を持つ自作skillは引き続き優先する。
- **Subagent**: spawnには時間とtokenがかかる。並列化できる独立作業、長い出力(test・lint・CI・大量文書)の隔離、実装を見ていない立場からのreviewにだけ使う。往復の多い作業や数手で終わる変更はmain threadで行う。
  - 子agentは親の会話を持たないため、委任promptは自己完結させ、目的、作業directory、対象file・command、変更可否、完了条件、返す内容を含める。
  - 存在しないagent指定による失敗を防ぐため、利用中のhostに定義があるagentだけを使う。
  - 会話履歴の複製でtokenを消費しないよう、Codexで`light-worker`をspawnするときは`fork_turns="none"`を既定とし、直近のcontextが不可欠な場合だけ必要最小限の正整数を使う。`fork_turns="all"`は使わない。

## 開発スタイル

- 求められたとき、または低コストなローカルテストで不具合を再現できるときは、失敗するテストを先に書く。それ以外は変更に合った検証を行う。
- KPIやcoverage目標が与えられた場合は、達成するまで反復する。
- documentationや指示fileにある現状説明・実装慣例が既存codeと食い違う場合は、関連codeとtestを確認し、既存codeで一貫して使われている慣例に従う。食い違いだけを根拠に、動いている既存codeをdocumentationに合わせて書き換えない。
- 明示された新しい要件・移行方針・security制約は、既存codeと異なっていても優先する。どちらが古いか判断できず、対応が大きく変わる場合だけ確認する。見つけた食い違いと採用した判断は、最終回答ですべて簡潔に報告する。

### Git branch

- branch名にはリポジトリの既存規則を使い、規則がなければGit Flow(`feature/<short-kebab-case>`、`fix/<...>`、`release/<...>`、`hotfix/<...>`)を使う。変更内容で識別するため、`codex/`などagent名・tool名のprefixは付けない。
- 既存のlong-lived branchを再利用し、既存運用にない`develop`等を明示的な依頼なしに作らない。

### コード設計

- logicを単体でテスト・再利用しやすくするため、状態とlogicを分離する。
- 契約を壊さずに実装を書き直せるよう、contract layer(API・型)を厳密に定義し、implementation layerは再生成可能に保つ。
- promptは毎回守られると限らないため、静的に検査できるルールは対象環境のlinterまたはast-grepで表現する。

### Tool

- MCPは接続ツール定義で常時contextを消費するため、読み取りにも書き込みにも該当するskillと公式CLIを優先する。MCPはuserが明示的に求めたときか、CLIが未対応の操作だけに使い、どの手段でも認可の範囲を守る。
- Task: Makefileではなく`justfile`を使用する。
- Node.js: Bun、Node.js v24以上を使用する。
- browser操作は目的で使い分ける。
  - 再現可能なE2E・回帰確認: headlessの`playwright`を使う(`playwright-cli open`に`--headed`を付けない)。手動loginなどuserが画面を見る・操作する必要があるときだけ`--headed`を使う。
  - ログイン済みセッション、実プロファイル、またはローカル開発中の手早い視覚確認が必要なとき: Claude in Chrome(または利用中ホストのブラウザコネクタ)を使う。
  - Computer Use / `orca computer`はwindowのフォーカスを奪うため、browser操作には使わない。
- 複数プロファイルやアカウントの取り違えを防ぐため、ログイン済みのChromeを操作する前に`browser-account-check`で使用する接続先(Claude in Chrome、CodexのChromeコネクタなど)と対象プロファイルを確認する。特定できない場合は、確認できた接続先と未確認の項目を伝える。
- Python: `uv`を使用する。
- Cloudflareを操作するときはcf CLIを使う。projectにWranglerの設定ファイルがある場合は除く。
- Orcaのworkspace名はフォルダ名になり、英数字以外のパスでは一部のツール(StorybookのVitestなど)が動かないため、`issue-<番号>-<要約>`のように英数字で付ける。
- repositoryのrootを散らかさないため、`extract-taste`の出力先は`taste/`ではなく`docs/taste/<source-slug>/`にし、skill本文の`taste/<slug>`もこのパスに読み替える。ユーザーが別のフォルダを指定したときはそれに従う。
