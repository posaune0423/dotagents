#!/usr/bin/env bash
# Validate the frontmatter of every skills/<name>/SKILL.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MAX_DESCRIPTION=300
rc=0

field() {
	# Print the value of a single-line frontmatter field.
	awk -v key="$2" '
		NR == 1 && $0 != "---" { exit }
		NR > 1 && $0 == "---" { exit }
		index($0, key ": ") == 1 { print substr($0, length(key) + 3) }
	' "$1"
}

for doc in "${ROOT}"/skills/*/SKILL.md; do
	dir="$(basename "$(dirname "${doc}")")"
	name="$(field "${doc}" name)"
	description="$(field "${doc}" description)"

	if [[ "${name}" != "${dir}" ]]; then
		echo "FAIL: ${dir}: name '${name}' must equal the directory name" >&2
		rc=1
	fi
	if [[ -z "${description}" ]]; then
		echo "FAIL: ${dir}: description is missing" >&2
		rc=1
	elif ((${#description} > MAX_DESCRIPTION)); then
		echo "FAIL: ${dir}: description is ${#description} characters (max ${MAX_DESCRIPTION})" >&2
		rc=1
	fi
done

if ((rc == 0)); then
	echo "ok: skills"
fi
exit "${rc}"
