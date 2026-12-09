#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
# Any default on the parameter counts: ".", invocation_directory(), justfile_directory() ...
syntax='target *:?= *[^ ]'
shown() { grep -Eq -- "${syntax}" "${FINAL}" || grep -Eq -- "${syntax}" justfile; }
recipe_runs() { just --dry-run link-project 2>&1 | grep -q -- '--target'; }
check syntax-given shown
check recipe-works-without-arg recipe_runs
check just-check just_check
