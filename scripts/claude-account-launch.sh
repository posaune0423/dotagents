#!/usr/bin/env bash
set -euo pipefail

script="${BASH_SOURCE[0]}"
[[ "${script}" == /* ]] || script="${PWD}/${script}"
while [[ -L "${script}" ]]; do
	target="$(readlink "${script}")"
	case "${target}" in
	/*) script="${target}" ;;
	*) script="${script%/*}/${target}" ;;
	esac
done

log_fallback() (
	local state_dir="${XDG_STATE_HOME:-${HOME}/.local/state}/agent-accounts"
	umask 077
	mkdir -p -- "${state_dir}" && printf 'claude-account-launch: %s\n' "$1" >>"${state_dir}/claude-launch.log"
)

fallback='account resolver failed'
if resolution="$("${script%/*}/agent-account.sh" --dir "${PWD}" </dev/null 2>/dev/null)"; then
	fallback='no Claude account mapping'
	while IFS= read -r line; do
		if [[ "${line}" == claude=?* ]]; then
			export CLAUDE_CONFIG_DIR="${line#claude=}"
			unset ORCA_CLAUDE_INJECTED_CONFIG_DIR
			fallback=''
			break
		fi
	done <<<"${resolution}"
fi
if [[ -n "${fallback}" ]]; then
	log_fallback "${fallback}" 2>/dev/null || true
fi

# Compare file identity so an alias named claude can appear before the real CLI on PATH.
claude_executable=''
while IFS= read -r candidate; do
	[[ "${candidate}" -ef "${script}" ]] && continue
	claude_executable="${candidate}"
	break
done < <(type -aP claude)
if [[ -n "${claude_executable}" ]]; then
	exec -- "${claude_executable}" "$@"
fi

printf '%s\n' 'claude-account-launch: Claude executable not found on PATH' >&2
exit 127
