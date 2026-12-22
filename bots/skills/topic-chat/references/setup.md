# topic-chat の導入と解除

macOS または Linux で Bun と Orca CLI を使う。オーナーが承認した bot の ID と利用ホストを宣言に追加し、メインの dotagents チェックアウトで[bot 専用スキルの導入手順](../../../../README.md#orca-bot-専用スキル)に従う。別アカウントの bot は、その bot 自身が `just link-bot-skills --bot <自分の id>` で導入する。

導入すると bot 家の `skills/topic-chat` がメインチェックアウトの `bots/skills/topic-chat` を指す。Orca が `.claude/skills` や `.agents/skills` を bot 家の `skills` にリンクしている場合はそのリンクを使う。通常のディレクトリの場合は、管理するスキルだけをそこにもリンクする。hook の既存キーを保って設定を原子的に更新し、変更前のファイルは隣の `*.bak` に保存する。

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
  - Orca の bot は Orca 管理の Codex アカウントの home（`~/Library/Application Support/orca/codex-accounts/<id>/home`）を `CODEX_HOME` にして動く。信頼の記録（`config.toml` の `[hooks.state."<key>"]` と `trusted_hash`）は、bot が使い得るすべてのアカウントの home に要る。記録がないと hook は黙って実行されない（2026-12-17 の試験導入で確認）。
  - その `CODEX_HOME` で `codex app-server` の `hooks/list`（`cwds` に bot 家）を呼び、topic-chat のコマンド（末尾が `--dotagents-topic-chat`）を持つ項目の `key` と `currentHash` を同じ項目から取る。`key` の末尾の番号はグループと handler の位置なので、既存の hook があると `:0:0` とは限らない。
  - `config.toml` のバックアップを取り、その `key` の表が既にあれば `trusted_hash` を書き換え、無ければ表を追記する（同じ表を2回書くと TOML として壊れる）。Codex 0.177.4 では `config/batchWrite` で `hooks.state` に upsert すると既存の `hooks.state` 全体が置き換わったので使わない。hook のコマンド文字列が変わると hash も変わるので、導入し直したら `hooks/list` で `trusted` か確認する。
- Antigravity の定義は bot 家の `.agents/hooks.json` の `dotagents-topic-chat` に置く。対象ワークスペースを信頼し、TUI の `/hooks` で有効な定義を確認する。Orca が起動する ACP での hook 発火と bot 家の `.agents/skills` の探索は未確認。 [Antigravity の hook と ACP](https://antigravity.google/docs/hooks/)

設定後、bot を開き直し、試験用の話題で skill の表示、直接コマンドの拒否、CLI 経由の引き継ぎが1回だけ届くこと、元の返信経路が通ることを各ホストで確認する。別ワークスペースの worker に skill と hook が読み込まれないことも確認する。Orca が bot 家の `skills/` にある個別の symlink を再起動やバックアップでどう扱うかは未確認。

解除では管理対象の skill リンクと hook を外す。設定値、送信記録、バックアップ、他の hook は保持する。復旧時は、シェルから解除を実行してチャットを開き直す。インストーラーのファイルも失われた場合は、各ホストの設定でコマンド末尾が `--dotagents-topic-chat` のハンドラーと、このスキルを指す symlink を外す。CLI が異常終了して `.topic-chat.lock` が残った場合は、その bot で topic-chat と Orca の送信が動いていないことを確認してから空のロックディレクトリを外す。送信記録を維持して元の処理を再実行する。

## SOUL.md に追加できる文面

> Home Chat は依頼の窓口に使う。新しい話題の作業を引き受けるときは、短いタイトルと引き継ぎ文を用意し、リンクがあれば topic-chat open に渡す。オーナーが開いた新規チャットや既に受け持っている外部スレッドは、その場で話題が分かる名前を付ける。既存 item は所有チャットで進め、返信は元の場所に返す。外部には内部チャット名を出さない。定期巡回で作業が見つからなければ、その回は終了する。
