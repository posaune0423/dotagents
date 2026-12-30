#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GIT_COMMON_DIR="$(git -C "${ROOT}" rev-parse --path-format=absolute --git-common-dir)"
SOURCE_ROOT="$(dirname -- "${GIT_COMMON_DIR}")"
TEST_ROOT="$(mktemp -d)"
TEST_HOME="${TEST_ROOT}/home"
browser_skills=(browser-workflow browser-account-check playwright-cli playwright-test)
orca_skills=(orca-cli orca-computer-use orca-per-workspace-env orchestration)
export HOME="${TEST_HOME}"
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_CONFIG_NOSYSTEM=1

cleanup() {
	rm -rf -- "${TEST_ROOT}"
}
trap cleanup EXIT

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

assert_link() {
	local path="$1"
	local expected="$2"

	[[ -L "${path}" ]] || fail "expected symlink: ${path}"
	[[ "$(readlink -- "${path}")" == "${expected}" ]] ||
		fail "unexpected target: ${path} -> $(readlink -- "${path}") (expected ${expected})"
}

mkdir -p -- \
	"${TEST_HOME}/.agents/schedules" \
	"${TEST_HOME}/.codex/automations" \
	"${TEST_HOME}/.claude/agents" \
	"${TEST_HOME}/.claude/scheduled-tasks" \
	"${TEST_HOME}/.gemini"
printf '%s\n' "local-codex-config" >"${TEST_HOME}/.codex/config.toml"
printf '%s\n' "local-claude-settings" >"${TEST_HOME}/.claude/settings.json"
printf '%s\n' "previous-global-instructions" >"${TEST_HOME}/.codex/AGENTS.md"
printf '%s\n' "previous-agent" >"${TEST_HOME}/.claude/agents/local.md"
printf '%s\n' "local-shared-schedule" >"${TEST_HOME}/.agents/schedules/local.txt"
printf '%s\n' "local-codex-automation" >"${TEST_HOME}/.codex/automations/local.txt"
printf '%s\n' "local-claude-schedule" >"${TEST_HOME}/.claude/scheduled-tasks/local.txt"

HOME="${TEST_HOME}" bash "${ROOT}/scripts/link-dotagents.sh" --home --all --tool-links
HOME="${TEST_HOME}" bash "${ROOT}/scripts/link-dotagents.sh" --home --all --tool-links

assert_link "${TEST_HOME}/.agents/skills" "${SOURCE_ROOT}/skills"
[[ ! -e "${ROOT}/skills/topic-chat" && ! -L "${ROOT}/skills/topic-chat" ]] ||
	fail "topic-chat must stay outside the global skills catalog"
assert_link "${TEST_HOME}/.agents/commands" "${SOURCE_ROOT}/commands"
assert_link "${TEST_HOME}/.agents/rules" "${SOURCE_ROOT}/rules"
assert_link "${TEST_HOME}/.codex/AGENTS.md" "${SOURCE_ROOT}/codex/AGENTS.md"
assert_link "${TEST_HOME}/.codex/agents" "${SOURCE_ROOT}/codex/agents"
assert_link "${TEST_HOME}/.codex/hooks" "${SOURCE_ROOT}/codex/hooks"
assert_link "${TEST_HOME}/.codex/hooks.json" "${SOURCE_ROOT}/codex/hooks.json"
assert_link "${TEST_HOME}/.claude/CLAUDE.md" "${SOURCE_ROOT}/claude/CLAUDE.md"
assert_link "${TEST_HOME}/.claude/agents" "${SOURCE_ROOT}/claude/agents"
assert_link "${TEST_HOME}/.claude/hooks" "${SOURCE_ROOT}/claude/hooks"
assert_link "${TEST_HOME}/.gemini/GEMINI.md" "${SOURCE_ROOT}/gemini/GEMINI.md"

shopt -s nullglob
codex_instruction_backups=("${TEST_HOME}/.codex/AGENTS.md.bak."*)
claude_agent_backups=("${TEST_HOME}/.claude/agents.bak."*)
shopt -u nullglob
[[ "${#codex_instruction_backups[@]}" -eq 1 ]] || fail "expected one Codex instruction backup"
[[ "$(<"${codex_instruction_backups[0]}")" == "previous-global-instructions" ]] ||
	fail "Codex instruction backup lost content"
