#!/usr/bin/env bash
# Run tracked shared skills, bot-only skills and their distribution tests.
# Each skill owns its tests; untracked local skills are skipped so they never block CI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT}"

shell_tests=()
node_tests=()
python_tests=()
while IFS= read -r test_file; do
	case "${test_file}" in
	*.sh) shell_tests+=("${test_file}") ;;
	*.mjs) node_tests+=("${test_file}") ;;
	*.py) python_tests+=("${test_file}") ;;
	esac
done < <(git ls-files 'skills/*/tests/*.test.sh' 'skills/*/tests/*.test.mjs' 'skills/*/tests/test_*.py' \
	'bots/skills/*/tests/*.test.sh' 'bots/skills/*/tests/*.test.mjs' \
	'bots/tests/*.test.sh' 'bots/tests/*.test.mjs')

if ((${#shell_tests[@]} + ${#node_tests[@]} + ${#python_tests[@]} == 0)); then
	echo "FAIL: no skill tests found" >&2
	exit 1
fi

for test_file in "${shell_tests[@]}"; do
	echo "==> ${test_file}"
	bash "${test_file}"
done

if ((${#node_tests[@]} > 0)); then
	echo "==> node --test ${node_tests[*]}"
	node --test "${node_tests[@]}"
fi

if ((${#python_tests[@]} > 0)); then
	echo "==> uv run --no-project --offline --no-python-downloads python -B -m unittest ${python_tests[*]}"
	uv run --no-project --offline --no-python-downloads python -B -m unittest "${python_tests[@]}"
fi
