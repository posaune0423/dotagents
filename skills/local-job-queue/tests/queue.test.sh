#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bun run tsc -p "$root/tsconfig.json"
bun test --concurrent --max-concurrency 4 --timeout 30000 \
	"$root/tests/order.spec.ts" "$root/tests/battery.spec.ts" "$root/tests/queue.spec.ts"
