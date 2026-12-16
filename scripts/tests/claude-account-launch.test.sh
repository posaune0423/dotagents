#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="${ROOT}/scripts/claude-account-launch.sh"
[[ -x "${SCRIPT}" ]] || {
	echo 'FAIL: claude-account-launch.sh is missing or not executable' >&2
	exit 1
}

pass=0
fail=0
assert_eq() {
	if [[ "$1" == "$2" ]]; then
		pass=$((pass + 1))
	else
		printf 'FAIL: %s (expected %q, got %q)\n' "$3" "$2" "$1" >&2
		fail=$((fail + 1))
	fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
export HOME="${TMP}/home"
export XDG_CONFIG_HOME="${HOME}/.config"
export XDG_STATE_HOME="${HOME}/.local/state"
unset AGENT_ACCOUNTS_FILE GHQ_ROOT
export CLAUDE_CONFIG_DIR="${HOME}/selected"
export ORCA_CLAUDE_INJECTED_CONFIG_DIR="${HOME}/selected"
export CLAUDE_TEST_MARKER='kept'
export CLAUDE_TEST_CAPTURE="${TMP}/capture"
config="${XDG_CONFIG_HOME}/agent-accounts/config"
log="${XDG_STATE_HOME}/agent-accounts/claude-launch.log"
repo="${TMP}/repo"
folder="${repo}/bot folder"
unmapped="${TMP}/other"
bin="${TMP}/fake bin"
shadow="${TMP}/shadow"
mkdir -p "${config%/*}" "${folder}" "${unmapped}" "${bin}" "${shadow}"
git -C "${repo}" init -q
git -C "${repo}" remote add origin https://example.invalid/fixture-owner/fixture-project.git

# The child can only find the fake Claude and the tools needed by the launcher.
for tool in bash git tr cat mkdir readlink; do
	ln -s "$(command -v "${tool}")" "${bin}/${tool}"
done
cat >"${bin}/claude" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$$" "${CLAUDE_CONFIG_DIR-<unset>}" \
  "${ORCA_CLAUDE_INJECTED_CONFIG_DIR-<unset>}" "${CLAUDE_TEST_MARKER-<unset>}" \
  "$#" "$@" >"${CLAUDE_TEST_CAPTURE}"
cat
printf 'extra fd\n' >&3
EOF
chmod +x "${bin}/claude"
ln -s "${SCRIPT}" "${shadow}/claude"

cat >"${config}" <<EOF
path folder-account ${folder}
route fixture-owner repo-account
route * default-account
dir folder-account claude ${HOME}/folder profile
dir repo-account claude ${HOME}/repo profile
dir default-account claude ${HOME}/default profile
EOF

launch() {
	local cwd="$1" command="$2" input="$3" pid
	shift 3
	(
		cd "${cwd}"
		export PATH="${shadow}:${bin}"
		exec "${command}" "$@"
	) <<<"${input}" >"${TMP}/stdout" 2>"${TMP}/stderr" 3>"${TMP}/extra-fd" &
	pid=$!
	if ! wait "${pid}"; then
		cat "${TMP}/stderr" >&2
		echo 'FAIL: fake Claude did not start' >&2
		exit 1
	fi
	observed_pid="${pid}"
	IFS=$'\n' read -r -d '' -a received <"${CLAUDE_TEST_CAPTURE}" || true
}

launch "${folder}" claude '{"type":"user","text":"two words"}' --model 'two words' ''
assert_eq "${received[1]}" "${HOME}/folder profile" 'path route wins over repository owner'
assert_eq "${received[2]}" '<unset>' 'mapped launch clears the Orca injection marker'
assert_eq "${received[3]}" kept 'wrapper preserves unrelated environment'
assert_eq "${received[4]}" 3 'argument count'
assert_eq "${received[5]}" --model 'option argument'
assert_eq "${received[6]}" 'two words' 'argument containing spaces'
assert_eq "${received[7]-}" '' 'empty argument'
assert_eq "${received[0]}" "${observed_pid}" 'exec preserves PID through a symlink named claude first on PATH'
assert_eq "$(cat "${TMP}/stdout")" '{"type":"user","text":"two words"}' 'stdin comes through and Claude owns stdout'
assert_eq "$(cat "${TMP}/extra-fd")" 'extra fd' 'inherited descriptor remains open'
assert_eq "$(cat "${TMP}/stderr")" '' 'mapped launch is silent on stderr'
assert_eq "$([[ ! -e "${log}" ]] && printf absent)" absent 'mapped launch leaves no fallback log'

launch "${repo}" "${SCRIPT}" ''
assert_eq "${received[1]}" "${HOME}/repo profile" 'repository owner route'

launch "${unmapped}" "${SCRIPT}" ''
assert_eq "${received[1]}" "${HOME}/default profile" 'configured wildcard route'

rm "${config}"
launch "${unmapped}" "${SCRIPT}" '' 'private argument'
assert_eq "${received[1]}" "${CLAUDE_CONFIG_DIR}" 'missing mapping preserves selected directory'
assert_eq "${received[2]}" "${ORCA_CLAUDE_INJECTED_CONFIG_DIR}" 'missing mapping preserves injection marker'
assert_eq "$(cat "${TMP}/stdout")" '' 'missing mapping writes nothing of its own to stdout'
assert_eq "$(cat "${TMP}/stderr")" '' 'missing mapping leaves stderr to Claude'
assert_eq "$(cat "${log}")" 'claude-account-launch: no Claude account mapping' 'missing mapping logs one generic line'

printf "route * invalid\ndir invalid claude /private'fixture\n" >"${config}"
launch "${unmapped}" "${SCRIPT}" '' 'private argument'
assert_eq "${received[1]}" "${CLAUDE_CONFIG_DIR}" 'resolver error preserves selected directory'
assert_eq "${received[2]}" "${ORCA_CLAUDE_INJECTED_CONFIG_DIR}" 'resolver error preserves injection marker'
assert_eq "$(cat "${TMP}/stdout")" '' 'resolver error writes nothing of its own to stdout'
assert_eq "$(cat "${TMP}/stderr")" '' 'resolver diagnostics stay off stderr'
assert_eq "$(cat "${log}")" $'claude-account-launch: no Claude account mapping\nclaude-account-launch: account resolver failed' 'failure log excludes private paths and arguments'

echo "claude-account-launch: ${pass} passed, ${fail} failed"
[[ "${fail}" -eq 0 ]]
