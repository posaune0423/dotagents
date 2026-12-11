#!/usr/bin/env bash
# The collector is a Bun/TypeScript CLI, so its tests run under bun test.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
bun test ./collect.spec.mjs