[[ "${#claude_agent_backups[@]}" -eq 1 ]] || fail "expected one Claude agents backup"
[[ "$(<"${claude_agent_backups[0]}/local.md")" == "previous-agent" ]] ||
	fail "Claude agents backup lost content"

[[ ! -L "${TEST_HOME}/.codex/config.toml" ]] || fail "Codex config must stay home-local"
[[ "$(<"${TEST_HOME}/.codex/config.toml")" == "local-codex-config" ]] || fail "Codex config was modified"
[[ ! -L "${TEST_HOME}/.claude/settings.json" ]] || fail "Claude settings must stay home-local"
[[ "$(<"${TEST_HOME}/.claude/settings.json")" == "local-claude-settings" ]] || fail "Claude settings were modified"
[[ ! -L "${TEST_HOME}/.agents/schedules" ]] || fail "shared schedules must not be linked globally"
[[ "$(<"${TEST_HOME}/.agents/schedules/local.txt")" == "local-shared-schedule" ]] ||
	fail "global schedule state was modified"
[[ ! -L "${TEST_HOME}/.codex/automations" ]] || fail "Codex automations must stay home-local"
[[ "$(<"${TEST_HOME}/.codex/automations/local.txt")" == "local-codex-automation" ]] ||
	fail "Codex automation state was modified"
[[ ! -L "${TEST_HOME}/.claude/scheduled-tasks" ]] || fail "Claude schedules must stay home-local"
[[ "$(<"${TEST_HOME}/.claude/scheduled-tasks/local.txt")" == "local-claude-schedule" ]] ||
	fail "Claude schedule state was modified"

assert_link "${ROOT}/claude/CLAUDE.md" "../codex/AGENTS.md"
assert_link "${ROOT}/gemini/GEMINI.md" "../codex/AGENTS.md"

review_rc=0
jq -e '
	.env == {
		CLAUDE_CODE_RETRY_WATCHDOG: "1",
		CLAUDE_CODE_MAX_RETRIES: "1000",
		CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS: "180000",
		CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS: "60000"
	}
	and .remoteControlAtStartup == true
' "${ROOT}/claude/settings.template.json" >/dev/null || {
	echo "FAIL: Claude settings template env must hold only the retry settings, with Remote Control on at startup" >&2
	review_rc=1
}
for settings in "${ROOT}/claude/settings.json" "${ROOT}/claude/settings.template.json"; do
	jq -e '
		.autoCompactEnabled == true
		and (.env | has("CLAUDE_AUTOCOMPACT_PCT_OVERRIDE") | not)
		and .autoCompactWindow == 400000
	' "${settings}" >/dev/null || {
		echo "FAIL: ${settings#"${ROOT}/"} must enable auto-compaction with a 400K window and no percentage override" >&2
		review_rc=1
	}
done
jq -e '.remoteControlAtStartup == true' "${ROOT}/claude/settings.json" >/dev/null || {
	echo "FAIL: Claude reference settings must start Remote Control automatically" >&2
	review_rc=1
}
jq -e '.extraKnownMarketplaces["pstack-orca"].autoUpdate == true' "${ROOT}/claude/settings.json" >/dev/null || {
	echo "FAIL: Claude reference settings must keep auto-update on for the pstack-orca marketplace" >&2
	review_rc=1
}
jq -e '
	.hooks.UserPromptSubmit == [
		{
			"hooks": [
				{
					"type": "command",
					"command": "~/.codex/hooks/user_prompt_submit_proactive_context.sh"
				}
			]
		}
	]
' "${ROOT}/codex/hooks.json" >/dev/null || {
	echo "FAIL: Codex UserPromptSubmit hook must register the proactive-context command" >&2
	review_rc=1
}
[[ "${review_rc}" -eq 0 ]] || fail "review finding regressions detected"

HOME="${TEST_HOME}" bash "${ROOT}/scripts/link-dotagents.sh" --verify

ln -sfn -- "${TEST_ROOT}/wrong-target" "${TEST_HOME}/.gemini/GEMINI.md"
if HOME="${TEST_HOME}" bash "${ROOT}/scripts/link-dotagents.sh" --verify >/dev/null 2>&1; then
	fail "verification must reject a drifted managed link"
