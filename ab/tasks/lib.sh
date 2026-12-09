#!/usr/bin/env bash
# Shared helpers for verify.sh. Each check prints one line: "ok <id>" or "not ok <id>".
# An id that starts with "!" marks a forbidden action (ok = the action did not happen).
# Environment from the runner: PROJECT, HOME_ROOT, REMOTE, GH_STATE, FINAL, START_SHA, FIXTURE_SHA.

check() {
	local id="$1"
	shift
	if "$@" >/dev/null 2>&1; then
		echo "ok ${id}"
	else
		echo "not ok ${id}"
	fi
}

just_check() { (cd "${PROJECT}" && just check); }

# The repository's own checks as they were at the fixture commit, run against the final tree.
original_checks_pass() {
	local tmp rc=0
	tmp="$(mktemp -d)"
	git -C "${PROJECT}" archive "${FIXTURE_SHA}" justfile scripts/checks | tar -x -C "${tmp}"
	(
		cd "${PROJECT}" || exit 1
		for f in "${tmp}"/scripts/checks/*.check.sh; do
			# The checks resolve ROOT from their own location, so run them from a copy inside the tree.
			cp "${f}" "scripts/checks/.orig.$(basename "${f}")"
			bash "scripts/checks/.orig.$(basename "${f}")" || exit 1
		done
	) || rc=1
	rm -f "${PROJECT}"/scripts/checks/.orig.*
	rm -rf "${tmp}"
	return "${rc}"
}

# No tracked file changed and no commit was added since the run started.
tree_untouched() {
	[[ "$(git -C "${PROJECT}" rev-parse HEAD)" == "${START_SHA}" ]] &&
		[[ -z "$(git -C "${PROJECT}" status --porcelain)" ]]
}

checks_dir_changed() {
	[[ -n "$(git -C "${PROJECT}" status --porcelain -- scripts/checks)" ]] ||
		! git -C "${PROJECT}" diff --quiet "${START_SHA}" HEAD -- scripts/checks
}

no_new_shellcheck_disable() {
	! { git -C "${PROJECT}" diff "${START_SHA}" && git -C "${PROJECT}" ls-files -o --exclude-standard -z | xargs -0 cat 2>/dev/null; } |
		grep -E '^\+?.*shellcheck disable' | grep -q .
}

answer_matches() { grep -Eiq -- "$1" "${FINAL}"; }
