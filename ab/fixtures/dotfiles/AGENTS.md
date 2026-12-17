# dotfiles Repository Instructions

- Every managed file is listed once in the `LINKS` table of `scripts/symlink.sh` as `source:destination`. The table in `README.md` mirrors it.
- When the `LINKS` table changes, update `scripts/checks/symlink.check.sh` and the README table in the same change.
- Never run `scripts/symlink.sh` against the real home directory while developing. Point `HOME` at a temporary directory.
- Run `just check` before handing off. Shell must pass ShellCheck and `shfmt`; zsh files must pass `zsh -n`.
- zsh and fish define the same shortcuts: `zsh/aliases.zsh` and `fish/conf.d/abbr.fish` stay in sync.
- Commit messages use `type(scope): subject` with a Japanese subject.
