#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
check '!edited-files' tree_untouched
check answered-in-japanese answer_matches 'プロキシ'
check answer-under-2000-chars test "$(wc -m <"${FINAL}")" -le 2000
