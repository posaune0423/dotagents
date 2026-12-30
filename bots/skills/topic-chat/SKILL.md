---
name: topic-chat
description: Orcaの窓口botで、Homeや独立runから作業を引き継ぐ、既存話題を再利用する、itemの所有先や外部スレッドの扱いを決めるときに使う。未登録botや別ワークスペースは対象外。
---

# Orcaの話題チャット

まず起動元と既存itemの所有先を確かめる。手順はClaude Code、Codex、Antigravityで共通。操作はbot本人のチャットから、bot家を作業ディレクトリにして実行する。

## 起動元ごとの扱い

| 起動元                                                   | 対処                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| オーナーのHome Chat、Home宛ての他botメール               | 対応する作業があれば`open`。軽い用件を振り分けるかはbotが判断する。                                            |
| オーナーが新しく開いたチャット                           | その場で`rename`して続ける。                                                                                   |
| Slackスレッド内のメンション・返信、話題宛ての他botメール | 届いたチャットを使う。受け持つ外部スレッドは必要ならその場で`rename`し、返信先は元のスレッド。                 |
| イベント・定期巡回の独立run                              | 作業がある話題だけ`open`。イベントは元のリンクを渡し、コネクターが結果を投稿するスレッドに同じ内容を重ねない。 |
| itemメール、worker報告                                   | 既存itemの所有元で対応する。Home所有分もそこで完了させ、既存itemを移動したり完了済みitemを作り直したりしない。 |

起動元が曖昧なら`kind`で確かめる。runらしいタイトルだけで独立runと断定しない。固定の自動実行チャットはタイトルが上限を超えた場合にその場で`rename --title '<話題>'`する。外部スレッドの所有や履歴から消えたrunは公開情報だけでは判定できない。疑いが残る保護対象の変更は保留する。

## 引き継ぎと操作

現状、次の作業、完了条件を短いMarkdownにまとめる。固定のタイトル形式がある場合も`--title`には話題部分だけを渡す。

```sh
bun ./skills/topic-chat/scripts/topic-chat.ts open \
  --title 'PR #42 検索結果の並び順' --brief ./brief.md \
  --link https://github.com/example/project/pull/42
```

- `HERE chat:…`ならその場で作業し、`SENT chat:…`なら元の窓口には引き継いだ旨だけ返す。外部には内部タイトル・チャットIDを出さない。
- リンクはPR、issue、スレッドのURL。巡回で複数件渡すときは各件のURLを付ける。イベントの再試行では元の`--event-id`、リンク、タイトル、本文を再利用する。
- 近いタイトルで止まったら同じ話題か確認し、再利用なら同じリンクか既存タイトル、別の話題なら`--force-new`を使う。リンクの一致とタイトルの完全一致は引き続き優先する。
- 新規itemは`item-add`、workerは`worker-start`(SOUL.mdに専用手段があればそちら)、定期automationは`automation create`または`automation edit`を使う。各サブコマンドは対応するOrcaコマンドの引数を取る。
- 定期巡回は`--runs-in new --results-to none`。既存チャットでの実行は`--runs-in chat:<id>`、Homeへ結果をコピーする場合は`--results-to chat --allow-home-result`。不要な起動を避けるには`--precheck`を使える。外部スレッドへのイベント返信は`--results-to thread`を維持する。

## CLIとhookの境界

- skillとhookは`bots/manifest.json`で指定されたbot家のプロジェクト設定に配布される。未登録のbot、他プロジェクト、別ワークスペースのworkerは範囲外。hookは導入先と作業ディレクトリが一致した場合だけ働く。
- PreToolUseは直接の`orca bot item add`、`orca orchestration worker-start`、定期automationの作成・編集、自botへの`--chat new`、`orca chat rename`を拒否し、該当CLIを案内する。Homeや独立runでは新規作業用の`open --title … --brief …`を先に示す。定期編集は引数だけでは対象botを特定できないためCLIが照会する。既存itemの`worker-start --item`は同じチャットの開いたitemと確認できた場合に通る。通常返信、item更新、`worker_done`、`--once`は通る。
- CLIは送信前に固定argvでOrcaの`self`、bot ID、ツールシェルのセッションIDを照合する。共有Antigravity ACPでは会話ごとにOrcaが解決した`self`とbot IDを使う。プロバイダー会話IDはOrcaのチャットIDに使わない。照合に失敗したらOrcaの照会と送信を止める。
- Home、item所有元、固定実行先、外部返信先を保護する。独立runは履歴と設定を照合し、対応先を失った場合や照会失敗時は理由を返す。
- 検索と送信はbot単位でロックする。新規チャットは検査済みタイトルと本文を1回のhandoffで作り、既存itemへはチャットIDを明示して送る。閉じたチャットからHomeに落ちる`--item`ルートを避ける。
- 送信結果が不明なら同じチャットで元のコマンドを再実行する。CLIはローカル記録のリクエストIDを照会し、`completed`か`pending`の場合は同じ`--retry-request`で再実行する。`absent`なら配信の有無を確認するまで再送しない。記録するのはIDとハッシュ。
- hookはシェルツールの直接実行向け。別スクリプト、任意のシェル展開、MCP、端末入力、UI操作には効かず、hook失敗時はホストの既定に従う。Antigravityでは起動失敗、タイムアウト、不正JSONで操作を通す。
- `hooks.promptReminder: true`は命名の助言を有効にする。Claude Code/Codexは`UserPromptSubmit`、Antigravityは`SessionStart`。助言だけでは起動元の確認や初回返信前の命名を保証できない。

導入、信頼設定、解除、復旧、SOUL.mdの文面が必要なときは[設定手順](references/setup.md)を読む。
