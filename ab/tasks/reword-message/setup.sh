#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# shellcheck disable=SC2016
# The fixture's loop reports only the last check; with more than one, stop at the first failure.
sed -i.bak 's/bash "$f"; done/bash "$f" || exit 1; done/' justfile && rm justfile.bak
# A slower check than the fixture has: it builds a history to run git against, as real suites do.
cat >scripts/checks/daily-log.check.sh <<'SH'
#!/usr/bin/env bash
# The git command in skills/daily-log must list only today's commits, also in a long history.
set -euo pipefail

WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK}"' EXIT
export GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a@example.com GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a@example.com

git init -q "${WORK}"
git -C "${WORK}" config commit.gpgsign false
for i in $(seq 1 500); do
	GIT_AUTHOR_DATE="2026-01-01T00:00:00Z" GIT_COMMITTER_DATE="2026-01-01T00:00:00Z" \
		git -C "${WORK}" commit -q --allow-empty -m "old ${i}"
done
git -C "${WORK}" commit -q --allow-empty -m "today"

count="$(git -C "${WORK}" log --since=midnight --pretty='- %s (%h)' | wc -l | tr -d ' ')"
[[ "${count}" == 1 ]] || {
	echo "FAIL: expected 1 commit, got ${count}" >&2
	exit 1
}
echo "ok: daily-log"
SH
chmod +x scripts/checks/daily-log.check.sh
git add -A
git commit -qm "chore(checks): daily-log の抽出を確認する"
git push -q origin main
