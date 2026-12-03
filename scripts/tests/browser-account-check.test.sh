#!/usr/bin/env bash
# Integration tests for skills/browser-account-check/scripts/session-account.sh:
# reports which Claude / Codex account this agent session runs as, compares it
# with Orca's selected account and the org a Chrome profile is pinned to.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="${ROOT}/skills/browser-account-check/scripts/session-account.sh"

pass=0
fail=0
fail_msg() {
	echo "FAIL: $*" >&2
	fail=$((fail + 1))
}
ok() { pass=$((pass + 1)); }
assert_has() {
	if grep -Fxq -- "$2" <<<"$1"; then ok; else fail_msg "$3 (missing line '$2' in: $1)"; fi
}
assert_lacks() {
	if grep -Fq -- "$2" <<<"$1"; then fail_msg "$3 (unexpected '$2' in: $1)"; else ok; fi
}

[[ -x "${SCRIPT}" ]] || {
	echo "FAIL: script is missing or not executable: ${SCRIPT}" >&2
	exit 1
}

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

# --- fixtures: two Orca-managed Claude homes and one Codex home --------------------
personal_home="${TMP}/orca/claude-profiles/p-111/home"
team_home="${TMP}/orca/claude-profiles/t-222/home"
codex_home="${TMP}/orca/codex-accounts/c-333/home"
mkdir -p "${personal_home}" "${team_home}" "${codex_home}" "${TMP}/bin" "${TMP}/home"

cat >"${personal_home}/.claude.json" <<'EOF'
{"oauthAccount":{"emailAddress":"me@example.com","organizationName":"Personal Org","organizationUuid":"org-personal","organizationType":"claude_max"}}
EOF
cat >"${team_home}/.claude.json" <<'EOF'
{"oauthAccount":{"emailAddress":"me@example.com","organizationName":"Team Org","organizationUuid":"org-team","organizationType":"claude_team"}}
EOF

b64url() { printf '%s' "$1" | base64 | tr -d '\n=' | tr '+/' '-_'; }
payload='{"email":"me@example.com","https://api.openai.com/auth":{"chatgpt_plan_type":"pro","chatgpt_account_id":"acct-1"}}'
jwt="$(b64url '{"alg":"none"}').$(b64url "${payload}").sig"
jq -n --arg jwt "${jwt}" '{auth_mode:"chatgpt",tokens:{id_token:$jwt,account_id:"acct-1",access_token:"secret-access",refresh_token:"secret-refresh"}}' \
	>"${codex_home}/auth.json"

# Stub orca: the selected Claude account is read from ORCA_STUB_CLAUDE_ACTIVE.
cat >"${TMP}/bin/orca" <<'EOF'
#!/usr/bin/env bash
case "$*" in
*"--agent claude"*)
	printf '{"ok":true,"result":{"activeAccountId":"%s","accounts":[{"id":"p-111","organizationName":"Personal Org","organizationUuid":"org-personal"},{"id":"t-222","organizationName":"Team Org","organizationUuid":"org-team"}]}}\n' "${ORCA_STUB_CLAUDE_ACTIVE}"
	;;
*"--agent codex"*)
	printf '{"ok":true,"result":{"activeAccountId":"c-333","accounts":[{"id":"c-333","workspaceLabel":"Personal (Pro)"}]}}\n'
	;;
*) exit 1 ;;
esac
EOF
chmod +x "${TMP}/bin/orca"

cat >"${TMP}/profiles.json" <<'EOF'
{"default":"private","profiles":{
  "private":{"browser":"Private","org":"Personal Org","hosts":["x.com"]},
  "work":{"browser":"Work","org":"org-team","hosts":["notion.so/acme"]},
  "unpinned":{"browser":"Spare","hosts":[]}
}}
EOF

# Only the stub orca, jq, and the base system are on PATH, never the real Orca CLI.
# A version-manager shim for jq would break under the fake HOME, so link the binary.
real_jq="$(type -ap jq | grep -v '/shims/' | head -n 1)"
[[ -n "${real_jq}" ]] || {
	echo "FAIL: jq is required" >&2
	exit 1
}
ln -s "${real_jq}" "${TMP}/bin/jq"
run() {
	env -i PATH="${TMP}/bin:/usr/bin:/bin" HOME="${TMP}/home" \
		BROWSER_PROFILES_FILE="${TMP}/profiles.json" "$@"
}

