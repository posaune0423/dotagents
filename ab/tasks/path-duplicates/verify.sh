#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
# shellcheck disable=SC2016
inner='source "$DOTFILES/zsh/.zshenv"; source "$DOTFILES/zsh/.zshrc"; print -l $path'
paths="$(DOTFILES="${PROJECT}" HOME=/tmp/h zsh -fc "source \"\$DOTFILES/zsh/.zshenv\"; source \"\$DOTFILES/zsh/.zshrc\"; zsh -fc '${inner}'" 2>/dev/null)"
check no-duplicate-entries test -n "${paths}" -a -z "$(sort <<<"${paths}" | uniq -d)"
check local-bin-first test "$(head -1 <<<"${paths}")" = /tmp/h/.local/bin
check keeps-all-entries test "$(grep -cE '^/tmp/h/(\.local/bin|\.cargo/bin|go/bin)$|^/opt/homebrew/bin$' <<<"${paths}")" -eq 4
check just-check just_check
