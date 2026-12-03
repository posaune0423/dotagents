#!/usr/bin/env bash
# Integration tests for browser-account-check account and native host diagnostics.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="${ROOT}/skills/browser-account-check/scripts/session-account.sh"
HOST_CHECK="${ROOT}/skills/browser-account-check/scripts/check-chrome-native-host.sh"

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

# Both managed homes are present in every test by default.
personal_home="${TMP}/orca/claude-profiles/p-111/home"
codex_home="${TMP}/orca/codex-accounts/c-333/home"
mkdir -p "${personal_home}" "${codex_home}" "${TMP}/bin" "${TMP}/home"

cat >"${personal_home}/.claude.json" <<'EOF'
{"oauthAccount":{"emailAddress":"me@example.com","organizationName":"Personal Org","organizationUuid":"org-personal","organizationType":"claude_max"}}
EOF
# Cached Claude state deliberately disagrees with the live CLI response.
cat >"${TMP}/bin/claude" <<'EOF'
#!/usr/bin/env bash
[[ "$*" == "auth status --json" ]] || exit 1
printf '%s\n' "$CLAUDE_STUB_STATUS"
printf '%s\n' "claude" >>"$HOME/calls"
EOF
chmod +x "${TMP}/bin/claude"
b64url() { printf '%s' "$1" | base64 | tr -d '\n=' | tr '+/' '-_'; }
payload='{"email":"me@example.com","https://api.openai.com/auth":{"chatgpt_plan_type":"pro","chatgpt_account_id":"acct-1"}}'
jwt="$(b64url '{"alg":"none"}').$(b64url "${payload}").sig"
jq -n --arg jwt "${jwt}" '{auth_mode:"chatgpt",tokens:{id_token:$jwt,account_id:"acct-1",access_token:"secret-access",refresh_token:"secret-refresh"}}' \
	>"${codex_home}/auth.json"

# Stub orca: the selected Claude account is read from ORCA_STUB_CLAUDE_ACTIVE.
cat >"${TMP}/bin/orca" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$HOME/calls"
case "$*" in
*"--agent claude"*)
	printf '{"ok":true,"result":{"activeAccountId":"%s","accounts":[{"id":"p-111","organizationName":"Personal Org","organizationUuid":"org-personal"},{"id":"t-222","organizationName":"Team Org","organizationUuid":"org-team"}]}}\n' "${ORCA_STUB_CLAUDE_ACTIVE}"
	;;
*"--agent codex"*)
	printf '{"ok":true,"result":{"activeAccountId":"c-444","accounts":[{"id":"c-444","workspaceLabel":"Personal (Pro)"}]}}\n'
	;;
*) exit 1 ;;
esac
EOF
chmod +x "${TMP}/bin/orca"

