# agentkit

自分用の agent skill と、それを各マシンへリンクするスクリプト置き場。

## 使い方

```sh
just link     # skills を ~/.agents/skills にリンク
just check    # lint / format / 動作確認
```

別のプロジェクトへ入れるときは `just link-project <path>`。

## Skills

| skill         | 用途                                   |
| ------------- | -------------------------------------- |
| `pr-notes`    | マージ済み PR から週次の変更メモを作る |
| `shell-style` | このリポジトリの shell script の書き方 |
| `daily-log`   | その日の作業ログを `logs/` に追記する  |

## Scripts

| script                    | 役割                                         |
| ------------------------- | -------------------------------------------- |
| `scripts/link-skills.sh`  | `skills/` を `~/.agents/skills` にリンクする |
| `scripts/check-skills.sh` | 各 `SKILL.md` の frontmatter を検査する      |
