# 共通キューへの切り替え

## インストール

マージ後、メインチェックアウトで実行する。`just link-global`はスキル一式を`~/.agents/skills`にリンクする。ClaudeとCodexは既存のスキルリンクで同じ`SKILL.md`を参照する。シェルの起動設定で次の`PATH`を使う。実行時にはBunとGitが必要。

```sh
git switch main
git pull --ff-only origin main
just link-global
export PATH="$HOME/.agents/skills/heavy-job-queue/bin:$PATH"
command -v heavy-job
heavy-job --help
```

ジョブ状態は`~/.local/state/heavy-job`にある。同じmacOSユーザーの全リポジトリとエージェントでこのパスを共有する。`HEAVY_JOB_STATE`は隔離テスト用の上書き。ホスト予算の初期値はCPU 4枠と4096MiB。

### Macのクラッシュ・再ログインから自動復旧する

キューが空の状態で、オーナーのmacOSセッションから1回設定する。LaunchAgentは永続化されたキューに仕事があると起動する。ログイン時も復旧を試み、キューを処理し終えたプロセスは終了する。

```sh
heavy-job status
mkdir -p "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/local.dotagents.heavy-job.plist"
(umask 077 && heavy-job launchd-plist > "$plist")
plutil -lint "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
heavy-job configure --cpu 4 --memory-mib 4096 --launchd
heavy-job recover
```

LinuxとLaunchAgent設定前のMacでは、投入時にrunnerを起動する。`heavy-job recover`でクラッシュ後の復旧を開始できる。手動運用へ戻す場合は、空になってから`heavy-job configure --cpu 4 --memory-mib 4096`を実行し、`launchctl bootout "gui/$(id -u)/local.dotagents.heavy-job"`でLaunchAgentを外す。

## 既存の同期呼び出しを移す

1. 切り替えを担当するオーナーが、各タスク入口で新規の旧ラッパー起動を止める。開始済みジョブと旧ロックを待っている呼び出しは元の引数、環境、完了経路のまま処理する。
2. オーナーが旧ラッパーと旧ロック全レーンを確認する。開始済みと待機中の両方が0件になった時点で切り替える。レーンのロックファイルは既存のパスのまま保つ。

   ```sh
   ps -axo pid=,ppid=,command= | rg '[h]eavy\.sh|[l]ockf'
   ```

3. 同期の呼び出し元を`heavy-job run --class light -- <command> <args...>`へ切り替える。参照する環境変数は`--env NAME`で渡す。呼び出し元は従来と同じ終了コードを受け取る。標準出力と標準エラーは同じログに入り、終了時にまとめて返る。標準入力に依存するコマンドは、入力ファイルを渡す形に変更する。
4. 同期の呼び出し元で成功と失敗を1回ずつ試す。ターンを終了できる入口を`heavy-job task`に切り替える。戻す場合も共通キューが空になるまで待ち、同じ順番で切り替える。

## 普段のコマンドを入口にする

リポジトリの`justfile`、package scriptなど、利用者が既に打つ公開タスクから`heavy-job task`を呼ぶ。CIも同じタスク名を実行する。CIは`CI=true`で同じコマンドを直接実行し、その終了コードを返す。OrcaのClaudeとCodexの構造化workerは自身のセッションで結果を受け取る。通常のローカル端末ではイベントを1回の呼び出しで待つ。

```just
test-rust:
    heavy-job task --class light --timeout 1200 -- cargo test
```

CIの既存セットアップでキューの`bin`をPATHに加えるか、チェックアウト内の実行ファイルを同じレシピから参照する。明示的な経路が必要なworkerは、レシピの開始元で`HEAVY_JOB_WAKE_DISPATCH`にDispatch IDを設定するか、`submit --wake-dispatch <dispatch-id>`を使う。`task`の中で呼ばれる別の`task`は親ジョブの割り当てを使って直接実行する。

git hookや後続処理が終了コードを使うレシピは同期入口とする。CIでは同じ検査コマンドを直接呼び、ローカルでは`heavy-job run`を使う。dotagentsの`just check`とCIの`just check-<suite>`はこの変更の検証経路として使う。

## 運用

| クラス        | CPU枠 | メモリ予算 | 実行条件                       |
| ------------- | ----: | ---------: | ------------------------------ |
| `light`       |     2 |    1024MiB | 枠と名前付きリソースが空き次第 |
| `browser`     |     2 |    2048MiB | 枠と名前付きリソースが空き次第 |
| `measurement` |  全枠 |       全枠 | 他のキュージョブが0件          |

優先度は`--priority 0`から`2`。同順位は投入順で、待機1分ごとに優先度が1増える。先頭が枠を待つ間は順番を維持する。ポートを使う全コマンドは`--resource port:5180`のように同じ名前を使う。リソース枠はキューの入場条件。メモリ値は稼働時RSSの上限ではない。Rust、Make、CMake、Goなどの標準環境変数にCPU枠を設定する。独自の並列度オプションを使うツールは`HEAVY_JOB_SLOTS`を参照する。

同じ作業ディレクトリ、引数、クラス、リソース、タイムアウト、環境、`--input KEY=VALUE`、Gitの状態なら進行中のジョブに合流する。Gitの状態にはHEAD、index、追跡ファイル、ignore対象外の未追跡ファイルが入る。生成物や外部入力はバージョンやダイジェストを`--input`に含める。投入後に作業ツリーが変わっていた場合は開始前に結果を`changed`とする。実行中はその作業ツリーが入力になる。`--reuse`で終了済みコマンドの結果を再利用できる。

固定の`HOME`、`PATH`、`TMPDIR`と`--env`で名前を指定した変数だけを記録して渡す。状態ディレクトリは0700、データベースとログは0600。Orcaでは送信セッション単位、通常の端末ではOSユーザー単位でキャンセルを判断する。複数の呼び出しが合流したジョブは、最後の呼び出しがキャンセルした時点で停止する。

`--timeout`の単位は秒で、初期値は1200。タイムアウトは子プロセスのセッションと親子関係を使って停止し、124を返す。別セッションに移動し、タイムアウトまでに親から切り離されたデーモンはmacOSで追跡できない場合がある。測定の排他対象はこのキューに入ったジョブ。

runnerが落ちても、実行中の監督プロセスが結果を保存する。再起動などで開始済みの監督プロセスまで失われたジョブは`interrupted`となる。副作用を確認したうえで再投入する。未開始のジョブは自動で続行する。

Orcaへの結果通知は終了コード、所要時間、ログパス、ログ末尾12行を含む。明示的な送信エラーは最大3回試す。応答が消失して送信済みか判定できない場合、結果は保持し、配信を`unknown`とする。`status <id>`で元の呼び出しの配信状態を確認できる。

Botチャットへの`--wake-bot bot:<id> --chat <chat-id>`はOrcaが案内するhandoffを使う。実際のBotチャットの再開は未検証。検証が済むまではBotから`heavy-job run`、または投入済みIDに`heavy-job wait <id>`を使う。どちらもファイル変更イベントで待機する。