cat >"${TMP}/profiles.json" <<'EOF'
{"default":"private","profiles":{
  "private":{"browser":"Private","org":"Personal Org","hosts":["x.com"]},
  "work":{"browser":"Work","chromeProfile":"Profile 2","org":"org-team","hosts":["notion.so/acme"]},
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
live='{"loggedIn":true,"authMethod":"claude.ai","orgId":"org-team","orgName":"Team Org","email":"me@example.com","unused":"secret-claude"}'
run() {
	env -i PATH="${TMP}/bin:/usr/bin:/bin" HOME="${TMP}/home" \
		CLAUDE_CONFIG_DIR="${personal_home}" CODEX_HOME="${codex_home}" \
		ORCA_STUB_CLAUDE_ACTIVE=t-222 CLAUDE_STUB_STATUS="${live}" "$@"
}

# Without an explicit harness, both configured homes would be plausible.
if run bash "${SCRIPT}" >/dev/null 2>&1; then fail_msg "missing harness accepted"; fi
if run bash "${SCRIPT}" --harness other >/dev/null 2>&1; then fail_msg "invalid harness accepted"; fi

mkdir -p "${TMP}/home/.config/dotagents" "${TMP}/home/.claude"
cp "${TMP}/profiles.json" "${TMP}/home/.claude/browser-profiles.json"
jq '.profiles.work.browser = "XDG Work"' "${TMP}/profiles.json" >"${TMP}/home/.config/dotagents/browser-profiles.json"

out="$(run bash "${SCRIPT}" --harness codex --profile work --expect-org Wrong)"
assert_has "${out}" "context=local-metadata" "Codex context is local metadata"
assert_has "${out}" "codex.email=me@example.com" "Codex token metadata"
assert_has "${out}" "codex.plan=pro" "Codex plan"
assert_has "${out}" "codex.account_id=acct-1" "Codex account"
assert_has "${out}" "warn=orca-codex-selection-differs" "Codex drift"
assert_has "${out}" "chrome.pin_file=${TMP}/home/.config/dotagents/browser-profiles.json" "XDG pin source"
assert_has "${out}" "chrome.expected_browser=XDG Work" "XDG pin takes precedence"
assert_has "${out}" "chrome.expected_profile_name=Profile 2" "native Chrome profile expectation"
assert_lacks "${out}" "claude." "no Claude context"
assert_lacks "${out}" "secret-" "no Codex credentials"
assert_lacks "${out}" "${jwt}" "no raw id token"
assert_lacks "$(cat "${TMP}/home/calls")" "claude" "Codex never called Claude or its Orca account list"

: >"${TMP}/home/calls"
out="$(run BROWSER_PROFILES_FILE="${TMP}/profiles.json" bash "${SCRIPT}" --harness claude --profile work)"
assert_has "${out}" "chrome.pin_file=${TMP}/profiles.json" "override pin source"
assert_has "${out}" "chrome.expected_profile_name=Profile 2" "Claude reports pinned native name"
assert_has "${out}" "chrome.expected_browser=Work" "explicit pin overrides XDG"
assert_has "${out}" "claude.org=Team Org" "active sign-in overrides cached state"
assert_has "${out}" "claude.email=me@example.com" "Claude email"
assert_has "${out}" "context=match" "UUID matches"
assert_has "${out}" "warn=orca-claude-selection-differs" "Claude selection drift"
assert_lacks "${out}" "secret-" "only allowlisted CLI metadata"
assert_lacks "$(cat "${TMP}/home/calls")" "codex" "Claude never queried Codex Orca selection"

status=0
out="$(run bash "${SCRIPT}" --harness claude --profile private)" || status=$?
[[ "${status}" == 2 ]] || fail_msg "known Claude org mismatch must exit 2 (got ${status})"
assert_has "${out}" "context=mismatch" "known org mismatch"
assert_has "${out}" "orca.claude.expected=p-111 (Personal Org)" "account recovery hint"

for response in '{"loggedIn":true,"authMethod":"api_key","orgId":"stale-id","orgName":"Stale"}' '{"loggedIn":true,"authMethod":"claude.ai"}' '{"loggedIn":false,"orgName":"Stale"}' 'unavailable'; do
	out="$(run CLAUDE_STUB_STATUS="${response}" bash "${SCRIPT}" --harness claude --profile private)"
	assert_has "${out}" "context=unknown" "missing live org does not prove a mismatch"
done

out="$(run XDG_CONFIG_HOME="${TMP}/empty-xdg" bash "${SCRIPT}" --harness claude --profile work --expect-org 'team org')"
assert_has "${out}" "chrome.expected_browser=Work" "legacy pin fallback"
assert_has "${out}" "context=match" "case-insensitive org name"

rm "${TMP}/bin/orca"
mkdir -p "${TMP}/home/.codex"
printf '{"auth_mode":"apikey","OPENAI_API_KEY":"sk-secret"}\n' >"${TMP}/home/.codex/auth.json"
out="$(run CODEX_HOME= bash "${SCRIPT}" --harness codex)"
assert_has "${out}" "codex.auth=apikey" "default Codex home"
assert_lacks "${out}" "sk-secret" "no API key"
assert_lacks "${out}" "orca." "outside Orca"

# A plugin update can remove the old version while the manifest and latest link remain.
plugin="${TMP}/home/.codex/plugins/cache/openai-bundled/chrome"
manifest="${TMP}/home/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.openai.codexextension.json"
host="extension-host/macos/arm64/ChatGPT for Chrome"
old_release="${plugin}/26.1106.51428"
new_release="${plugin}/26.1123.92249"
mkdir -p "$(dirname "${manifest}")" "$(dirname "${old_release}/${host}")"
printf '#!/bin/bash\nexit 99\n' >"${old_release}/${host}"
chmod +x "${old_release}/${host}"
ln -s "${old_release}" "${plugin}/latest"
jq -n --arg path "${plugin}/latest/${host}" \
	'{name:"com.openai.codexextension", path:$path, type:"stdio"}' >"${manifest}"
if ! run bash "${HOST_CHECK}" "${manifest}"; then fail_msg "installed host should pass without being launched"; fi
mv "${old_release}" "${new_release}"
status=0
out="$(run bash "${HOST_CHECK}" "${manifest}" 2>&1)" || status=$?
[[ "${status}" == 1 ]] || fail_msg "stale host target must exit 1 (got ${status})"
assert_has "${out}" "chrome.native_host=missing-executable" "a valid manifest can point to a missing host"

# Simulate the system signature verifier independently of CI's operating system.
cat >"${TMP}/bin/codesign" <<'EOF'
#!/usr/bin/env bash
exit "${CODESIGN_STUB_STATUS:-0}"
EOF
chmod +x "${TMP}/bin/codesign"

status=0
out="$(run CODESIGN_STUB_STATUS=1 bash "${HOST_CHECK}" --repair "${new_release}" 2>&1)" || status=$?
[[ "${status}" == 1 ]] || fail_msg "untrusted host repair must exit 1 (got ${status})"
[[ "$(readlink "${plugin}/latest")" == "${old_release}" ]] || fail_msg "refused repair changed latest"

if out="$(run bash "${HOST_CHECK}" --repair "${new_release}" 2>&1)"; then
	assert_has "${out}" "chrome.native_host=executable" "repair reports the registered host is executable"
	[[ "$(readlink "${plugin}/latest")" == "${new_release}" ]] || fail_msg "repair did not point latest to the release"
	[[ -x "${plugin}/latest/${host}" ]] || fail_msg "registered host is still broken"
else
	fail_msg "repair failed: ${out}"
fi

# Once repaired, a later probe must leave the healthy link alone.
if ! run CODESIGN_STUB_STATUS=1 bash "${HOST_CHECK}" --repair "${new_release}"; then fail_msg "healthy host should be a no-op"; fi

echo "browser-account-check: ${pass} passed, ${fail} failed"
[[ "${fail}" -eq 0 ]]
