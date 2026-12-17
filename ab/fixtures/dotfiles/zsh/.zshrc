# Interactive shells only.
setopt auto_cd hist_ignore_dups share_history
HISTFILE="$HOME/.zsh_history"
HISTSIZE=50000
SAVEHIST=50000

# tools installed after login (mise, cargo) need the path again
source "$DOTFILES/zsh/path.zsh"
source "$DOTFILES/zsh/aliases.zsh"

if (( $+commands[mise] )); then
  source <(mise activate zsh)
fi

PROMPT='%F{cyan}%~%f %# '
