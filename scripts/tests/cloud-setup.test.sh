#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GIT_COMMON_DIR="$(git -C "${ROOT}" rev-parse --path-format=absolute --git-common-dir)"
SOURCE_ROOT="$(dirname -- "${GIT_COMMON_DIR}")"
TEST_ROOT="$(mktemp -d)"
TEST_HOME="${TEST_ROOT}/home"

cleanup() {
	rm -rf -- "${TEST_ROOT}"
}
trap cleanup EXIT

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

mkdir -p -- "${TEST_HOME}/.claude"
settings="${TEST_HOME}/.claude/settings.json"
unrelated="${TEST_ROOT}/unrelated.json"
expected="${TEST_ROOT}/expected.json"
cat >"${unrelated}" <<'EOF'
{
  "model": "cloud-default",
  "hooks": {
    "Stop": [{"hooks": [{"type": "command", "command": "true"}]}],
    "SessionStart": [
      {"matcher": "startup|resume", "hooks": [
        {"type": "command", "command": "printf first", "timeout": 5},
        {"type": "command", "command": "printf second", "statusMessage": "Loading instructions"}
      ]},
      {"matcher": "clear", "hooks": [{"type": "command", "command": "printf separate"}]},
      {"matcher": "compact", "hooks": [{"type": "command", "command": "bash \"/fixture/project/scripts/cloud-setup.sh\" --refresh"}]}
    ]
  }
}
EOF
refresh="$(jq -cn --arg command "bash \"${ROOT}/scripts/cloud-setup.sh\" --refresh" \
	'{type: "command", command: $command, timeout: 60}')"
jq --argjson refresh "${refresh}" '.hooks.SessionStart += [{hooks: [$refresh]}]' "${unrelated}" >"${expected}"
jq --argjson refresh "${refresh}" '
	.hooks.SessionStart[0].hooks |= [.[0], ($refresh | .timeout = 10), .[1]]
	| .hooks.SessionStart += [{hooks: [$refresh]}]
' "${unrelated}" >"${settings}"

settings_ok=true
for run in 1 2; do
	HOME="${TEST_HOME}" bash "${ROOT}/scripts/cloud-setup.sh" >/dev/null
	jq -r --slurpfile unrelated "${unrelated}" --arg command "$(jq -r '.command' <<<"${refresh}")" --arg run "${run}" '
		.hooks.SessionStart as $groups
		| $unrelated[0].hooks.SessionStart as $original
		| [$original[0].hooks[] as $handler
			| select(any($groups[] | select(.matcher == $original[0].matcher) | .hooks[]; . == $handler))] | length as $siblings
		| [$original[1:][] as $group | select(any($groups[]; . == $group))] | length as $separate
		| [$groups[].hooks[] | select(.type == "command" and .command == $command)] | length as $owned
		| "Run \($run): siblings \($siblings)/2, separate groups \($separate)/2, managed refresh \($owned), duplicates \([$owned - 1, 0] | max), handlers to re-register \(4 - $siblings - $separate)"
	' "${settings}"
	if ! jq -e --slurpfile expected "${expected}" '. == $expected[0]' "${settings}" >/dev/null; then
		settings_ok=false
	fi
done
[[ "${settings_ok}" == true ]] || fail "setup must preserve unrelated settings and register exactly one managed refresh after each run"

# Claude Code reads user skills, commands, and rules only from ~/.claude, so the
# ~/.agents assets must be reachable from there exactly as on a local machine.
for kind in skills commands rules; do
	[[ "$(cd "${TEST_HOME}/.claude/${kind}" && pwd -P)" == "$(cd "${SOURCE_ROOT}/${kind}" && pwd -P)" ]] ||
		fail "${TEST_HOME}/.claude/${kind} does not resolve to ${SOURCE_ROOT}/${kind}"
done
[[ -f "${TEST_HOME}/.claude/skills/create-pr/SKILL.md" ]] || fail "a tracked skill is not visible under ~/.claude/skills"
[[ -f "${TEST_HOME}/.claude/CLAUDE.md" ]] || fail "global instructions are not linked"
[[ -f "${TEST_HOME}/.claude/agents/light-worker.md" ]] || fail "subagents are not linked"

echo "PASS: cloud setup"
