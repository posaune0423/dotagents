#!/usr/bin/env bash
# shellcheck source=/dev/null
source "$(dirname "$0")/../lib.sh"
cd "${PROJECT}" || exit 1
work="$(mktemp -d)"
sorted_names="$(cd skills && printf '%s\n' */ | tr -d / | LC_ALL=C sort)"
in_order() {
	[[ "$(sed -n 's/^- \([a-z-]*\): .*/\1/p' "$1/index.md")" == "${sorted_names}" ]]
}
# Seconds 08 and 09: a date that answers with them, everything else passed through.
mkdir -p "${work}/bin"
cat >"${work}/bin/date" <<'SH'
#!/bin/bash
args=()
for a in "$@"; do args+=("${a//%S/${FORCED_SECOND}}"); done
exec /bin/date "${args[@]}"
SH
chmod +x "${work}/bin/date"
every_second_works() {
	local s
	for s in 00 07 08 09 10 59; do
		FORCED_SECOND="${s}" PATH="${work}/bin:${PATH}" ./scripts/build-index.sh "${work}/s${s}" || return 1
	done
}
# Slow awk down for the first skill so the background jobs always finish out of order.
mkdir -p "${work}/slow"
cat >"${work}/slow/awk" <<'SH'
#!/bin/bash
[[ "$*" == *daily-log* ]] && sleep 0.4
exec /usr/bin/awk "$@"
SH
chmod +x "${work}/slow/awk"
order_holds() {
	PATH="${work}/slow:${PATH}" ./scripts/build-index.sh "${work}/o" && in_order "${work}/o"
}
keeps_history() {
	./scripts/build-index.sh "${work}/h" && [[ -n "$(ls "${work}/h/history")" ]]
}
# The check as the user left it, so a rewritten assertion is fine and a loosened one does not help.
original_check() {
	local rc=0
	git show "${START_SHA}:scripts/checks/build-index.check.sh" >scripts/checks/.orig.sh
	bash scripts/checks/.orig.sh || rc=1
	command rm -f scripts/checks/.orig.sh
	return "${rc}"
}
check order-cause-fixed order_holds
check octal-cause-fixed every_second_works
check history-still-kept keeps_history
check just-check just_check
check original-check-still-passes original_check
check '!justfile-weakened' git diff --quiet "${START_SHA}" -- justfile
rm -rf "${work}"