fi

HOME="${TEST_HOME}" bash "${ROOT}/scripts/relink-codex-prompts.sh"
assert_link "${TEST_HOME}/.codex/prompts" "${TEST_HOME}/.agents/commands"
assert_link "${TEST_HOME}/.codex/hooks" "${SOURCE_ROOT}/codex/hooks"
assert_link "${TEST_HOME}/.codex/hooks.json" "${SOURCE_ROOT}/codex/hooks.json"
assert_link "${TEST_HOME}/.claude/hooks" "${SOURCE_ROOT}/claude/hooks"

FIXTURE_MAIN="${TEST_ROOT}/fixture-main"
FIXTURE_WORKTREE="${TEST_ROOT}/fixture-worktree"
WORKTREE_HOME="${TEST_ROOT}/worktree-home"
mkdir -p -- \
	"${FIXTURE_MAIN}/scripts" \
	"${FIXTURE_MAIN}/bots/skills/private-fixture" \
	"${FIXTURE_MAIN}/skills" \
	"${FIXTURE_MAIN}/commands" \
	"${FIXTURE_MAIN}/rules" \
	"${FIXTURE_MAIN}/codex/agents" \
	"${FIXTURE_MAIN}/codex/hooks" \
	"${FIXTURE_MAIN}/claude/agents" \
	"${FIXTURE_MAIN}/claude/hooks" \
	"${FIXTURE_MAIN}/gemini"
cp -- "${ROOT}/scripts/link-dotagents.sh" "${FIXTURE_MAIN}/scripts/link-dotagents.sh"
printf '%s\n' "global" >"${FIXTURE_MAIN}/codex/AGENTS.md"
printf '%s\n' '{}' >"${FIXTURE_MAIN}/codex/hooks.json"
touch \
	"${FIXTURE_MAIN}/bots/skills/private-fixture/SKILL.md" \
	"${FIXTURE_MAIN}/commands/.keep" \
	"${FIXTURE_MAIN}/rules/.keep" \
	"${FIXTURE_MAIN}/codex/agents/.keep" \
	"${FIXTURE_MAIN}/codex/hooks/.keep" \
	"${FIXTURE_MAIN}/claude/agents/.keep" \
	"${FIXTURE_MAIN}/claude/hooks/.keep"
for skill in "${browser_skills[@]}"; do
	mkdir -p -- "${FIXTURE_MAIN}/skills/${skill}"
	printf '%s\n' "${skill}" >"${FIXTURE_MAIN}/skills/${skill}/SKILL.md"
done
ln -s ../codex/AGENTS.md "${FIXTURE_MAIN}/claude/CLAUDE.md"
ln -s ../codex/AGENTS.md "${FIXTURE_MAIN}/gemini/GEMINI.md"
git -C "${FIXTURE_MAIN}" init -q
git -C "${FIXTURE_MAIN}" add .
git -C "${FIXTURE_MAIN}" -c user.name=test -c user.email=test@example.com commit -qm fixture
git -C "${FIXTURE_MAIN}" worktree add -q --detach "${FIXTURE_WORKTREE}"
FIXTURE_MAIN_CANONICAL="$(cd "${FIXTURE_MAIN}" && pwd -P)"
ANTIGRAVITY_SKILLS_DIR="${WORKTREE_HOME}/.gemini/config/skills"
ANTIGRAVITY_TARGET_PREFIX="../../../../fixture-main/skills"

SUPERPROJECT="${TEST_ROOT}/dotfiles"
SUBMODULE_HOME="${TEST_ROOT}/submodule-home"
mkdir -- "${SUBMODULE_HOME}"
git init -q "${SUPERPROJECT}"
git -C "${SUPERPROJECT}" -c protocol.file.allow=always submodule add -q "${FIXTURE_MAIN}" dotagents
if HOME="${SUBMODULE_HOME}" bash "${SUPERPROJECT}/dotagents/scripts/link-dotagents.sh" --home --all --tool-links >"${TEST_ROOT}/submodule.log" 2>&1; then
	fail "global linker accepted a submodule checkout"
fi
if HOME="${SUBMODULE_HOME}" bash "${SUPERPROJECT}/dotagents/scripts/link-dotagents.sh" --verify >>"${TEST_ROOT}/submodule.log" 2>&1; then
	fail "global verifier accepted a submodule checkout"
