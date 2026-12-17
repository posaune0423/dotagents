# dotfiles

macOS 用の設定ファイル。`scripts/symlink.sh` がホームディレクトリへリンクする。

```sh
just link     # リンクを張る（既存の実ファイルは .bak.<timestamp> に退避）
just check    # lint / format / 動作確認
```

## 管理しているファイル

| source                  | destination                       |
| ----------------------- | --------------------------------- |
| `zsh/.zshenv`           | `~/.zshenv`                       |
| `zsh/.zshrc`            | `~/.zshrc`                        |
| `fish/config.fish`      | `~/.config/fish/config.fish`      |
| `fish/conf.d/abbr.fish` | `~/.config/fish/conf.d/abbr.fish` |
| `git/.gitconfig`        | `~/.gitconfig`                    |
| `git/ignore`            | `~/.config/git/ignore`            |
| `mise/config.toml`      | `~/.config/mise/config.toml`      |

## メモ

- zsh と fish の両方を使っているので、alias / abbr は両方に同じものを置く。
- `Brewfile` は `brew bundle` 用。
