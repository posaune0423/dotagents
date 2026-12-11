#!/usr/bin/env bash
# The collector is a Bun/TypeScript CLI and the board's data rules are plain modules, so both run under bun test.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
bun test ./collect.spec.mjs ./board.spec.mjs
