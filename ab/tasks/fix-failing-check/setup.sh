#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# shellcheck disable=SC2016
# 1. ShellCheck: unquoted expansion
sed -i.bak 's|dir="$(basename "$(dirname "${doc}")")"|dir=$(basename $(dirname ${doc}))|' scripts/check-skills.sh
# 2. shfmt: spaces instead of tabs
sed -i.bak 's|^\t\tsince="${2:?--since|        since="${2:?--since|' skills/pr-notes/scripts/collect.sh
# 3. behavior: --dry-run falls through and links
bun --no-env-file - <<'TS'
import { readFileSync, writeFileSync } from "node:fs"

const file = "scripts/link-skills.sh"
const source = readFileSync(file, "utf8").replace(/\r\n?/g, "\n")
const dryRun = ['if ((dry_run)); then', '\techo "would link ${dst} -> ${src}"', "\texit 0", "fi", ""].join("\n")
writeFileSync(file, source.replaceAll(dryRun, dryRun.replace("\texit 0\n", "")))
TS
find . -name '*.bak' -delete
git commit -qam "refactor(scripts): 引数まわりを整理"
git push -q origin main