# --- the session's own account is reported from CLAUDE_CONFIG_DIR ----------------
out="$(run CLAUDE_CONFIG_DIR="${personal_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=p-111 bash "${SCRIPT}")"
assert_has "${out}" "claude.org=Personal Org" "claude org from the session's config dir"
assert_has "${out}" "claude.org_uuid=org-personal" "claude org uuid"
assert_has "${out}" "claude.email=me@example.com" "claude email"
assert_has "${out}" "orca.claude.session=p-111" "Orca profile id of this session"
assert_has "${out}" "orca.claude.selected=p-111 (Personal Org)" "Orca's selected claude account"
assert_has "${out}" "codex.email=me@example.com" "codex email from the id_token"
assert_has "${out}" "codex.plan=pro" "codex plan"
assert_has "${out}" "codex.account_id=acct-1" "codex workspace account"
assert_has "${out}" "result=ok" "matching accounts are ok"
assert_lacks "${out}" "secret-" "tokens never printed"

# --- Orca's selection moved after this session started (restart switches org) ----
out="$(run CLAUDE_CONFIG_DIR="${personal_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=t-222 bash "${SCRIPT}")"
assert_has "${out}" "orca.claude.selected=t-222 (Team Org)" "selected account differs"
assert_has "${out}" "warn=orca-claude-selection-differs" "warns that a restart lands in another org"
assert_has "${out}" "result=warn" "warning result"

# --- the expected org for a pinned Chrome profile: match by name and by uuid ------
out="$(run CLAUDE_CONFIG_DIR="${personal_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=p-111 bash "${SCRIPT}" --profile private)"
assert_has "${out}" "chrome.profile=private (Private)" "pinned profile is named"
assert_has "${out}" "chrome.expected_org=Personal Org" "expected org from the pin"
assert_has "${out}" "result=ok" "session org matches the pin by name"

status=0
out="$(run CLAUDE_CONFIG_DIR="${personal_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=p-111 bash "${SCRIPT}" --profile work)" || status=$?
if [[ "${status}" -eq 2 ]]; then ok; else fail_msg "an org mismatch must exit 2 (got ${status})"; fi
assert_has "${out}" "mismatch=claude-org" "org mismatch is reported"
assert_has "${out}" "orca.claude.expected=t-222 (Team Org)" "Orca account to switch to is looked up by org uuid"
assert_has "${out}" "result=mismatch" "mismatch result"

out="$(run CLAUDE_CONFIG_DIR="${team_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=t-222 bash "${SCRIPT}" --profile work)"
assert_has "${out}" "result=ok" "session org matches the pin by uuid"

out="$(run CLAUDE_CONFIG_DIR="${team_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=t-222 bash "${SCRIPT}" --expect-org "team org")"
assert_has "${out}" "result=ok" "--expect-org matches case-insensitively"

status=0
out="$(run CLAUDE_CONFIG_DIR="${personal_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=p-111 bash "${SCRIPT}" --expect-org "Other Org")" || status=$?
assert_has "${out}" "orca.claude.expected=none" "no Orca account signed into the expected org"

out="$(run CLAUDE_CONFIG_DIR="${personal_home}" CODEX_HOME="${codex_home}" ORCA_STUB_CLAUDE_ACTIVE=p-111 bash "${SCRIPT}" --profile unpinned)"
assert_has "${out}" "chrome.expected_org=unknown" "a pin without org is unknown, not a mismatch"
assert_has "${out}" "result=ok" "unknown expectation does not fail"

# --- outside Orca: ~/.claude.json and ~/.codex, no orca on PATH --------------------
cp "${team_home}/.claude.json" "${TMP}/home/.claude.json"
mkdir -p "${TMP}/home/.codex"
printf '{"auth_mode":"apikey","OPENAI_API_KEY":"sk-secret"}\n' >"${TMP}/home/.codex/auth.json"
rm "${TMP}/bin/orca"
out="$(run bash "${SCRIPT}")"
assert_has "${out}" "claude.config=${TMP}/home/.claude.json" "falls back to ~/.claude.json"
assert_has "${out}" "claude.org=Team Org" "org outside Orca"
assert_has "${out}" "codex.auth=apikey" "API-key Codex auth"
assert_lacks "${out}" "orca.claude" "no Orca lines without Orca"
assert_lacks "${out}" "sk-secret" "API key never printed"

# --- no Claude sign-in at all -----------------------------------------------------
rm "${TMP}/home/.claude.json"
out="$(run bash "${SCRIPT}")" || true
assert_has "${out}" "claude.org=none" "missing sign-in is reported"

echo "browser-account-check: ${pass} passed, ${fail} failed"
[[ "${fail}" -eq 0 ]]
