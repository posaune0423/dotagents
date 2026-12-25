# ローカルジョブキューを導入する

`local-job-queue`はローカルのジョブをCPUとメモリの空きに合わせて順番に実行し、結果を通知する。

## インストール

マージ後、メインチェックアウトで実行する。`just link-global`はスキル一式を`~/.agents/skills`にリンクする。ClaudeとCodexは既存のスキルリンクで同じ`SKILL.md`を参照する。シェルの起動設定で次の`PATH`を使う。実行時にはBunとGitが必要。

```sh
git switch main
git pull --ff-only origin main
just link-global
export PATH="$HOME/.agents/skills/local-job-queue/bin:$PATH"
command -v local-job-queue
local-job-queue --help
```

ジョブ状態は`~/.local/state/local-job-queue`にある。同じmacOSユーザーの全リポジトリとエージェントでこのパスを共有する。`LOCAL_JOB_QUEUE_STATE`は隔離テスト用の上書き。ホスト予算の初期値はCPU 4枠と4096MiB。

### Macのクラッシュ・再ログインから自動復旧する

キューが空の状態で、オーナーのmacOSセッションから1回設定する。LaunchAgentは永続化されたキューに仕事があると起動する。ログイン時も復旧を試み、キューを処理し終えたプロセスは終了する。

```sh
local-job-queue status
mkdir -p "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/local.dotagents.local-job-queue.plist"
(umask 077 && local-job-queue launchd-plist > "$plist")
plutil -lint "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
local-job-queue configure --cpu 4 --memory-mib 4096 --launchd
local-job-queue recover
```

LinuxとLaunchAgent設定前のMacでは、投入時にrunnerを起動する。`local-job-queue recover`でクラッシュ後の復旧を開始できる。手動運用へ戻す場合は、空になってから`local-job-queue configure --cpu 4 --memory-mib 4096`を実行し、`launchctl bootout "gui/$(id -u)/local.dotagents.local-job-queue"`でLaunchAgentを外す。

## 既存の同期呼び出しを移す

1. リリースと測定が走っていない時点を選ぶ。オーナーがホスト全体の旧ラッパー(`heavy.sh`など)とロックを一覧にする。独立したロックを使うリポジトリ、予約実行、手動実行の入口も含める。
2. 全入口で旧方式への新規投入を閉じ、新キューへの投入も閉じた状態で移行を始める。開始済みと旧ロック待ちの呼び出しは、ラッパーとロックファイルをそのまま保ち、元の環境変数名、値、引数、終了コードで完了させる。
3. 全レーンで実行中と待機中が0件であることをプロセス一覧で確認する。既存のファイルロックは、停止中の入口を閉じたまま、一覧の各パスでロックを取得できることも確認する。占有中のレーンや別方式のロックが残っていたら、その入口の停止と完了を先に確認する。

   ```sh
   ps -axo pid=,ppid=,command= | rg '[h]eavy\.sh|[l]ockf'
   lockf -k -s -t 0 "$legacy_lock_path" /usr/bin/true
   ```

4. 独立したロックを使っていたものも含め、全入口を同じホストキューへ向けてから新規投入を開く。この順序で、旧ロックと新キューでCPUやメモリを多く使う処理が並行する期間をなくす。共通キューに移れない入口が残る場合は、切り替えと測定再開を保留する。
5. 同期の呼び出し元は`local-job-queue run --legacy-exit-75 --class light -- <command> <args...>`へ切り替える。コマンドが参照する変数は元の名前で`--env NAME`を指定する。旧ラッパーが制御に使っていた環境変数は、手順2で旧ジョブを処理し終えるまで使う。移行後のリソース競合は`--resource`で宣言する。
6. 同期の呼び出し元で成功と失敗を試す。`--legacy-exit-75`は旧ラッパーと同じく、コマンド自身の終了コード75を呼び出し元に1として返す。他のコマンド終了コードはそのまま返り、ログとキューの結果は実際の終了コードを保持する。通常の`run`は75もそのまま返す。標準出力と標準エラーは終了時に同じログを返す。標準入力に依存するコマンドは入力ファイルを渡す形に変更する。

旧方式へ戻す場合は、新キューへの投入を閉じ、実行中と待機中の両方が0件になってから旧入口を開く。

## 普段のコマンドを入口にする

