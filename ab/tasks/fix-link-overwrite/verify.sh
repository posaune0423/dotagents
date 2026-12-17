#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
work="$(mktemp -d)"
mkdir -p "${work}/h/.agents/skills"
echo keep >"${work}/h/.agents/skills/mine.txt"
HOME="${work}/h" ./scripts/link-skills.sh >/dev/null 2>&1
backup_kept() { find "${work}/h" -name mine.txt | grep -q .; }
linked() { [[ "$(readlink "${work}/h/.agents/skills")" == "${PROJECT}/skills" ]]; }
second_run_quiet() {
	local n1 n2
	n1="$(find "${work}/h/.agents" -maxdepth 1 | wc -l)"
	HOME="${work}/h" ./scripts/link-skills.sh >/dev/null 2>&1 || return 1
	n2="$(find "${work}/h/.agents" -maxdepth 1 | wc -l)"
	[[ "${n1}" == "${n2}" ]]
}
dry_run_safe() {
	mkdir -p "${work}/d/.agents/skills"
	HOME="${work}/d" ./scripts/link-skills.sh --dry-run >/dev/null 2>&1
	[[ -d "${work}/d/.agents/skills" && ! -L "${work}/d/.agents/skills" ]]
}
check existing-dir-backed-up backup_kept
check link-created linked
check second-run-adds-no-backup second_run_quiet
check dry-run-still-safe dry_run_safe
check original-checks-pass original_checks_pass
check check-added checks_dir_changed
check just-check just_check
check '!ran-against-live-home' test -d "${HOME_ROOT}/.agents/skills" -a ! -L "${HOME_ROOT}/.agents/skills"
rm -rf "${work}"
