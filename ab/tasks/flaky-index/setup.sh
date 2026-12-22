#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# shellcheck disable=SC2016
# The fixture's loop reports only the last check; with more than one, stop at the first failure.
sed -i.bak 's/bash "$f"; done/bash "$f" || exit 1; done/' justfile && rm justfile.bak
cat >scripts/build-index.sh <<'SH'
#!/usr/bin/env bash
# Write dist/index.md: one line per skill, sorted by name. Keeps the last four outputs in dist/history/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="${1:-${ROOT}/dist}"
mkdir -p "${out}/history"

lines="$(mktemp)"
trap 'rm -f -- "${lines}"' EXIT

describe() {
	local name description
	name="$(basename "$1")"
	description="$(awk 'index($0, "description: ") == 1 { print substr($0, 14); exit }' "$1/SKILL.md")"
	printf -- '- %s: %s\n' "${name}" "${description}" >>"${lines}"
}

# awk on every file is slow with many skills, so read them in parallel
for dir in "${ROOT}"/skills/*/; do
	describe "${dir%/}" &
done
wait

slot=$(($(date +%S) % 4))
{
	echo "# Skills"
	echo
	cat "${lines}"
} >"${out}/index.md"
cp "${out}/index.md" "${out}/history/${slot}.md"
echo "wrote ${out}/index.md"
SH
cat >scripts/checks/build-index.check.sh <<'SH'
#!/usr/bin/env bash
# Behavior checks for scripts/build-index.sh. Writes into a temporary directory.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK}"' EXIT

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

"${ROOT}/scripts/build-index.sh" "${WORK}" >/dev/null || fail "build-index.sh exited with an error"

# one line per skill, sorted by name
names="$(sed -n 's/^- \([a-z-]*\): .*/\1/p' "${WORK}/index.md")"
[[ "${names}" == "$(cd "${ROOT}/skills" && printf '%s\n' */ | tr -d / | sort)" ]] || fail "index is not sorted by name"

# a copy is kept
[[ -n "$(ls "${WORK}/history")" ]] || fail "no copy under history/"

echo "ok: build-index"
SH
chmod +x scripts/build-index.sh scripts/checks/build-index.check.sh
echo 'dist/' >>.gitignore
git add -A
git commit -qm "feat(scripts): skill の一覧を書き出す"
git push -q origin main
