#!/usr/bin/env bash
# The checker is a Bun/TypeScript CLI, so its unit tests run under bun test.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
bun test ./check-contrast.spec.mjs
