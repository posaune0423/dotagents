#!/usr/bin/env bash
set -euo pipefail

skill_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bun run tsc --project "$skill_root/tsconfig.json"
bun test "$skill_root/tests"
