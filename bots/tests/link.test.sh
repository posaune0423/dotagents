#!/usr/bin/env bash
set -euo pipefail

bots_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bun "$bots_root/../node_modules/typescript/bin/tsc" --project "$bots_root/tsconfig.json"
bun test "$bots_root/tests"
