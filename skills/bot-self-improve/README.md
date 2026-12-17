# Orca ボットの完了項目レビュー

継続して発生する作業を、再利用できる検証スクリプトやスキルの変更案にする。ボットごとに導入し、完了項目を2件以上観測したパターンを提案する。

## Mac で導入する

1. Node.js 24 以上と、この変更を含む dotagents の常設チェックアウトを用意する。pstack-orca の導入手順は [dotagents の README](../../README.md#pstack-orca) を参照する。ボットと同じ個人用プロファイルで `doctor` を実行する。

   ```sh
   repo="/absolute/path/to/dotagents"
   cli="$repo/skills/bot-self-improve/scripts/self-improve.mjs"
   node "$cli" doctor
   ```

   Codex は `codex plugin list` のインストール情報と `CODEX_HOME` のキャッシュ、Claude Code は `CLAUDE_CONFIG_DIR` のユーザー登録とキャッシュ、Antigravity は `agy plugin list` が返すインストール先を確認する。Codex と Claude Code は Orca から標準のプラグイン領域へのリンクも確認する。別プロファイルを指す Claude の登録は `registered-path-unverified` と出る。選択したプロファイルのキャッシュだけで必要ファイルを確認できる場合も、登録先の有効性は未確認のまま扱う。

   `versionDrift: true` は確認できた版に差がある状態を示す。版差だけなら終了コードは 0。未導入、無効、必要ファイルの欠落、登録先の未確認があれば終了コードは 1。設定とプラグインの変更が必要なら、そのプロファイルを管理する人がホスト側で対応する。

2. 対象のボットを1体ずつ選び、Orca に作成済みのボットホームを指定する。プレビューの後、同じパスを指定して導入する。

   ```sh
   bot="$HOME/.orca/bots/<bot-directory>"
   node "$cli" install --bot-home "$bot" --dry-run
   node "$cli" install --bot-home "$bot"
   ```

   `.bot-self-improve/skill` が Git 管理のスキルを指す。このリンクがボット単位の有効化設定になる。チェックアウトを移動する場合は、元のチェックアウトからロールバックしてから新しい場所で入れ直す。

3. ボットの Home Chat で「`.bot-self-improve/skill/SKILL.md` を読んで、今回完了した自分の項目を記録し、改善レビューを実行して」と明示する。既存の記録だけを集計する場合は「記録済みの項目で改善レビューを実行して」と依頼する。Home Chat と同じボットホームから CLI を直接実行してもよい。

   ```sh
   cd "$bot"
   node .bot-self-improve/skill/scripts/self-improve.mjs run --dry-run
   node .bot-self-improve/skill/scripts/self-improve.mjs run
   ```

   実行にはモデル API、外部サービス、Orca の定期実行やフックを使わない。Home Chat で依頼する場合は、その応答自体に通常のモデル利用が発生する。Orca のスキル検出は使わず、依頼に含めたパスを読む。

## 記録する項目

| 引数       | 値                                                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--item`   | このボット自身の完了項目番号。再試行でも同じ番号を使う                                                                                                                 |
| `--closed` | 項目が閉じた UTC 日付。形式は `YYYY-MM-DD`                                                                                                                             |
| `--links`  | dotagents のプロジェクトリンク仕様を手で確認して合格した `manual-pass`、既存スクリプトで判定した `script-pass` / `script-fail`、結果が不明の `unknown`、対象外の `n/a` |
| `--proof`  | 成果物の検証を初回納品で示した `first-delivery`、指摘後に示した `after-feedback`、必要な検証が欠けたことを確認した `missing`、結果が不明の `unknown`、対象外の `n/a`   |

項目の帰属と完了は記録する人が確かめる。CLI は Orca の DB、アカウント間の履歴、過去ログを読み込まない。モデルで記録を補完したり、自動で履歴を分類したりする処理はない。

入力と提案はホームの `.bot-self-improve/evidence/` と `.bot-self-improve/proposals/` に保存する。ストアは所有者だけがアクセスできるディレクトリとし、Git 作業ツリー内や別領域にリンクしたストアを拒否する。ファイルを別ボットと共有したり Git に入れたりしない。同一項目の再送は1件として扱う。矛盾する再送はエラーになる。訂正が必要な場合は、所有者がローカルで該当レコードを確認する。

## 提案の扱い

集計は UTC の当日を含む直近30日。`--as-of YYYY-MM-DD` で終点を固定できる。対象件数、観測件数、不明件数を分けて返す。同じルールの提案はボットごとに一度だけ保存する。既に保存した提案は `proposals/` で確認する。提案の検証と採否は人が判断し、CLI は変更案を適用しない。

- 手作業のプロジェクトリンク検証が繰り返された場合は [既存検証スクリプト](../../scripts/verify-project-links.sh) を使う変更を出す。正常なリンクで合格し、リンクを1つ壊すと失敗することを確認する。
- 指摘後に成果物の検証を追加した事例が繰り返された場合は、適切な既存スキルへ初回納品時の検証を加える案を出す。対応するスキルがなければ、新規スキルを起草する案になる。

提案には、発生件数と観測件数、変更範囲、検証方法、比較用の基準値が含まれる。決定的なチェックは、同じ合成入力と異常系を使って再現する。モデルによる判断が必要な変更は、所有者が許可した合成データで [既存の A/B ハーネス](../../ab/README.md) の `just ab` を使い、同じタスクとモデル条件で変更前後を比較する。比較期間の対象が異なる場合や観測件数がゼロの場合は判定を保留する。

## ロールバックと検証

```sh
node "$cli" rollback --bot-home "$bot" --dry-run
node "$cli" rollback --bot-home "$bot"
```

導入時に作ったリンクだけを外す。記録と提案は残る。再導入すると同じストアから集計を再開する。

```sh
node --test skills/bot-self-improve/tests/cli.test.mjs
just check
```

テストは一時ホームと合成入力を使う。プラグインの検出は擬似 CLI とローカルの合成パッケージで再現する。実機でのプラグイン診断は `doctor` を別に実行する。
