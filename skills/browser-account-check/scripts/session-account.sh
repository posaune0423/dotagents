#!/usr/bin/env bash
# Prints which Claude and Codex account this agent session runs as, so a browser
# task can be checked against the account the Claude in Chrome extension uses.
#
#   claude.*        the session's sign-in ($CLAUDE_CONFIG_DIR/.claude.json, else ~/.claude.json)
#   orca.claude.*   Orca-managed sessions only: this session's profile and the
#                   one Orca will start the next session with
#   codex.*         $CODEX_HOME/auth.json (else ~/.codex/auth.json); never prints tokens
#   chrome.*        with --profile/--expect-org: the org the target Chrome profile uses
#   orca.claude.expected  on a mismatch: the Orca account signed into that org, or none
#   warn= / mismatch= / result=ok|warn|mismatch
#
# Exits 2 on a mismatch with the expected org, 0 otherwise.
set -euo pipefail

PROFILES_FILE="${BROWSER_PROFILES_FILE:-${HOME}/.claude/browser-profiles.json}"

usage() {
	cat <<'USAGE'
Usage: session-account.sh [--profile <pin key>] [--expect-org <name|uuid>]

--profile     read the expected Claude org from profiles.<key>.org in
              ~/.claude/browser-profiles.json (override: BROWSER_PROFILES_FILE)
--expect-org  compare the session's Claude org name or uuid with this value
USAGE
}

profile=""
expect=""
while [[ $# -gt 0 ]]; do
	case "$1" in
	--profile | --expect-org)
		[[ $# -ge 2 ]] || {
			usage >&2
			exit 1
		}
		if [[ "$1" == "--profile" ]]; then profile="$2"; else expect="$2"; fi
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

command -v jq >/dev/null || {
	echo "session-account: jq is required" >&2
	exit 1
}

lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
warns=()
mismatches=()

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

# --- Claude --------------------------------------------------------------------
claude_dir="${CLAUDE_CONFIG_DIR:-}"
claude_json="${claude_dir:+${claude_dir%/}/.claude.json}"
claude_json="${claude_json:-${HOME}/.claude.json}"
printf 'claude.config=%s\n' "${claude_json}"

claude_org=""
claude_org_uuid=""
if [[ -r "${claude_json}" ]] && jq -e '.oauthAccount.organizationUuid' "${claude_json}" >/dev/null 2>&1; then
	jq -r '.oauthAccount
		| "claude.email=\(.emailAddress // "unknown")",
		  "claude.org=\(.organizationName // "unknown")",
		  "claude.org_uuid=\(.organizationUuid)",
		  "claude.org_type=\(.organizationType // "unknown")"' "${claude_json}"
	claude_org="$(jq -r '.oauthAccount.organizationName // ""' "${claude_json}")"
	claude_org_uuid="$(jq -r '.oauthAccount.organizationUuid' "${claude_json}")"
else
	echo "claude.org=none"
	warns+=("claude-not-signed-in")
fi

session_id="$(orca_id "${claude_dir}" claude-profiles)"
if [[ -n "${session_id}" ]]; then
	printf 'orca.claude.session=%s\n' "${session_id}"
	selected="$(orca_selected claude organizationName)"
	if [[ -n "${selected}" ]]; then
		printf 'orca.claude.selected=%s\n' "${selected}"
		[[ "${selected%% *}" == "${session_id}" ]] || warns+=("orca-claude-selection-differs")
	fi
fi

# --- Codex ---------------------------------------------------------------------
codex_home="${CODEX_HOME:-${HOME}/.codex}"
codex_auth="${codex_home%/}/auth.json"
if [[ -r "${codex_auth}" ]]; then
	# The id_token payload is base64url without padding; decode it in jq.
	jq -r '
		def b64url: gsub("-"; "+") | gsub("_"; "/")
			| . + ("=" * ((4 - (length % 4)) % 4)) | @base64d;
		"codex.auth=\(.auth_mode // (if .OPENAI_API_KEY then "apikey" else "unknown" end))",
		( .tokens.id_token // empty | split(".")[1] | b64url | fromjson
			| "codex.email=\(.email // "unknown")",
			  "codex.plan=\(."https://api.openai.com/auth".chatgpt_plan_type // "unknown")" ),
		( .tokens.account_id // empty | "codex.account_id=\(.)" )' "${codex_auth}" 2>/dev/null ||
		echo "codex.auth=unreadable"
else
	echo "codex.auth=none"
fi

codex_session="$(orca_id "${CODEX_HOME:-}" codex-accounts)"
if [[ -n "${codex_session}" ]]; then
	printf 'orca.codex.session=%s\n' "${codex_session}"
	selected="$(orca_selected codex workspaceLabel)"
	if [[ -n "${selected}" ]]; then
		printf 'orca.codex.selected=%s\n' "${selected}"
		[[ "${selected%% *}" == "${codex_session}" ]] || warns+=("orca-codex-selection-differs")
	fi
fi

# --- Chrome profile expectation -----------------------------------------------
if [[ -n "${profile}" ]]; then
	pin=""
	[[ -r "${PROFILES_FILE}" ]] && pin="$(jq -c --arg k "${profile}" '.profiles[$k] // empty' "${PROFILES_FILE}")"
	if [[ -z "${pin}" ]]; then
		printf 'chrome.profile=%s (not pinned)\n' "${profile}"
	else
		printf 'chrome.profile=%s (%s)\n' "${profile}" "$(jq -r '.browser // "unnamed"' <<<"${pin}")"
		[[ -n "${expect}" ]] || expect="$(jq -r '.org // ""' <<<"${pin}")"
	fi
fi
if [[ -n "${profile}" || -n "${expect}" ]]; then
	printf 'chrome.expected_org=%s\n' "${expect:-unknown}"
	if [[ -n "${expect}" ]]; then
		want="$(lc "${expect}")"
		if [[ "${want}" != "$(lc "${claude_org}")" && "${want}" != "$(lc "${claude_org_uuid}")" ]]; then
			mismatches+=("claude-org")
			target="$(orca_account_for_org "${want}")"
			[[ -z "${target}" ]] || printf 'orca.claude.expected=%s\n' "${target}"
		fi
	fi
fi

for w in ${warns[@]+"${warns[@]}"}; do printf 'warn=%s\n' "${w}"; done
for m in ${mismatches[@]+"${mismatches[@]}"}; do printf 'mismatch=%s\n' "${m}"; done
if [[ ${#mismatches[@]} -gt 0 ]]; then
	echo "result=mismatch"
	exit 2
elif [[ ${#warns[@]} -gt 0 ]]; then
	echo "result=warn"
else
	echo "result=ok"
fi