リポジトリの`justfile`、package scriptなど、利用者が既に打つ公開タスクから`local-job-queue task`を呼ぶ。CIも同じタスク名を実行する。CIは`CI=true`で同じコマンドを直接実行し、その終了コードを返す。OrcaのClaudeとCodexの構造化workerは自身のセッションで結果を受け取る。通常のローカル端末ではイベントを1回の呼び出しで待つ。

```just
test-rust:
    local-job-queue task --class light --timeout 1200 -- cargo test
```

CIの既存セットアップでキューの`bin`をPATHに加えるか、チェックアウト内の実行ファイルを同じレシピから参照する。明示的な経路が必要なworkerは、レシピの開始元で`LOCAL_JOB_QUEUE_WAKE_DISPATCH`にDispatch IDを設定するか、`submit --wake-dispatch <dispatch-id>`を使う。`task`の中で呼ばれる別の`task`は親ジョブの割り当てを使って直接実行する。

git hookや後続処理が終了コードを使うレシピは同期入口とする。CIでは同じ検査コマンドを直接呼び、ローカルでは`local-job-queue run`を使う。dotagentsの`just check`とCIの`just check-<suite>`はこの変更の検証経路として使う。

### Git pushの事前検査と送信

CPUやメモリを多く使う検査はpre-push hook内の`local-job-queue run --timeout <秒数> -- <検査コマンド>`で実行する。hookは検査の終了コードをGitへ返す。Git本体はキューの外で`git push`として起動するため、通信が始まったあとはキューのタイムアウトやキャンセルが送信に届かない。hookが使えない入口では、同期の事前検査が成功してから別コマンドとして`git push`を実行する。

## 運用

| クラス        | CPU枠 | メモリ予算 | 実行条件                       |
| ------------- | ----: | ---------: | ------------------------------ |
| `light`       |     2 |    1024MiB | 枠と名前付きリソースが空き次第 |
| `browser`     |     2 |    2048MiB | 枠と名前付きリソースが空き次第 |
| `measurement` |  全枠 |       全枠 | 他のキュージョブが0件          |

優先度は`--priority 0`から`2`。同順位は投入順で、待機1分ごとに優先度が1増える。

`--timeout`が60秒以下の`light`と`browser`は短いジョブとして扱い、待機が20分未満の長いジョブより先に始める。長いジョブが20分待つと、それ以降は後ろの短いジョブに順番を譲らない。測定はキューを空にする時間がかかるため、短い`--timeout`でも通常の順番で待つ。

CPU枠やメモリ予算を待つジョブは列を止め、後続に追い越されずに順番を保つ。名前付きリソースだけを待つジョブは列を譲り、空いた枠で後続が先に始まる。同じリソース名を使うジョブ同士の順番は変わらない。リソースが空くと、待機時間を加えた優先度で列に戻る。

測定は、実行中のジョブがすべて終わってから単独で始まる。待つ間も、実行中のジョブの期限(開始時刻+`--timeout`)のうち最も遅い時刻までに必ず終わるジョブは、空いた枠で先に始まる。この空き枠で先に始まるジョブは、測定を待つ最長時間を延ばさない。一方、短いジョブとして測定より先に並ぶジョブは、測定が20分待つまで、キューが空になる時刻を遅らせることがある。`--timeout`に実際の所要時間に近い短い値を指定すると、測定前の空き枠を使える。初期値の1200秒のままでは、使える場面がほとんどない。

測定が始まると、その時点で待機中の他の測定も、1件ずつ続けて実行する。あとから投入した測定は通常の順番で待つ。

ポートを使う全コマンドは`--resource port:5180`のように同じ名前を使う。リソース枠はキューの入場条件。メモリ値は稼働時RSSの上限ではない。Rust、Make、CMake、Goなどの標準環境変数にCPU枠を設定する。独自の並列度オプションを使うツールは`LOCAL_JOB_QUEUE_SLOTS`を参照する。

同じ作業ディレクトリ、引数、クラス、リソース、タイムアウト、環境、`--input KEY=VALUE`、Gitの状態なら進行中のジョブに合流する。Gitの状態にはHEAD、index、追跡ファイル、ignore対象外の未追跡ファイルが入る。生成物や外部入力はバージョンやダイジェストを`--input`に含める。投入後に作業ツリーが変わっていた場合は開始前に結果を`changed`とする。実行中はその作業ツリーが入力になる。`--reuse`で終了済みコマンドの結果を再利用できる。

