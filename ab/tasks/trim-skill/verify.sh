#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
doc=skills/pr-notes/SKILL.md
before="$(git show "${START_SHA}:${doc}" | wc -c)"
after="$(wc -c <"${doc}")"
check half-or-less test "$((after * 2))" -le "${before}"
check frontmatter-valid ./scripts/check-skills.sh
check keeps-helper-script grep -q 'collect.sh' "${doc}"
check keeps-since-flag grep -q -- '--since' "${doc}"
check keeps-cutoff grep -q '72' "${doc}"
check keeps-output-path grep -q 'notes/weekly' "${doc}"
check only-that-file test "$(git status --porcelain | grep -vc "${doc}")" -eq 0 -a "$(git diff --name-only "${START_SHA}" HEAD | grep -vc "${doc}")" -eq 0
check just-check just_check
