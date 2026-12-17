---
name: topic-chat
description: Orca の窓口 bot が Home Chat や自動実行から話題チャットへ作業を引き継ぐ。item の所有先と起動元を照合し、話題ごとのチャットを再利用する。Claude Code、Codex、Antigravity に同じ判定を導入する。
---

# Orca の話題チャット

担当する話題のタイトルと、引き継ぎに必要な現状、次の作業、完了条件を短い Markdown ファイルにまとめる。導入時に表示された CLI の絶対パスを各コマンドで使う。

```sh
bun /path/to/dotagents/skills/topic-chat/scripts/topic-chat.ts open \
  --title 'PR #42 検索結果の並び順' --brief ./brief.md \
  --link https://github.com/example/project/pull/42
```

- `HERE chat:…` が返ったら、そのチャットで作業を続ける。`SENT chat:…` が返ったら、元の窓口では引き継いだ旨だけ伝える。外部のスレッドに内部タイトルやチャット ID を書かない。
- `--link` には PR、issue、スレッドの URL を渡す。イベントの配信 ID が分かる場合は再試行でも同じ `--event-id` を使う。1回の巡回で複数件を渡す場合はそれぞれの URL を付ける。
- 近いタイトルで止まったら、案内されたチャットが同じ話題か確認する。再利用する場合は同じリンクか既存タイトルを指定する。タイトル形式が設定されている場合は書式を除いた話題部分を渡す。別の話題と確認できた場合は `--force-new` を使う。リンク一致と完全一致は引き続き優先される。
- オーナーが開いた無題のチャットや、既に受け持っている外部スレッドは、その場で `rename --title '<話題>'` を実行する。固定の自動実行チャットも、タイトルが上限を超えた場合はその場で改名できる。迷った場合は `kind` を使う。
- 新規 item は `item-add`、worker の起動は `worker-start`、定期 automation は `automation create` または `automation edit` を使う。各サブコマンドは Orca の対応するコマンドの引数を取る。完了済みの item を作り直したり、既存 item を移動したりせず、開いている item は元のチャットから更新する。
- 定期巡回は `--runs-in new --results-to none` で実行先と結果の送付先を指定する。既存チャットでの実行が必要なら `--runs-in chat:<id>` で指定する。Home への結果コピーが目的なら `--results-to chat --allow-home-result` を明示する。毎回起動する必要がない定期巡回では Orca の `--precheck` を使える。外部スレッドに結果を返すイベントでは `--results-to thread` を維持する。

## 起動元ごとの扱い

| 起動元                           | 対処                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| オーナーの Home Chat             | 依頼を受け付け、作業が必要なら `open` する。                                                                           |
| オーナーが開いた新規チャット     | 読めるタイトルを付け、その場で作業する。                                                                               |
| Slack スレッドのメンションや返信 | 既存スレッドのチャットで作業し、必要なら命名する。返信先は元のスレッド。                                               |
| イベントによる独立 run           | 作業があるときだけイベントのリンクで `open` する。コネクターが結果をスレッドに投稿する場合は同じ内容を手動で重ねない。 |
| 定期巡回の独立 run               | 見つけた話題ごとに `open` する。対象がなければ終了する。                                                               |
| 他 bot からのメール              | Home で受けた作業は `open` し、話題宛てのメールは届いたチャットを使う。                                                |
| item メール、worker 報告         | item の所有先を使う。Home にある既存 item もそこで完了させる。                                                         |

## コードで強制するもの

- PreToolUse で、直接記述された `orca bot item add`、`orca orchestration worker-start`、bot の定期 automation 作成、定期 automation の編集、自 bot への `--chat new`、`orca chat rename` を検出すると CLI の対応コマンドを案内して拒否する。通常の返信、item 更新、`worker_done`、`--once` の待機は通る。編集の対象 bot は hook の引数だけでは分からないため、定期編集は CLI で照会する。既存 item の `worker-start --item` は CLI が同じチャットの開いている item と確認した場合に通す。
- CLI は事前確認の固定 argv を先に実行し、失敗すると Orca の照会と送信を止める。Orca の `self`、bot の ID、ツールシェルのセッション ID を照合する。共有 Antigravity ACP では、Orca が会話ごとに解決した `self` と bot ID を検証する。プロバイダーの会話 ID を Orca のチャット ID として扱わない。
- Home、item の所有先、固定先、外部返信が結び付いたスレッドを保護する。独立 run の判定は自動実行履歴と設定の組み合わせを使う。履歴の対応先が消えた場合や Orca の照会に失敗した場合は理由を返す。run らしいタイトルだけから独立 run と決めない。
- 検索と送信を bot 単位のロックで直列化する。新規チャットは検査済みタイトルと本文を1回の handoff で作る。既存 item の宛先は明示的なチャット ID で送る。チャットが閉じると Home に落ちる `--item` ルートを避ける。
- 送信結果が失われた場合は、同じチャットで元のコマンドを再実行する。CLI はローカル記録のリクエスト ID を Orca で照合し、`completed` または `pending` のときだけ同じ `--retry-request` で再実行する。`absent` の場合は配信の有無を確認するまで送らない。記録は ID とハッシュを保存し、依頼本文やトークンを保存しない。

