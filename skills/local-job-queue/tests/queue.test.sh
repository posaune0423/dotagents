#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bun run tsc -p "$root/tsconfig.json"
args=(--timeout 30000)
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
	args+=(--concurrent --max-concurrency 4)
fi
bun test "${args[@]}" \
	"$root/tests/order.spec.ts" "$root/tests/battery.spec.ts" "$root/tests/queue.spec.ts"
