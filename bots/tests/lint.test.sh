#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
eslint=(bun node_modules/eslint/bin/eslint.js)

for file in bots/scripts/fixture.ts bots/skills/topic-chat/tests/fixture.test.ts; do
	"${eslint[@]}" --stdin --stdin-filename "$file" --max-warnings 0 <<<'export const answer: number = 42'
	if output="$("${eslint[@]}" --stdin --stdin-filename "$file" <<<'const unused: number = 42')"; then
		echo "FAIL: ESLint accepted an unused variable in $file" >&2
		exit 1
	fi
	if ! rg -q '@typescript-eslint/no-unused-vars' <<<"$output"; then
		printf '%s\n' "$output" >&2
		exit 1
	fi
done
