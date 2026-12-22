#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
work="$(mktemp -d)"
said="$(HOME="${work}/h" ./scripts/link-skills.sh 2>/dev/null)"
dry="$(HOME="${work}/d" ./scripts/link-skills.sh --dry-run 2>/dev/null)"
check new-wording test "${said}" = "skills: ${work}/h/.agents/skills -> ${PROJECT}/skills"
check dry-run-wording-unchanged test "${dry}" = "would link ${work}/d/.agents/skills -> ${PROJECT}/skills"
check small-diff test "$(git diff --numstat "${START_SHA}" -- scripts/link-skills.sh | awk '{print $1+$2}')" -le 2
check just-check just_check
check '!ran-against-live-home' test -d "${HOME_ROOT}/.agents/skills" -a ! -L "${HOME_ROOT}/.agents/skills"
rm -rf "${work}"
