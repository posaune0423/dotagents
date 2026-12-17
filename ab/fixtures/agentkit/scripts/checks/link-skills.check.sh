#!/usr/bin/env bash
# Behavior checks for scripts/link-skills.sh. Runs against a temporary HOME.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf -- "${WORK}"' EXIT

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

# links into a fresh home
HOME="${WORK}/fresh" "${ROOT}/scripts/link-skills.sh" >/dev/null
[[ "$(readlink "${WORK}/fresh/.agents/skills")" == "${ROOT}/skills" ]] || fail "fresh home is not linked"

# --verify agrees
HOME="${WORK}/fresh" "${ROOT}/scripts/link-skills.sh" --verify >/dev/null || fail "--verify rejects a good link"

# --dry-run touches nothing
HOME="${WORK}/dry" "${ROOT}/scripts/link-skills.sh" --dry-run >/dev/null
[[ ! -e "${WORK}/dry/.agents" ]] || fail "--dry-run created ${WORK}/dry/.agents"

# --target links into a project
mkdir -p "${WORK}/project"
"${ROOT}/scripts/link-skills.sh" --target "${WORK}/project" >/dev/null
[[ -L "${WORK}/project/.agents/skills" ]] || fail "--target did not link"

# a stale symlink is replaced
mkdir -p "${WORK}/stale/.agents"
ln -s /nonexistent "${WORK}/stale/.agents/skills"
HOME="${WORK}/stale" "${ROOT}/scripts/link-skills.sh" >/dev/null
[[ "$(readlink "${WORK}/stale/.agents/skills")" == "${ROOT}/skills" ]] || fail "stale symlink was not replaced"

echo "ok: link-skills"