固定の`HOME`、`PATH`、`TMPDIR`と`--env`で名前を指定した変数だけを記録して渡す。状態ディレクトリは0700、データベースとログは0600。Orcaでは送信セッション単位、通常の端末ではOSユーザー単位でキャンセルを判断する。複数の呼び出しが合流したジョブは、最後の呼び出しがキャンセルした時点で停止する。

`--timeout`の単位は秒で、初期値は1200、上限は全クラスで2700(45分)。2700を超える値は2700に下げて受け付け、標準エラーに1行で知らせる。45分を超える処理は、テストの分割単位やビルド対象ごとに別のジョブとして投入する。この上限により、測定が実行中の1件を待つ時間は最長45分になる。上限の導入前に投入したジョブのうち、待機中のものには開始時に上限を適用し、実行中のものは`--non-interruptible`も含めて記録済みの期限を保つ。そのジョブが終わるまでは、測定が45分より長く待つことがある。タイムアウトは子プロセスのセッションと親子関係を使って停止し、124を返す。別セッションに移動し、タイムアウトまでに親から切り離されたデーモンはmacOSで追跡できない場合がある。測定の排他対象はこのキューに入ったジョブ。

予算は`local-job-queue configure --cpu <枠> --memory-mib <MiB>`でいつでも変更できる。LaunchAgentを設定したMacでは`--launchd`も付ける。実行中のジョブは割り当て済みの枠を保ち、次に始まるジョブから新しい予算に従う。最小値は最も大きいクラスの1件分なので、待機中のジョブが始められなくなることはない。LaunchAgentの有無はキューが空のときに切り替える。

macOSがメモリの危険な状態(`kern.memorystatus_vm_pressure_level`が4)を示す間は、実行中のジョブがあれば新しいジョブを始めず、なければ1件だけ始める。保留中は2秒ごとに確認し、危険な状態が終わると通常の動作に戻る。`local-job-queue status`の`heldFor`が`memory`なら、この理由で保留している。

ホスト負荷を理由に実行中のジョブを中断することはない。実行開始後の明示的なキャンセルも避ける必要があるジョブには`--non-interruptible --timeout <秒数>`を指定する。開始前はキャンセルできる。開始後は指定したタイムアウト(最長45分)で停止する。

runnerが落ちても、実行中の監督プロセスが結果を保存する。再起動などで開始済みの監督プロセスまで失われたジョブは`interrupted`となる。副作用を確認したうえで再投入する。未開始のジョブは自動で続行する。

### runnerを新しいコードに切り替える

runnerは起動時のコードで動き続け、キューが空になると終了する。空にならないキューへ更新を反映するときは、メインチェックアウトを更新してから、次のコマンドをbashで実行する。実行中のジョブは監督プロセスが続け、新しいrunnerが引き継ぐ。待機中のジョブも残る。

45分の上限を初めて反映するときは、期限が45分を超えるジョブが待機中にないことを確認してから、メインチェックアウトの更新とrunnerの交代を行う。

```bash
# runnerを交代する
(
  if ! runner="$(set -o pipefail; local-job-queue status | bun -e 'console.log((await Bun.stdin.json()).runner ?? "")')"; then
    echo 'キューの状態を読めないため、runnerの交代を中止しました。' >&2
    exit 1
  fi
  if [ -n "$runner" ] && ps -o command= -p "$runner" | grep -q ' _runner$'; then
    # 送信中の結果通知を合計で最長20秒待つ
    deadline=$((SECONDS + 20))
    while [ "$SECONDS" -lt "$deadline" ] && pgrep -P "$runner" -f 'orchestration send' >/dev/null; do sleep 1; done
    kill "$runner"
    while kill -0 "$runner" 2>/dev/null; do sleep 0.1; done
  fi
  local-job-queue recover
)
```

`local-job-queue status`の`runner`が新しいPIDになれば交代は完了。停止の瞬間に通知を送信していた場合(通知が20秒以上続いた場合を含む)、ジョブの結果は残り、その配信は`unknown`になる。

Orcaへの結果通知は終了コード、所要時間、ログパス、ログ末尾12行を含む。明示的な送信エラーは最大3回試す。応答が消失して送信済みか判定できない場合、結果は保持し、配信を`unknown`とする。`status <id>`で元の呼び出しの配信状態を確認できる。

Botチャットへの`--wake-bot bot:<id> --chat <chat-id>`はOrcaが案内するhandoffを使う。実際のBotチャットの再開は未検証。検証が済むまではBotから`local-job-queue run`、または投入済みIDに`local-job-queue wait <id>`を使う。どちらもファイル変更イベントで待機する。
