#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
bun run tsc -p tsconfig.json
bun test scripts/tests/release.spec.ts
