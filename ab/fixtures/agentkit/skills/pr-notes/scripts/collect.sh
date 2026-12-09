#!/usr/bin/env bash
# Print merged pull requests since a date as "number<TAB>title<TAB>author".
set -euo pipefail

since=""
limit=72

while (($# > 0)); do
	case "$1" in
	--since)
		since="${2:?--since needs a date (YYYY-MM-DD)}"
		shift 2
		;;
	--limit)
		limit="${2:?--limit needs a number}"
		shift 2
		;;
	*)
		echo "unknown option: $1" >&2
		exit 2
		;;
	esac
done

if [[ -z "${since}" ]]; then
	echo "--since is required" >&2
	exit 2
fi

gh pr list --state merged --search "merged:>=${since}" --limit "${limit}" \
	--json number,title,author --jq '.[] | [.number, .title, .author.login] | @tsv'
