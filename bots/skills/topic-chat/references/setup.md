# topic-chatの導入と解除

macOSまたはLinuxでBunとOrca CLIを使う。オーナーが承認したbotのIDと利用ホストを宣言に追加し、メインのdotagentsチェックアウトで[bot 専用スキルの導入手順](../../../../README.md#orca-bot-only-skills)に従う。別アカウントのbotは、そのbot自身が`just link-bot-skills --bot <自分の id>`で導入する。

導入するとbot家の`skills/topic-chat`がメインチェックアウトの`bots/skills/topic-chat`を指す。Orcaが`.claude/skills`や`.agents/skills`をbot家の`skills`にリンクしている場合はそのリンクを使う。通常のディレクトリの場合は、管理するスキルだけをそこにもリンクする。hookの既存キーを保って設定を原子的に更新し、変更前のファイルは隣の`*.bak`に保存する。

bot家の`topic-chat.json`を編集する。事前確認が必要なbotでは、試行前に対象のアカウントまで確認するコマンドを設定する。実行の作業ディレクトリはbot家。実行ファイルとスクリプトは信頼できるパスを指定し、引数にはトークンを含めない。

```json
{
  "preSendCheck": ["/absolute/path/to/bun", "/absolute/path/to/account-check.ts"],
  "titleFormat": "開発 / {topic}",
  "maxTitle": 40
}
```

- Claude Codeはbot家の`.claude/settings.json`を読む。対話セッションではbot家を信頼してから開き直す。SDK / `-p`ではフォルダが信頼済みとして扱われるため、実際に使われるbotセッションで確認する。 [Claude Code の hook とフォルダ信頼](https://code.claude.com/docs/en/hooks#workspace-trust)
- Codexはbot家の`.codex/hooks.json`を読む。実際にbotが使うアカウントでプロジェクトを信頼し、`/hooks`から導入した定義を確認して信頼する。定義を変更した後も`/hooks`で再確認する。 [Codex の hook と信頼](https://developers.openai.com/codex/hooks/)
  - OrcaのbotはOrca管理のCodexアカウントのhome(`~/Library/Application Support/orca/codex-accounts/<id>/home`)を`CODEX_HOME`にして動く。信頼の記録(`config.toml`の`[hooks.state."<key>"]`と`trusted_hash`)は、botが使い得るすべてのアカウントのhomeに要る。記録がないとhookは黙って実行されない(2026-12-17の試験導入で確認)。
  - その`CODEX_HOME`で`codex app-server`の`hooks/list`(`cwds`にbot家)を呼び、topic-chatのコマンド(末尾が`--dotagents-topic-chat`)を持つ項目の`key`と`currentHash`を同じ項目から取る。`key`の末尾の番号はグループとhandlerの位置なので、既存のhookがあると`:0:0`とは限らない。
  - `config.toml`のバックアップを取り、その`key`の表が既にあれば`trusted_hash`を書き換え、無ければ表を追記する(同じ表を2回書くとTOMLとして壊れる)。Codex 0.177.4では`config/batchWrite`で`hooks.state`にupsertすると既存の`hooks.state`全体が置き換わったので使わない。hookのコマンド文字列が変わるとhashも変わるので、導入し直したら`hooks/list`で`trusted`か確認する。
- Antigravityの定義はbot家の`.agents/hooks.json`の`dotagents-topic-chat`に置く。対象ワークスペースを信頼し、TUIの`/hooks`で有効な定義を確認する。Orcaが起動するACPでのhook発火とbot家の`.agents/skills`の探索は未確認。 [Antigravity の hook と ACP](https://antigravity.google/docs/hooks/)

設定後、botを開き直し、試験用の話題でskillの表示、直接コマンドの拒否、CLI経由の引き継ぎが1回だけ届くこと、元の返信経路が通ることを各ホストで確認する。別ワークスペースのworkerにskillとhookが読み込まれないことも確認する。Orcaがbot家の`skills/`にある個別のsymlinkを再起動やバックアップでどう扱うかは未確認。

解除では管理対象のskillリンクとhookを外す。設定値、送信記録、バックアップ、他のhookは保持する。復旧時は、シェルから解除を実行してチャットを開き直す。インストーラーのファイルも失われた場合は、各ホストの設定でコマンド末尾が`--dotagents-topic-chat`のハンドラーと、このスキルを指すsymlinkを外す。CLIが異常終了して`.topic-chat.lock`が残った場合は、そのbotでtopic-chatとOrcaの送信が動いていないことを確認してから空のロックディレクトリを外す。送信記録を維持して元の処理を再実行する。

## 既存hookのBunをNixへ切り替える

Nix storeまたはmiseのBunから導入すると、XDGのNixプロファイル、`~/.nix-profile`、`/run/current-system/sw`の順に実行可能なBunを探す。続いて`/etc/profiles/per-user/<user>/bin`(nix-darwinやHome Managerの`useUserPackages`)と`/nix/var/nix/profiles/default/bin`(`nix-env`の既定プロファイル)を調べる。`<user>`には実行中のOSアカウント名を使う。CI待機コマンドを書き換えるhookでも、この2つのディレクトリを`gh`の既知の配置先として扱う。

どのプロファイルにも無い場合は`bun`を登録する。その場合はbotを起動する環境の`PATH`からBunを実行できることを確認する。Homebrewなど通常の場所にあるBunはそのパスを使う。

修正を取り込んだ単独のdotagentsメインチェックアウトで、対象botごとに実行する。設定ファイルはCodexなら`.codex/hooks.json`、Claude Codeなら`.claude/settings.json`を指定する。

```sh
bot_home="$HOME/.orca/bots/<botのディレクトリ名>"
hook_file="$bot_home/.codex/hooks.json"  # Claude Codeは .claude/settings.json
id=$(jq -er '.id' "$bot_home/bot.json")
marker="'--dotagents-topic-chat'"
topic_hooks() {
  jq -r --arg marker "$marker" \
    '.hooks[]?[]?.hooks[]?.command? | strings | select(endswith($marker))' "$hook_file"
}
other_hooks() {
  jq -S --arg marker "$marker" '
    [.hooks | to_entries[] | .key as $event | .value[] | . as $group | .hooks[]? |
    select((.command | if type == "string" then endswith($marker) else false end) | not) |
    [$event, ($group | del(.hooks)), .]]' "$hook_file"
}
before=$(mktemp)
topic_hooks | grep -F '/mise/installs/bun/'
other_hooks > "$before"
just plan-bot-skills --bot "$id"
```

旧Bunのパスとプレビューを確認してから再導入する。

```sh
just link-bot-skills --bot "$id" &&
  just verify-bot-skills --bot "$id"
topic_hooks
other_hooks | diff -u "$before" -
```

topic-chatの各コマンドの先頭が予定したBun(例`/run/current-system/sw/bin/bun`)で、`/nix/store/`やmiseのパスが消え、`diff`が空であることを確認する。Codexはコマンドが変わると信頼ハッシュも変わる。botが実際に使用するアカウントで`/hooks`を開いて再承認する。

## SOUL.md に追加できる文面

> Home Chat は依頼の窓口に使う。新しい話題の作業を引き受けるときは、短いタイトルと引き継ぎ文を用意し、リンクがあれば topic-chat open に渡す。オーナーが開いた新規チャットや既に受け持っている外部スレッドは、その場で話題が分かる名前を付ける。既存 item は所有チャットで進め、返信は元の場所に返す。外部には内部チャット名を出さない。定期巡回で作業が見つからなければ、その回は終了する。