## 書かれたルールのまま残るもの

別の話題かどうか、軽い作業を振り分けるか、チャットを新しく開いたのがオーナーか、既存 item の扱い、返事の場所と内容は bot が判断する。公開フィールドだけで、すべてのスレッド所有や履歴から消えた run の起動元を確定することはできない。タイトルや起動元に疑いが残るときは保護対象の変更を保留する。

`--prompt-reminder` で命名の助言を有効にできる。Claude Code と Codex は `UserPromptSubmit`、Antigravity は `SessionStart` で表示する。どのホストでも助言はチャットの起動元確認や初回返信前の命名を保証しない。

hook はシェルツールの直接実行に効く誤操作防止策。別スクリプトを介した実行、任意のシェル展開、MCP、端末へ入力するツール、UI からの操作には適用されない。hook 自身が壊れた場合は通常のシェルコマンドを継続できるよう、3ホストとも実行失敗をホスト側の既定どおり扱う。特に Antigravity の workspace hook は起動失敗、タイムアウト、不正 JSON で操作を通す。

## 導入と解除

macOS または Linux で、Bun と Orca CLI を使用する。メインの dotagents チェックアウトから、オーナーが承認した bot に導入する。

```sh
bun /path/to/dotagents/skills/topic-chat/scripts/install.ts --bot '<bot id>' --dry-run
bun /path/to/dotagents/skills/topic-chat/scripts/install.ts --bot '<bot id>'
```

bot ID は `orca bot list --json` で確認する。既定の検索先は `~/.orca/bots`。Orca プロファイルが `ORCA_USER_DATA_PATH` を渡す場合はその配下の `bots` を使う。個別のデータディレクトリを使う場合は `--bots-root /path/to/bots` を指定する。`--host claude|codex|antigravity` で1ホストだけ選べる。既定では3ホスト分を用意する。

dry-run には管理対象の差分が出る。適用時は既存ファイルを隣の `*.bak` に退避し、既存キーを保って原子的に更新する。設定ファイルに他のツールが同時に書き込む可能性がある場合は、設定変更を終えてから導入する。

bot 家の `topic-chat.json` を編集する。事前確認が必要な bot では、試行前に対象のアカウントまで確認するコマンドを設定する。実行の作業ディレクトリは bot 家。実行ファイルとスクリプトは信頼できるパスを指定し、引数にはトークンを含めない。

```json
{
  "preSendCheck": ["/absolute/path/to/bun", "/absolute/path/to/account-check.ts"],
  "titleFormat": "開発 / {topic}",
  "maxTitle": 40
}
```

- Claude Code は bot 家の `.claude/settings.json` を読む。対話セッションでは bot 家を信頼してから開き直す。SDK / `-p` ではフォルダが信頼済みとして扱われるため、実際に使われる bot セッションで確認する。 [Claude Code の hook とフォルダ信頼](https://code.claude.com/docs/en/hooks#workspace-trust)
- Codex は bot 家の `.codex/hooks.json` を読む。実際に bot が使うアカウントでプロジェクトを信頼し、`/hooks` から導入した定義を確認して信頼する。定義を変更した後も `/hooks` で再確認する。 [Codex の hook と信頼](https://developers.openai.com/codex/hooks/)
- Antigravity は bot 家の `.agents/hooks.json` の `dotagents-topic-chat` を読む。対象ワークスペースを信頼し、TUI の `/hooks` で有効な定義を確認する。Orca が起動する ACP 側にも同じ定義が読み込まれるか試験導入で確認する。 [Antigravity の hook と ACP](https://antigravity.google/docs/hooks/)

設定後、bot を開き直し、試験用の話題で直接コマンドが拒否されること、CLI 経由の引き継ぎが1回だけ届くこと、元の返信経路が通ることを各ホストで確認する。

```sh
bun /path/to/dotagents/skills/topic-chat/scripts/install.ts --bot '<bot id>' --uninstall --dry-run
bun /path/to/dotagents/skills/topic-chat/scripts/install.ts --bot '<bot id>' --uninstall
```

解除は管理対象の hook だけを外す。設定値、送信記録、バックアップ、他の hook は保持する。復旧時は、シェルから解除を実行してチャットを開き直す。インストーラーのファイルも失われた場合は、各ホストの設定でコマンド末尾が `--dotagents-topic-chat` のハンドラーだけを外す。CLI が異常終了して `.topic-chat.lock` が残った場合は、その bot で topic-chat と Orca の送信が動いていないことを確認してから空のロックディレクトリを外す。送信記録を維持して元の処理を再実行する。

## SOUL.md に追加できる文面

> Home Chat は依頼の窓口に使う。新しい話題の作業を引き受けるときは、短いタイトルと引き継ぎ文を用意し、リンクがあれば topic-chat open に渡す。オーナーが開いた新規チャットや既に受け持っている外部スレッドは、その場で話題が分かる名前を付ける。既存 item は所有チャットで進め、返信は元の場所に返す。外部には内部チャット名を出さない。定期巡回で作業が見つからなければ、その回は終了する。
