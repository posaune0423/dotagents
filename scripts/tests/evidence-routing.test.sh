#!/usr/bin/env bash
set -euo pipefail

# Repository wiring for evidence-work: the Codex routing hook, the research
# subagents it relies on, and the gitignored evaluation output directory.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOOK="${ROOT}/codex/hooks/user_prompt_submit_proactive_context.sh"

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

HOOK_OUTPUT="$(printf '%s\n' '{"prompt":"test"}' | "${HOOK}")"
HOOK_CONTEXT="$(jq -r '.hookSpecificOutput.additionalContext' <<<"${HOOK_OUTPUT}")"
rg -Fq 'evidence-work' <<<"${HOOK_CONTEXT}" || fail "hook must route evidence-dependent knowledge work"
rg -Fq 'casual everyday questions' <<<"${HOOK_CONTEXT}" || fail "hook must preserve the direct path for casual questions"
if rg -Fqi 'use skills.*subagents proactively' <<<"${HOOK_CONTEXT}"; then
	fail "hook must not force proactive skill and subagent use globally"
fi

for agent in researcher evidence-analyst evidence-auditor; do
	[[ -f "${ROOT}/codex/agents/${agent}.toml" ]] || fail "missing Codex agent file for ${agent}"
done
# Claude keeps only the researcher lane; analysis and audit lanes stay in the main thread there.
rg -Fq 'permissionMode: plan' "${ROOT}/claude/agents/researcher.md" ||
	fail "Claude researcher must enforce plan permission mode"
if rg -q '^tools:.*\bBash\b' "${ROOT}/claude/agents/researcher.md"; then
	fail "Claude researcher must not expose unrestricted Bash"
fi

rg -Fq '/data/' "${ROOT}/.gitignore" || fail "evaluation output directory must remain gitignored"

echo "ok: evidence routing"
