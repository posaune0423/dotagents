#!/usr/bin/env bash
set -euo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bun node_modules/typescript/bin/tsc --project "${TEST_DIR}/../tsconfig.json"
bun test "${TEST_DIR}/cli.test.ts"
