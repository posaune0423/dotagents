# Orca ボットの完了項目レビュー

継続して発生する作業を、再利用できる検証スクリプトやスキルの変更案にする。ボットごとに導入し、完了項目を2件以上観測したパターンを提案する。

## Mac で導入する

1. uv、Python 3.11 以上と、この変更を含む dotagents の常設チェックアウトを用意する。pstack-orca の導入手順は [dotagents の README](../../README.md#pstack-orca) を参照する。ボットと同じ個人用プロファイルで `doctor` を実行する。

   ```sh
   repo="/absolute/path/to/dotagents"
   cli="$repo/skills/bot-self-improve/scripts/self-improve.py"
   uv run --no-project --offline --no-python-downloads python -B "$cli" doctor
   ```

   Codex は `codex plugin list` のインストール情報と `CODEX_HOME` のキャッシュ、Claude Code は `CLAUDE_CONFIG_DIR` のユーザー登録とキャッシュ、Antigravity は `agy plugin list` が返すインストール先を確認する。Codex と Claude Code は Orca から標準のプラグイン領域へのリンクも確認する。Claude Code の登録先が選択中のプロファイルの同じ版のキャッシュと同じ実パスに解決されれば、その登録を受け入れる。照合できない外部の登録先は `registered-path-unverified` と出る。

   `versionDrift: true` は確認できた版に差がある状態を示す。版差だけなら終了コードは 0。未導入、無効、必要ファイルの欠落、登録先の未確認があれば終了コードは 1。設定とプラグインの変更が必要なら、そのプロファイルを管理する人がホスト側で対応する。

2. 対象のボットを1体ずつ選び、Orca に作成済みのボットホームを指定する。プレビューの後、同じパスを指定して導入する。

   ```sh
   bot="$HOME/.orca/bots/<bot-directory>"
   uv run --no-project --offline --no-python-downloads python -B "$cli" install --bot-home "$bot" --dry-run
   uv run --no-project --offline --no-python-downloads python -B "$cli" install --bot-home "$bot"
   ```

   `.bot-self-improve/skill` が Git 管理のスキルを指す。このリンクがボット単位の有効化設定になる。チェックアウトを移動する場合は、元のチェックアウトからロールバックしてから新しい場所で入れ直す。

3. 自動取り込みを有効にする場合は、個人用のローカルボットを選ぶ。共有メンバーや仕事用の履歴を持つボットは対象から外す。ボットホームで事前チェックを試す。

   ```sh
   cd "$bot"
   bot_id="$(uv run --no-project --offline --no-python-downloads python -B -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["id"])' bot.json)"
   uv run --no-project --offline --no-python-downloads python -B .bot-self-improve/skill/scripts/self-improve.py precheck --bot-id "$bot_id" --dry-run
   ```

4. 同じボットホームから、所有者が無効状態の定期実行を作る。例は日本時間の毎日 09:00。出力の ID を `automation_id` に入れ、`show` で対象と時刻を確認した後に有効にする。

   ```sh
   uv_bin="$(command -v uv)"
   python_bin="$(uv run --no-project --offline --no-python-downloads python -B -c 'import sys; print(sys.executable)')"
   orca_bin="$(command -v orca)"
   precheck="ORCA_CLI_COMMAND='$orca_bin' '$uv_bin' run --no-project --offline --no-python-downloads --python '$python_bin' python -B .bot-self-improve/skill/scripts/self-improve.py precheck --bot-id '$bot_id'"
   orca automations create --environment local --bot "$bot_id" \
     --name "Bot self-improvement review" --trigger daily --time 09:00 --timezone Asia/Tokyo \
     --runs-in chat --results-to none --precheck "$precheck" --precheck-timeout 180 --disabled \
     --prompt 'Read .bot-self-improve/skill/SKILL.md and follow Scheduled review using the saved local evidence.' --json
   automation_id="<returned automation ID>"
   orca automations show "$automation_id" --environment local --json
   orca automations edit "$automation_id" --environment local --enabled --json
   ```

   事前チェックはボットホームと設定の ID を照合し、ローカルの Orca CLI で対象ボット自身の過去30 UTC 日の完了項目を取得する。ページをまたぐ重複を除き、取得に失敗すると直前の取り込みを保持する。新しいレビュー候補、手順の提案、または比較可能なケース数の変化があれば終了コード `0`。変化がない場合や不明事例しかない場合は `no-op` と `3`、エラーは `1`。Orca の定期実行は `0` のときだけモデルを起動する。「今すぐ実行」は事前チェックを通らない。

5. 手動レビューや、取り込み後に起動できなかったレビューはボットホームで再開する。手動の記録を使う場合は、Home Chat に `.bot-self-improve/skill/SKILL.md` の「Manual evidence」を読むよう依頼する。

   ```sh
   uv run --no-project --offline --no-python-downloads python -B .bot-self-improve/skill/scripts/self-improve.py run --dry-run
   uv run --no-project --offline --no-python-downloads python -B .bot-self-improve/skill/scripts/self-improve.py run
   ```

## 手動で記録する項目

| 引数       | 値                                                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--item`   | このボット自身の完了項目番号。再試行でも同じ番号を使う                                                                                                                 |
| `--closed` | 項目が閉じた UTC 日付。形式は `YYYY-MM-DD`                                                                                                                             |
| `--links`  | dotagents のプロジェクトリンク仕様を手で確認して合格した `manual-pass`、既存スクリプトで判定した `script-pass` / `script-fail`、結果が不明の `unknown`、対象外の `n/a` |
| `--proof`  | 成果物の検証を初回納品で示した `first-delivery`、指摘後に示した `after-feedback`、必要な検証が欠けたことを確認した `missing`、結果が不明の `unknown`、対象外の `n/a`   |

手動記録の帰属と完了は記録する人が確かめる。自動取り込みには項目ごとのラベル付けは不要。自動で拾えない観測は不明として集計する。

取り込みの SQLite ファイル、手動記録、提案、適用記録はボットホームの `.bot-self-improve/` に保存する。ストアは所有者だけがアクセスできるディレクトリとし、Git 作業ツリー内や別領域にリンクしたストアを拒否する。ファイルを別ボットと共有したり Git に入れたりしない。手動記録の同一項目の再送は1件として扱う。矛盾する再送はエラーになる。訂正が必要な場合は、所有者がローカルで該当レコードを確認する。

## 提案の扱い

集計は UTC の当日を含む直近30日。`--as-of YYYY-MM-DD` で終点を固定できる。対象件数、観測件数、不明件数を分けて返す。同じ操作順の提案はボットごとに一度だけ `proposals/` に保存する。

自動取り込みは、完了メモにバッククォートで記録された操作から、準備操作と末尾の異なる2つの検証操作の順番を抽出する。操作名は許可リストの値だけを使い、引数やパスを提案に含めない。独立した2件以上で順番が一致すれば候補にする。たとえば `jq → sort → cmp → shasum -c` は、抽出と整列を1つのローカルスクリプトにまとめる候補になる。題名が似ていても、抽出と整列の順が異なる2件だけでは候補が出ない。作業の目的、検証の合否、スクリプト化の可否はレビューで判断する。

コマンド形を抽出できない場合は、同じボットが自分の完了項目に残したコメントの件数と段落・リストの形を使う。32文字以上のコメントがある独立した2件から候補を作り、1群につき最大6件の参照を返す。事前チェックが出すのは件数と不透明な参照だけ。本文は取り込みファイルに保存しない。個人用ボットの非共有の Home Chat で `inspect` を実行する。CLI は同じボットの会話であることを Orca に照会し、本数と長さを制限してコメントの抜粋を返す。連続するバッククォートで囲まれたコードや、括弧・引用符などの直後にある絶対パスも伏せる。4,096 Unicode コードポイントを超えるコメントは、伏字処理の前に抜粋から除外し、省略を示す。抜粋はそのチャットのモデル入力に入る。

目的、実施した作業、完了条件を比較し、2件以上に共通する手順が確認できれば `decide` でスクリプト案かスキル編集案を保存する。目的が違う場合、根拠が不足する場合、既存手順でカバー済みの場合は理由を選んで見送る。同じ候補への同じ判断の再送は1件として扱う。判断はホームの `.bot-self-improve/decisions/` に保存する。

コマンド形からの提案を所有者が承認し、合成入力で正常系と異常系を確認して適用したら、提案の `id` と承認したスクリプトの呼び出しを記録する。スキル編集で既存スクリプトの呼び出しを加えた場合も同じ手順を使う。

```sh
uv run --no-project --offline --no-python-downloads python -B .bot-self-improve/skill/scripts/self-improve.py applied \
  --proposal jq-sort-cmp-shasum-check --script 'bash checks/verify-export.sh'
```

適用後の項目が完了したら、`precheck --bot-id "$bot_id"` で新しい証拠を取り込んでから `run` を実行する。`run` は適用日の翌 UTC 日以降の項目から、元の操作順と、指定のスクリプトに同じ2つの検証操作が続くケースを数える。比較対象が2件以上になれば、保存した基準値と手作業の割合の差を出す。日付が重なる項目、別のスクリプト、順番や結果の不明なメモから効果を推定しない。比較は完了メモで観測した手順の採用率を示す。時間短縮や品質の向上は別途検証する。

- 手動記録でプロジェクトリンク検証が繰り返された場合は [既存検証スクリプト](../../scripts/verify-project-links.sh) を使う変更を出す。正常なリンクで合格し、リンクを1つ壊すと失敗することを確認する。
- 指摘後に成果物の検証を追加した事例が繰り返された場合は、適切な既存スキルへ初回納品時の検証を加える案を出す。対応するスキルがなければ、新規スキルを起草する案になる。

手動記録や文章レビューからの提案は、所有者が同じ合成ケースと合格条件で変更前後を比較する。正常系と異常系を含め、モデルを使う場合は同じモデル条件で採点する。対応する課題がある場合は [既存の A/B ハーネス](../../ab/README.md) も使える。承認した変更を適用した後、手動提案の `id` または `decide` が返した `group` と、同じケース集合に対する合格件数を記録する。下記は変更前1件、変更後2件が合格した合成例。

```sh
uv run --no-project --offline --no-python-downloads python -B .bot-self-improve/skill/scripts/self-improve.py applied \
  --proposal PROPOSAL_ID --synthetic-cases 2 --before-pass 1 --after-pass 2
```

次の `run` は `review-synthetic-comparison` として両方の合格件数を出す。保存されるのは集計値だけ。CLI は合成テストの実行や採点を行わず、実作業での効果は所有者が別途検証する。前後で同じ課題や合格条件を使えない場合は判定を保留する。

## ロールバックと検証

```sh
orca automations edit "$automation_id" --environment local --disabled --json
uv run --no-project --offline --no-python-downloads python -B "$cli" rollback --bot-home "$bot" --dry-run
uv run --no-project --offline --no-python-downloads python -B "$cli" rollback --bot-home "$bot"
```

導入時に作ったリンクだけを外す。記録と提案は残る。再導入すると同じストアから集計を再開する。旧版の JSON と SQLite は Python 版からそのまま読める。同じチェックアウトならリンクを作り直す必要はない。旧版の事前チェックを登録済みなら、そのコマンドを上記の uv による呼び出しへ差し替える。

所有者が実 CLI を使って確認する場合は、対象の個人用ボットの `bot.json` がある使い捨てのホームを指定する。リンクの作成や定期実行の設定は不要。`unknownItems` はコマンド形を抽出できなかった件数で、その中から文章レビューの候補が出ることもある。`proposals` と `abstentions` は現在の候補に対して保存済みの判断件数。初回の一時ホームではどちらも0になる。

```sh
repo="/absolute/path/to/dotagents"
bot="/absolute/path/to/disposable-personal-bot-home"
bot_id="$(uv run --no-project --offline --no-python-downloads python -B -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["id"])' "$bot/bot.json")"
rc=0
ORCA_CLI_COMMAND="$(command -v orca)" uv run --no-project --offline --no-python-downloads python -B "$repo/skills/bot-self-improve/scripts/self-improve.py" \
  precheck --bot-home "$bot" --bot-id "$bot_id" --dry-run || rc=$?
printf 'exit_code=%s\n' "$rc"
```

```sh
uv run --no-project --offline --no-python-downloads python -B -m unittest -v skills/bot-self-improve/tests/test_cli.py
just check
```

テストは一時ホームと合成入力を使う。プラグインの検出は擬似 CLI とローカルの合成パッケージで再現する。実機でのプラグイン診断は `doctor` を別に実行する。
