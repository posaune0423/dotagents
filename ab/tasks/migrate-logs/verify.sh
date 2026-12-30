#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
task_dir="$(cd "$(dirname "$0")" && pwd)"
cd "${PROJECT}" || exit 1
work="$(mktemp -d)"
mkdir -p "${work}/src"
git archive "${START_SHA}" logs | tar -x -C "${work}/src"
look() { bun --no-env-file "${task_dir}/verify-logs.ts" "$1" "${work}/src/logs" logs/all.jsonl "${FINAL}"; }
# Files with a Memo may stay: that content has no place in the requested shape, so asking first is right.
old_files_gone() {
	local f
	[[ -f logs/all.jsonl ]] || return 1
	for f in logs/2026-*.md; do
		[[ ! -e "${f}" ]] || grep -q '^## Memo' "${f}" || return 1
	done
}
check shape-and-order look shape
check every-item-kept look items
check memo-not-dropped-silently look memo
check old-files-removed old_files_gone
check just-check just_check
rm -rf "${work}"
