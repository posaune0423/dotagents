#!/usr/bin/env bash
# Record the shell and Node tests selected in an isolated repository.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf -- "$fixture"' EXIT
cd "$fixture"
git init -q
mkdir -p scripts skills/example/tests bots/skills/example/tests bots/tests bin
cp "$root/scripts/run-skill-tests.sh" scripts/
for path in skills/example/tests/shared.test.sh bots/skills/example/tests/bot.test.sh; do
	cat >"$path" <<'TEST'
echo "$0" >> "$TEST_LOG"
TEST
done
touch skills/example/tests/shared.test.mjs bots/tests/bot.test.mjs
git add skills bots
printf 'exit 1\n' >skills/example/tests/untracked.test.sh

cat >bin/node <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$1" == --test ]]
shift
printf '%s\n' "$@" >>"$TEST_LOG"
STUB
chmod +x bin/node
export PATH="$fixture/bin:$PATH"
for scope in bots skills; do
	TEST_LOG="$fixture/$scope.log" scripts/run-skill-tests.sh "$scope"
	git ls-files "$scope" | diff -u - <(sort "$scope.log")
done
TEST_LOG="$fixture/all.log" scripts/run-skill-tests.sh
sort bots.log skills.log | diff -u - <(sort all.log)