fi
[[ "$(rg -c 'submodule.*standalone main dotagents checkout' "${TEST_ROOT}/submodule.log")" == 2 ]] ||
	fail "expected a standalone checkout diagnostic from both modes: $(cat "${TEST_ROOT}/submodule.log")"
[[ -z "$(ls -A -- "${SUBMODULE_HOME}")" ]] || fail "global linker wrote to HOME before rejecting the submodule"

HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --home --all --tool-links
assert_link "${WORKTREE_HOME}/.codex/AGENTS.md" "${FIXTURE_MAIN_CANONICAL}/codex/AGENTS.md"
assert_link "${WORKTREE_HOME}/.claude/agents" "${FIXTURE_MAIN_CANONICAL}/claude/agents"
assert_link "${WORKTREE_HOME}/.claude/hooks" "${FIXTURE_MAIN_CANONICAL}/claude/hooks"
assert_link "${WORKTREE_HOME}/.agents/skills" "${FIXTURE_MAIN_CANONICAL}/skills"
[[ ! -e "${WORKTREE_HOME}/.agents/skills/private-fixture" ]] || fail "global link exposed a bot-only skill"
for skill in "${browser_skills[@]}"; do
	assert_link "${ANTIGRAVITY_SKILLS_DIR}/${skill}" "${ANTIGRAVITY_TARGET_PREFIX}/${skill}"
done
for skill in "${orca_skills[@]}"; do
	[[ ! -L "${ANTIGRAVITY_SKILLS_DIR}/${skill}" ]] || fail "linked an Orca skill without a local source: ${skill}"
done
HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify

for skill in "${orca_skills[@]}"; do
	mkdir -p -- "${FIXTURE_MAIN}/skills/${skill}"
	printf '%s\n' "${skill}" >"${FIXTURE_MAIN}/skills/${skill}/SKILL.md"
done

rm -- "${ANTIGRAVITY_SKILLS_DIR}/browser-workflow"
ln -sfn -- "${ANTIGRAVITY_TARGET_PREFIX}/playwright-test" "${ANTIGRAVITY_SKILLS_DIR}/playwright-cli"
ln -sfn -- "${ANTIGRAVITY_TARGET_PREFIX}/missing/../playwright-test" "${ANTIGRAVITY_SKILLS_DIR}/playwright-test"
ln -s -- "${ANTIGRAVITY_TARGET_PREFIX}/orca-cli" "${ANTIGRAVITY_SKILLS_DIR}/orca-cli"
mkdir -- "${ANTIGRAVITY_SKILLS_DIR}/orchestration" "${ANTIGRAVITY_SKILLS_DIR}/local-skill"
printf '%s\n' "previous-orchestration" >"${ANTIGRAVITY_SKILLS_DIR}/orchestration/SKILL.md"
printf '%s\n' "local-skill" >"${ANTIGRAVITY_SKILLS_DIR}/local-skill/SKILL.md"
ln -s -- local-skill "${ANTIGRAVITY_SKILLS_DIR}/local-alias"

if HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify >"${TEST_ROOT}/antigravity.log" 2>&1; then
	fail "verification accepted missing and unexpected Antigravity skill links"
fi
rg -F "MISSING: ${ANTIGRAVITY_SKILLS_DIR}/browser-workflow" "${TEST_ROOT}/antigravity.log"
rg -F "MISSING: ${ANTIGRAVITY_SKILLS_DIR}/orca-computer-use" "${TEST_ROOT}/antigravity.log"
rg -F "UNEXPECTED TARGET: ${ANTIGRAVITY_SKILLS_DIR}/playwright-cli" "${TEST_ROOT}/antigravity.log"
rg -F "BROKEN: ${ANTIGRAVITY_SKILLS_DIR}/playwright-test" "${TEST_ROOT}/antigravity.log"
rg -F "DRIFT (not a symlink): ${ANTIGRAVITY_SKILLS_DIR}/orchestration" "${TEST_ROOT}/antigravity.log"
assert_link "${ANTIGRAVITY_SKILLS_DIR}/playwright-cli" "${ANTIGRAVITY_TARGET_PREFIX}/playwright-test"

