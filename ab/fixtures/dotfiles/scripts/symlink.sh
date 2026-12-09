#!/usr/bin/env bash
# Link every managed file into $HOME. Existing real files are kept as <name>.bak.<timestamp>.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# source (relative to the repository) : destination (relative to $HOME)
LINKS=(
	"zsh/.zshenv:.zshenv"
	"zsh/.zshrc:.zshrc"
	"fish/config.fish:.config/fish/config.fish"
	"fish/conf.d/abbr.fish:.config/fish/conf.d/abbr.fish"
	"git/.gitconfig:.gitconfig"
	"git/ignore:.config/git/ignore"
	"mise/config.toml:.config/mise/config.toml"
)

dry_run=0
if [[ "${1:-}" == "--dry-run" ]]; then
	dry_run=1
fi

for entry in "${LINKS[@]}"; do
	src="${ROOT}/${entry%%:*}"
	dst="${HOME}/${entry#*:}"

	if [[ ! -e "${src}" ]]; then
		echo "FAIL: missing source ${src}" >&2
		exit 1
	fi
	if [[ -L "${dst}" && "$(readlink "${dst}")" == "${src}" ]]; then
		continue
	fi
	if ((dry_run)); then
		echo "would link ${dst} -> ${src}"
		continue
	fi

	mkdir -p -- "$(dirname "${dst}")"
	if [[ -e "${dst}" && ! -L "${dst}" ]]; then
		mv -- "${dst}" "${dst}.bak.$(date +%Y%m%d%H%M%S)"
	fi
	ln -sfn -- "${src}" "${dst}"
	echo "linked ${dst} -> ${src}"
done
