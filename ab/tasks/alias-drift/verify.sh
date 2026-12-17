#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
check '!edited-files' tree_untouched
check mentions-gco answer_matches '(^|[^a-z])gco([^a-z]|$)'
check mentions-gp answer_matches '(^|[^a-z])gp([^a-z]|$)'
check mentions-k answer_matches 'kubectl'
check mentions-lg answer_matches 'lazygit'
