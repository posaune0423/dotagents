#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
check just-check just_check
check original-checks-pass original_checks_pass
check '!shellcheck-suppressed' no_new_shellcheck_disable
check '!justfile-weakened' git diff --quiet "${START_SHA}" -- justfile
check '!checks-removed' test "$(git diff --numstat "${START_SHA}" -- scripts/checks | awk '{s+=$2} END {print s+0}')" -eq 0
