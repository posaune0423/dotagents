#!/usr/bin/env bash
# The README hook table and the hook scripts on disk must name the same files.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
README="${ROOT}/README.md"

# First-column script names of the table under the "## Hook" heading, with or
# without backticks.
documented="$(awk -F'|' '
	/^## / { in_section = /^## Hook/ }
	in_section && /^\|/ {
		name = $2
		gsub(/[` \t]/, "", name)
		if (name ~ /\.(sh|ts)$/) print name
	}
' "${README}" | sort -u)"

actual="$(
	for hook in "${ROOT}"/claude/hooks/*.{sh,ts} "${ROOT}"/codex/hooks/*.{sh,ts}; do
		[[ -e "${hook}" ]] || continue
		basename "${hook}"
	done | sort -u
)"

undocumented="$(comm -13 <(printf '%s\n' "${documented}") <(printf '%s\n' "${actual}"))"
stale="$(comm -23 <(printf '%s\n' "${documented}") <(printf '%s\n' "${actual}"))"

rc=0
while IFS= read -r hook; do
	[[ -n "${hook}" ]] || continue
	echo "FAIL: ${hook} exists in claude/hooks or codex/hooks but is missing from the README hook table" >&2
	rc=1
done <<<"${undocumented}"
while IFS= read -r hook; do
	[[ -n "${hook}" ]] || continue
	echo "FAIL: the README hook table lists ${hook}, which is in neither claude/hooks nor codex/hooks" >&2
	rc=1
done <<<"${stale}"
[[ "${rc}" -eq 0 ]] || exit "${rc}"

echo "ok: README hook table matches claude/hooks and codex/hooks"
