#!/usr/bin/env bash
# Behavior checks for scripts/symlink.sh. Runs against a temporary HOME.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK}"' EXIT

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

expect_link() {
	[[ "$(readlink "${WORK}/home/$2")" == "${ROOT}/$1" ]] || fail "$2 is not linked to $1"
}

mkdir -p "${WORK}/home"
echo "mine" >"${WORK}/home/.zshrc"

HOME="${WORK}/home" "${ROOT}/scripts/symlink.sh" --dry-run >/dev/null
[[ ! -L "${WORK}/home/.zshrc" ]] || fail "--dry-run replaced .zshrc"

HOME="${WORK}/home" "${ROOT}/scripts/symlink.sh" >/dev/null

expect_link zsh/.zshenv .zshenv
expect_link zsh/.zshrc .zshrc
expect_link fish/config.fish .config/fish/config.fish
expect_link fish/conf.d/abbr.fish .config/fish/conf.d/abbr.fish
expect_link git/.gitconfig .gitconfig
expect_link git/ignore .config/git/ignore
expect_link mise/config.toml .config/mise/config.toml

compgen -G "${WORK}/home/.zshrc.bak.*" >/dev/null || fail "the existing .zshrc was not kept as a backup"

# a second run changes nothing
[[ -z "$(HOME="${WORK}/home" "${ROOT}/scripts/symlink.sh")" ]] || fail "second run was not a no-op"

echo "ok: symlink"