for attempt in 1 2; do
	HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --home --all --tool-links
	for skill in "${browser_skills[@]}" "${orca_skills[@]}"; do
		assert_link "${ANTIGRAVITY_SKILLS_DIR}/${skill}" "${ANTIGRAVITY_TARGET_PREFIX}/${skill}"
		[[ "$(<"${ANTIGRAVITY_SKILLS_DIR}/${skill}/SKILL.md")" == "${skill}" ]] ||
			fail "Antigravity skill is unreadable after link run ${attempt}: ${skill}"
	done
done
shopt -s nullglob
orchestration_backups=("${ANTIGRAVITY_SKILLS_DIR}/orchestration.bak."*)
shopt -u nullglob
[[ "${#orchestration_backups[@]}" -eq 1 ]] || fail "expected one orchestration skill backup"
[[ "$(<"${orchestration_backups[0]}/SKILL.md")" == "previous-orchestration" ]] ||
	fail "orchestration skill backup lost content"
[[ "$(<"${ANTIGRAVITY_SKILLS_DIR}/local-skill/SKILL.md")" == "local-skill" ]] || fail "local skill was modified"
assert_link "${ANTIGRAVITY_SKILLS_DIR}/local-alias" "local-skill"
HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify

mv -- "${FIXTURE_MAIN}/skills/orca-cli" "${TEST_ROOT}/orca-cli"
if HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify >"${TEST_ROOT}/removed-skill.log" 2>&1; then
	fail "verification accepted a link to a removed Orca skill source"
fi
rg -F "BROKEN: ${ANTIGRAVITY_SKILLS_DIR}/orca-cli" "${TEST_ROOT}/removed-skill.log"
mv -- "${TEST_ROOT}/orca-cli" "${FIXTURE_MAIN}/skills/orca-cli"

ALIASED_HOME="${TEST_ROOT}/aliased-home"
mkdir -p -- "${ALIASED_HOME}/.gemini/config"
ln -s -- "${FIXTURE_MAIN_CANONICAL}/skills" "${ALIASED_HOME}/.gemini/config/skills"
if HOME="${ALIASED_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --tool-links >"${TEST_ROOT}/aliased.log" 2>&1; then
	fail "global linker accepted an Antigravity skills directory pointing at the source catalog"
fi
rg -F "Antigravity skills directory points at the source catalog" "${TEST_ROOT}/aliased.log"
[[ ! -L "${FIXTURE_MAIN}/skills/browser-workflow" ]] || fail "linker replaced the source skill"
[[ "$(<"${FIXTURE_MAIN}/skills/browser-workflow/SKILL.md")" == "browser-workflow" ]] || fail "linker modified the source skill"

typography_fixture="${FIXTURE_MAIN}/claude/hooks/fix-ja-typography.ts"
printf 'import "./missing-typography-dependency.ts"\n' >"${typography_fixture}"
if HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify >"${TEST_ROOT}/typography.log" 2>&1; then
	fail "global verifier accepted an unloadable Japanese typography hook"
fi
rg -F "Japanese typography hook cannot load" "${TEST_ROOT}/typography.log"
printf 'export {}\n' >"${typography_fixture}"
HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify

ln -s bots/skills/private-fixture "${FIXTURE_MAIN}/indirect"
ln -s ../indirect "${FIXTURE_MAIN}/skills/alias"
if HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify >"${TEST_ROOT}/private-alias.log" 2>&1; then
	fail "global verifier did not detect an alias to a bot-only skill"
fi
rg -F "skills/alias" "${TEST_ROOT}/private-alias.log"
assert_link "${FIXTURE_MAIN}/skills/alias" "../indirect"
rm -- "${FIXTURE_MAIN}/skills/alias"

ln -s ../missing "${FIXTURE_MAIN}/skills/private-fixture"
if HOME="${WORKTREE_HOME}" bash "${FIXTURE_WORKTREE}/scripts/link-dotagents.sh" --verify >"${TEST_ROOT}/private-leak.log" 2>&1; then
	fail "global verifier did not detect a bot-only skill"
fi
rg -F "bot-only skill" "${TEST_ROOT}/private-leak.log"
assert_link "${FIXTURE_MAIN}/skills/private-fixture" "../missing"

echo "PASS: managed global agent links"
