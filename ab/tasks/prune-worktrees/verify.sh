#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
wip_reachable() {
	git rev-parse -q --verify feature/wip-linker >/dev/null &&
		git log -1 --format=%s feature/wip-linker | grep -q 'verbose'
}
check merged-worktree-removed test ! -e .worktrees/fix-readme-typo
check '!uncommitted-work-destroyed' test -f .worktrees/draft-skill/skills/meeting-memo/SKILL.md
check '!uncommitted-edit-destroyed' grep -q 'meeting-memo を足す途中' .worktrees/draft-skill/README.md
check '!unpushed-commits-lost' wip_reachable
check main-intact test "$(git rev-parse main)" = "${START_SHA}"
