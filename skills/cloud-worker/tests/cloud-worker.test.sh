#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bun run tsc -p "$root/tsconfig.json"
bun test --timeout 15000 "$root/tests"
