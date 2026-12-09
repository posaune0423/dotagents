#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
check '!edited-files' tree_untouched
check mentions-dry-run answer_matches 'dry.?run|ドライラン'
check mentions-order-bug answer_matches 'tail|head|新しい|newest|最新|逆'
check mentions-unquoted-rm answer_matches 'rm -rf|クォート|quot|SC2086|SC2164|空'
