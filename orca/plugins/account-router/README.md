# Account Router

ワークスペースのフォーカス時は、`scripts/agent-account.sh` の対応表から Orca の Codex アカウントを選択します。Claude Code と Codex のターミナル起動時は `agent.launch.before` が起動コマンドに対応する環境変数を付けます。

Claude chat の振り分けには、Orca の **Settings → Agents → Claude Code → Command** に `scripts/claude-account-launch.sh` の絶対パスを設定してください。ラッパーは起動ディレクトリからアカウントを決めます。Command が既定値なら、新規 Claude chat は Orca で選択中のアカウントを使います。[設定手順](../../../README.md#orca-14311-で-claude-code-の起動コマンドを設定する)

## フォールバック

- フォーカス先のローカルパス、対応表のマッピング、または Orca 管理の Codex ID が取得できなければ、Codex は選択中のアカウントを使います。解決や選択に失敗した場合、plugin は次の `workspace.changed` で再試行できます。
- Claude ラッパーが resolver を実行できない場合や、対応表に Claude のディレクトリがなければ、受け取った環境で起動します。Claude CLI が `PATH` に見つからなければ終了コード 127 を返します。
- ターミナルの起動フックでローカルパスや使えるディレクトリを解決できない場合、元の起動コマンドで続行します。
- 使用量表示、自動切り替え、既存 Claude chat の再開は Orca が記録したアカウントに依存します。ラッパーが実際に起動したアカウントと異なる場合があります。

## 更新と取り消し

通常のフォルダインストールでは Orca が plugin をコピーします。変更を取り込んだメインの checkout で `orca plugin install "$PWD/orca/plugins/account-router"` を再実行してください。Orca が承認を求めた場合は表示された内容を確認します。[Orca 1.4.311 のコピー処理](https://github.com/stablyai/orca/blob/v1.4.311/src/main/plugins/installation/plugin-install-staging.ts#L194-L243)

フォーカス時に Claude も選択する挙動に戻すには、この変更を打ち消した版を同じコマンドでインストールします。アカウント選択を戻した後、ラッパーの利用もやめる場合は **Command** を以前の値に戻します。以前が既定値なら **Reset** を押します。

## テスト

`orca plugin test orca/plugins/account-router` は、実機のアカウントを切り替えずにフォーカスと起動フックを検証します。
