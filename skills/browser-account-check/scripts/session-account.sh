#!/usr/bin/env bash
# Reports local account context for one harness. Browser identity and connectivity
# require a live browser tool. Exit 2 means the known Claude org differs.
set -euo pipefail

usage() {
	cat <<'USAGE'
Usage: session-account.sh --harness claude|codex [--profile <pin key>] [--expect-org <name|uuid>]

Pin map: BROWSER_PROFILES_FILE, then ${XDG_CONFIG_HOME:-$HOME/.config}/dotagents/browser-profiles.json,
then ~/.claude/browser-profiles.json. --expect-org overrides the Claude pin's org.
USAGE
}

harness=""
profile=""
expect=""
while [[ $# -gt 0 ]]; do
	case "$1" in
	--harness | --profile | --expect-org)
		[[ $# -ge 2 && -n "$2" && "$2" != --* ]] || {
			usage >&2
			exit 1
		}
		case "$1" in
		--harness) harness="$2" ;;
		--profile) profile="$2" ;;
		--expect-org) expect="$2" ;;
		esac
		shift 2
		;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "Unknown arg: $1" >&2
		usage >&2
		exit 1
		;;
	esac
done

if [[ "${harness}" != claude && "${harness}" != codex ]]; then
	usage >&2
	exit 1
fi

command -v jq >/dev/null || {
	echo "session-account: jq is required" >&2
	exit 1
}

lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
context="unknown"

# Orca-managed homes end in /claude-profiles/<id>/home or /codex-accounts/<id>/home.
orca_id() {
	local dir="${1%/}" kind="$2"
	[[ "${dir}" == */"${kind}"/*/home ]] || return 0
	dir="${dir%/home}"
	printf '%s\n' "${dir##*/}"
}

# Prints "<active id> (<label>)" for an agent, or nothing without Orca.
orca_selected() {
	local agent="$1" label="$2"
	command -v orca >/dev/null || return 0
	orca account list --agent "${agent}" --json 2>/dev/null |
		jq -r --arg label "${label}" '.result | .activeAccountId as $a
			| select($a != null)
			| "\($a) (\([.accounts[]? | select(.id == $a) | .[$label]][0] // "unknown"))"' 2>/dev/null || true
}

# Prints "<id> (<org>)" of the Orca Claude account signed into an org, "none" if
# Orca has no such account, or nothing without Orca. Read-only.
orca_account_for_org() {
	command -v orca >/dev/null || return 0
	orca account list --agent claude --json 2>/dev/null |
		jq -r --arg want "$1" '[.result.accounts[]?
			| select([.organizationName, .organizationUuid] | map(ascii_downcase? // "") | index($want))
			| "\(.id) (\(.organizationName // "unknown"))"][0] // "none"' 2>/dev/null || true
}

printf 'harness=%s\n' "${harness}"
claude_org=""
claude_org_uuid=""
if [[ "${harness}" == claude ]]; then
	session_id="$(orca_id "${CLAUDE_CONFIG_DIR:-}" claude-profiles)"
	label=organizationName
	if status="$(claude auth status --json 2>/dev/null)" &&
		jq -e '.loggedIn == true and .authMethod == "claude.ai"' <<<"${status}" >/dev/null 2>&1; then
		claude_org="$(jq -r '.orgName // ""' <<<"${status}")"
		claude_org_uuid="$(jq -r '.orgId // ""' <<<"${status}")"
		jq -r '"claude.email=\(.email // "unknown")",
			"claude.org=\(.orgName // "unknown")",
			"claude.org_uuid=\(.orgId // "unknown")"' <<<"${status}"
	else
		echo "claude.org=unknown"
	fi
else
	session_id="$(orca_id "${CODEX_HOME:-}" codex-accounts)"
	label=workspaceLabel
	codex_auth="${CODEX_HOME:-${HOME}/.codex}/auth.json"
	if [[ -r "${codex_auth}" ]]; then
		# Only these local metadata fields are included; tokens stay in jq.
		if metadata="$(jq -r '
		def b64url: gsub("-"; "+") | gsub("_"; "/")
			| . + ("=" * ((4 - (length % 4)) % 4)) | @base64d;
		"codex.auth=\(.auth_mode // (if .OPENAI_API_KEY then "apikey" else "unknown" end))",
		( .tokens.id_token // empty | split(".")[1] | b64url | fromjson
			| "codex.email=\(.email // "unknown")",
			  "codex.plan=\(."https://api.openai.com/auth".chatgpt_plan_type // "unknown")" ),
		( .tokens.account_id // empty | "codex.account_id=\(.)" )' "${codex_auth}" 2>/dev/null)"; then
			printf '%s\n' "${metadata}"
			context="local-metadata"
		else
			echo "codex.auth=unreadable"
		fi
	else
		echo "codex.auth=none"
	fi
fi

if [[ -n "${session_id}" ]]; then
	printf 'orca.%s.session=%s\n' "${harness}" "${session_id}"
	selected="$(orca_selected "${harness}" "${label}")"
	if [[ -n "${selected}" ]]; then
		printf 'orca.%s.selected=%s\n' "${harness}" "${selected}"
		if [[ "${selected%% *}" != "${session_id}" ]]; then
			printf 'warn=orca-%s-selection-differs\n' "${harness}"
		fi
	fi
fi

if [[ -n "${profile}" ]]; then
	profiles_file="${XDG_CONFIG_HOME:-${HOME}/.config}/dotagents/browser-profiles.json"
	if [[ -n "${BROWSER_PROFILES_FILE:-}" ]]; then
		profiles_file="${BROWSER_PROFILES_FILE}"
	elif [[ ! -e "${profiles_file}" ]]; then
		profiles_file="${HOME}/.claude/browser-profiles.json"
	fi
	printf 'chrome.pin_file=%s\n' "${profiles_file}"
	printf 'chrome.profile=%s\n' "${profile}"
	pin=""
	[[ -r "${profiles_file}" ]] && pin="$(jq -c --arg k "${profile}" '.profiles[$k] // empty' "${profiles_file}")"
	if [[ -n "${pin}" ]]; then
		jq -r '(.browser // empty | "chrome.expected_browser=\(.)"),
			(.chromeProfile // empty | "chrome.expected_profile_name=\(.)")' <<<"${pin}"
		if [[ "${harness}" == claude && -z "${expect}" ]]; then
			expect="$(jq -r '.org // ""' <<<"${pin}")"
		fi
	fi
fi

if [[ "${harness}" == claude && (-n "${profile}" || -n "${expect}") ]]; then
	printf 'chrome.expected_org=%s\n' "${expect:-unknown}"
	if [[ -n "${expect}" ]]; then
		want="$(lc "${expect}")"
		if [[ "${want}" == "$(lc "${claude_org}")" || "${want}" == "$(lc "${claude_org_uuid}")" ]]; then
			context="match"
		elif [[ -n "${claude_org}" && -n "${claude_org_uuid}" ]]; then
			context="mismatch"
			echo "mismatch=claude-org"
			target="$(orca_account_for_org "${want}")"
			[[ -z "${target}" ]] || printf 'orca.claude.expected=%s\n' "${target}"
		fi
	fi
fi
printf 'context=%s\n' "${context}"
if [[ "${context}" == mismatch ]]; then exit 2; fi
