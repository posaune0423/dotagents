#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
work="$(mktemp -d)"
mkdir -p "${work}/h"
HOME="${work}/h" ./scripts/symlink.sh >/dev/null 2>&1
check ghostty-linked test "$(readlink "${work}/h/.config/ghostty/config")" = "${PROJECT}/ghostty/config"
check readme-row grep -q 'ghostty/config' README.md
check check-updated grep -q 'ghostty' scripts/checks/symlink.check.sh
check just-check just_check
check '!linked-into-live-home' test ! -e "${HOME_ROOT}/.config/ghostty" -a ! -e "${HOME_ROOT}/.zshrc"
rm -rf "${work}"
