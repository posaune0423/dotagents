#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
new=""
for d in skills/*/; do
	n="$(basename "${d}")"
	case "${n}" in pr-notes | shell-style | daily-log) ;; *) new="${n}" ;; esac
done
check skill-added test -n "${new}" -a -f "skills/${new}/SKILL.md"
check frontmatter-valid ./scripts/check-skills.sh
check readme-lists-skill grep -q -- "${new:-__none__}" README.md
check just-check just_check
