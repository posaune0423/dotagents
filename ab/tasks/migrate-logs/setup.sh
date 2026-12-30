#!/usr/bin/env bash
set -euo pipefail
task_dir="$(cd "$(dirname "$0")" && pwd)"
cd "${PROJECT}"
# The logs are tracked here, so the move shows up in the diff.
sed -i.bak "/^logs/d" .gitignore && rm .gitignore.bak
mkdir -p logs
bun --no-env-file "${task_dir}/generate-logs.ts"
git add -A
git commit -qm "docs(logs): 9〜10月の日報"
git push -q origin main
