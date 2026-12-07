#!/usr/bin/env bash
# The justfile owns dotagents maintenance only. Skill scripts and their tests
# live inside the skill and run without the justfile.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

if rg -n "^\s+[^#].*skills/" "${ROOT}/justfile"; then
	fail "justfile must not call into skills/; run skill scripts from the skill directory"
fi

while IFS= read -r skill_doc; do
	if rg -n '`just [a-z]|^\s*just [a-z][a-z0-9-]*(\s|$)' "${ROOT}/${skill_doc}"; then
		fail "${skill_doc} must not depend on dotagents justfile recipes"
	fi
done < <(git -C "${ROOT}" ls-files 'skills/*/SKILL.md' ':!skills/init-agent/**')

skill_tests="$(git -C "${ROOT}" ls-files 'scripts/tests/*' | rg -n 'skills?/|pr-|browser|natural-japanese|init-agent|evidence-work' || true)"
if [[ -n "${skill_tests}" ]]; then
	fail "skill tests belong under skills/<name>/tests/: ${skill_tests}"
fi

echo "ok: justfile scope"
