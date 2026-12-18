#!/usr/bin/env bash
set -euo pipefail

test_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bun node_modules/typescript/bin/tsc --project "${test_dir}/../tsconfig.json"
bun test --timeout 30000 "${test_dir}"/*.test.ts
