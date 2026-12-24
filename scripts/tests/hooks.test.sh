#!/usr/bin/env bash
# Integration tests for the Claude Code hook scripts in claude/hooks.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOOK="${ROOT}/claude/hooks/block-agent-branch-prefix.sh"

pass=0
fail=0

fail_msg() {
	local msg="$*"
	echo "FAIL: ${msg:0:300}" >&2
	fail=$((fail + 1))
}

# Feed one Bash tool call through the hook and print whatever it decides.
run_hook() {
	jq -cn --arg c "$1" --arg cwd "${hook_cwd:-${PWD}}" \
		'{tool_name: "Bash", cwd: $cwd, tool_input: {command: $c}}' | "${HOOK}"
}

# A blocked command must produce a well-formed PreToolUse deny decision.
assert_denied() {
	local out
	out="$(run_hook "$1")"
	if [[ "${out}" != *'"deny"'* ]]; then
		fail_msg "expected deny: $1"
		return
	fi
	if ! jq -e '.hookSpecificOutput | .hookEventName == "PreToolUse" and .permissionDecision == "deny"' <<<"${out}" >/dev/null; then
		fail_msg "invalid PreToolUse deny payload: $1"
		return
	fi
	pass=$((pass + 1))
}

# Anything else must pass through silently. A false positive is worse than a
# miss here, because it blocks legitimate work with no way around it.
assert_allowed() {
	local out
	out="$(run_hook "$1")"
	if [[ -n "${out}" ]]; then
		fail_msg "expected no decision: $1 (got: ${out})"
		return
	fi
	pass=$((pass + 1))
}

[[ -x "${HOOK}" ]] || {
	echo "FAIL: hook is missing or not executable: ${HOOK}" >&2
	exit 1
}

# --- creation, short options -------------------------------------------------
assert_denied 'git checkout -b claude/foo'
assert_denied 'git checkout -b claude/foo main'
assert_denied 'git switch -c codex/bar'
assert_denied 'git switch -C gemini/baz'
assert_denied 'git checkout -B cursor/x'
assert_denied 'git branch copilot/y'
assert_denied 'git branch devin/y'
assert_denied 'git branch ai/experiment'
assert_denied 'git worktree add ../wt -b claude/z'
assert_denied 'git worktree add -b agent/z ../wt'
assert_denied 'git branch -m claude/renamed'
assert_denied 'git -C /some/repo checkout -b claude/foo'
assert_denied 'git status && git checkout -b claude/foo'
assert_denied 'cd /tmp && git checkout -b claude/foo'

# --- creation, long and orphan options ---------------------------------------
# git spells every creating option two ways; recognizing only the short form
# leaves the long one as a silent bypass.
assert_denied 'git switch --create claude/foo'
assert_denied 'git switch --force-create claude/foo'
assert_denied 'git switch --orphan claude/foo'
assert_denied 'git checkout --orphan claude/foo'
assert_denied 'git worktree add -B claude/z ../wt'

# --- creation by copy --------------------------------------------------------
# A copy names its destination last, exactly like a rename; reading the first
# operand instead picks up the source branch and lets the new one through.
assert_denied 'git branch -c main claude/foo'
assert_denied 'git branch -C main claude/foo'
assert_denied 'git branch --copy main claude/foo'

# --- creation through quoting ------------------------------------------------
assert_denied 'git checkout -b "claude/foo"'
assert_denied "git checkout -b 'claude/foo'"
assert_denied 'git branch "claude/foo"'

# --- creation of a remote branch ---------------------------------------------
# Pushing a new agent-prefixed branch is the same mistake one step later, and
# git accepts several spellings shorter than the fully expanded refspec.
assert_denied 'git push origin claude/foo'
assert_denied 'git push origin HEAD:claude/foo'
assert_denied 'git push origin HEAD:refs/heads/claude/foo'
assert_denied 'git push -u origin claude/foo'
assert_denied 'git push --set-upstream origin claude/foo'
assert_denied 'git push origin +claude/foo'
assert_denied 'git push origin main:claude/foo'

# --- compliant names ---------------------------------------------------------
assert_allowed 'git checkout -b feature/browser-tools'
assert_allowed 'git switch -c fix/login-crash'
assert_allowed 'git switch --create fix/login-crash'
assert_allowed 'git checkout -b release/1.2.0'
assert_allowed 'git checkout -b hotfix/prod-500'
assert_allowed 'git worktree add ../wt'
assert_allowed 'git push origin feature/x'

# --- operating on an existing agent-prefixed branch --------------------------
# The policy is creation-only: switching to, inspecting, maintaining, and
# deleting an already-existing prefixed branch all stay allowed.
assert_allowed 'git checkout claude/browser-tool-options-918797'
assert_allowed 'git switch claude/browser-tool-options-918797'
assert_allowed 'git branch -d claude/old-branch'
assert_allowed 'git branch -D claude/old-branch'
assert_allowed 'git push origin --delete claude/old-branch'
assert_allowed 'git push origin :claude/old-branch'
assert_allowed 'git branch --set-upstream-to=origin/main claude/foo'
assert_allowed 'git branch --set-upstream-to origin/main claude/foo'
assert_allowed 'git branch --unset-upstream claude/foo'

# --- inspection --------------------------------------------------------------
assert_allowed 'git branch --list'
assert_allowed 'git branch -a'
assert_allowed 'git branch --show-current'
assert_allowed 'git branch --contains=HEAD'
assert_allowed 'git branch --sort=-committerdate'
assert_allowed 'git log --oneline claude/foo'

# --- commands that only mention a forbidden branch as text -------------------
assert_allowed 'git commit -m "align with claude/foo docs"'
assert_allowed 'rg "claude/agents" .'
assert_allowed 'echo hello'
assert_allowed 'echo git checkout -b claude/foo'
assert_allowed 'printf "%s" "git switch -c codex/bar"'

# Authoring a file whose contents mention a forbidden command is not running it.
# Without heredoc stripping this hook blocks its own test suite.
assert_allowed "$(printf 'cat > doc.md <<%s\ngit checkout -b claude/foo\nEOF\n' "'EOF'")"
assert_allowed "$(printf 'cat > s.sh <<-%s\n\tgit switch -c codex/bar\n\tEOF\n' "'EOF'")"

# A command larger than the pipe buffer must be judged like a small one. Piping
# it into `grep -q` under pipefail fails with SIGPIPE (141) once grep matches
# and exits early, which read as "no match" (ShellCheck SC2337). A branch name
# is a single line, which grep reads whole, so this case guards the shape only.
big="$(head -c 80000 /dev/zero | tr '\0' a)"
assert_denied "git checkout -b claude/${big}"

branch_pass="${pass}"

# --- PR attribution footer ---------------------------------------------------
HOOK="${ROOT}/claude/hooks/block-pr-attribution.sh"
[[ -x "${HOOK}" ]] || {
	echo "FAIL: hook is missing or not executable: ${HOOK}" >&2
	exit 1
}
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
footer='🤖 Generated with [Claude Code](https://claude.com/claude-code)'
printf '## Why\n\nFix.\n\n%s\n' "${footer}" >"${TMP}/attributed.md"
printf '## Why\n\nFix.\n' >"${TMP}/clean.md"

assert_denied "gh pr create --title t --body \"Fix.

${footer}\""
assert_denied "cd repo && gh pr edit 1 --body \"${footer}\""
assert_denied "GH_REPO=o/r gh pr create --body \"${footer}\""
assert_denied "gh pr create --title t --body-file ${TMP}/attributed.md"
assert_denied "gh api repos/o/r/pulls/1 -X PATCH -F body=@${TMP}/attributed.md -f title=t --input ${TMP}/attributed.md"
# create-pr helpers run gh themselves, so the command never contains `gh pr create`.
assert_denied "bash skills/create-pr/scripts/gh-pr-create-with-meta.sh --title t --body-file ${TMP}/attributed.md"
assert_denied "bash skills/create-pr/scripts/pr-body-update.sh --pr 1 --file ${TMP}/attributed.md"

assert_allowed "gh pr create --title t --body-file ${TMP}/clean.md"
assert_allowed "bash skills/create-pr/scripts/pr-body-update.sh --pr 1 --file ${TMP}/clean.md"
# Text that only mentions the command and the footer is not a PR body.
assert_allowed "git commit -m \"Block gh pr create when the body has ${footer}\""
assert_allowed "rg 'Generated with Claude Code' claude/hooks"

# A heredoc body larger than the pipe buffer is still checked for the footer.
assert_denied "gh pr create --title t --body-file - <<'EOF'
${footer}
${big}
EOF"
assert_allowed "gh pr create --title t --body-file - <<'EOF'
## Why
${big}
EOF"

attribution_pass=$((pass - branch_pass))

# --- Machine-local blocked terms --------------------------------------------
HOOK="${ROOT}/claude/hooks/block-protected-terms.mjs"
if [[ ! -x "${HOOK}" ]]; then
	fail_msg "hook is missing or not executable: ${HOOK}"
else
	export XDG_CONFIG_HOME="${TMP}/config"
	hook_cwd="${TMP}/repo"
	git init -q "${hook_cwd}"
	mkdir -p "${XDG_CONFIG_HOME}/dotagents" "${hook_cwd}/notes"
	assert_allowed 'git commit -m "MoonberryFixture"'
	assert_allowed "git commit -m '${big}MoonberryFixture'"
	: >"${XDG_CONFIG_HOME}/dotagents/blocked-terms"
	assert_allowed 'git commit -m "MoonberryFixture"'
	printf 'MoonberryFixture\n\nTest.Term[1]\r\n' >"${XDG_CONFIG_HOME}/dotagents/blocked-terms"
	printf 'First line\nMOONBERRYFIXTURE\n' >"${hook_cwd}/notes/message body.md"
	printf 'A safe body mentions 仕事用.\n' >"${hook_cwd}/notes/clean body.md"

	assert_denied 'git commit -m "Fix | moonberryfixture; follow-up"'
	assert_denied 'git commit -m safe -m "test.term[1]"'
	assert_denied "git commit -m'Moonberry'Fixture"
	assert_denied 'git -C notes commit --file="message body.md"'
	assert_denied 'git commit -F"notes/message body.md"'
	assert_allowed 'git commit -m "TestXTerm1 and 仕事用"'
	assert_allowed 'git commit -am "Clean initial commit"'
	assert_allowed "$(
		cat <<'COMMAND'
git commit -m "$(cat <<'EOF'
fix(auth): refresh token

Body line.
EOF
)"
COMMAND
	)"
	assert_allowed "$(
		cat <<'COMMAND'
git commit -m "$(cat <<EOF
fix: update docs
EOF
)"
COMMAND
	)"
	assert_denied "$(
		cat <<'COMMAND'
git commit -m "Moonberry$(cat <<-'EOF'
	Fixture
EOF
)"
COMMAND
	)"
	assert_denied "$(
		cat <<'COMMAND'
git commit -m "$(cat <<EOF
$MESSAGE
EOF
)"
COMMAND
	)"
	assert_allowed "$(
		cat <<'COMMAND'
git commit -m "$(cat <<'EOF'
Document $VALUE, backticks `example`, and backslashes \.
EOF
)"
COMMAND
	)"
	assert_allowed "git commit -m \"\$(printf '%s' 'fix: update docs')\""
	assert_denied "git commit -m \"Moonberry\$(printf '%s' 'Fixture')\""
	assert_denied "printf() { echo \"\$MESSAGE\"; }; git commit -m \"\$(printf '%s' 'fix: update docs')\""
	assert_denied "$(
		cat <<'COMMAND'
cat() { echo "$MESSAGE"; }
git commit -m "$(cat <<'EOF'
fix: update docs
EOF
)"
COMMAND
	)"
	assert_allowed 'git commit -m "fix: update docs" -m "Add usage examples."'
	assert_denied "git commit -m \"\$MESSAGE\""
	dynamic_cd="cd \"\$(cat /tmp/x)/a\""
	assert_allowed "${dynamic_cd} && git -c user.name=t -c user.email=t@example.invalid commit -qm init"
	assert_denied "${dynamic_cd} && git commit -qm moonberryfixture"
	assert_denied "${dynamic_cd} && git commit -F notes/body.md"
	assert_allowed "${dynamic_cd} && git -C /tmp switch -c clean"

	assert_denied 'git branch feature/MoonberryFixture'
	assert_denied 'git branch --create-reflog feature/MoonberryFixture'
	assert_allowed 'git branch --create-reflog feature/safe'
	assert_denied 'git checkout -b feature/moonberryfixture'
	assert_denied 'git switch --create feature/moonberryfixture'
	assert_denied 'git branch -m old feature/moonberryfixture'
	assert_denied 'git worktree add -b feature/moonberryfixture ../new'
	assert_denied 'git worktree add ../moonberryfixture'
	assert_denied 'git push origin HEAD:refs/heads/feature/moonberryfixture'
	assert_allowed 'git branch -m feature/moonberryfixture feature/safe'
	assert_allowed 'git checkout -- notes/moonberryfixture'
	assert_allowed 'git branch --delete feature/moonberryfixture'
	assert_allowed 'git push origin :feature/moonberryfixture'

	assert_denied 'gh pr create --body "moonberryfixture"'
	assert_denied 'gh pr edit 1 --body="moonberryfixture"'
	assert_denied 'gh pr comment 1 -bmoonberryfixture'
	assert_denied 'gh pr close 1 -c moonberryfixture'
	assert_denied 'gh pr reopen 1 --comment moonberryfixture'
	assert_allowed 'gh pr reopen 1 -c "仕事用"'
	assert_denied 'GH_REPO=example/repo gh issue create --body moonberryfixture'
	assert_denied 'command gh issue edit 1 -F "notes/message body.md"'
	assert_denied 'cd notes && gh issue comment 1 --body-file="message body.md"'
	assert_allowed 'cd notes && gh issue comment 1 --body-file="clean body.md"'
	cp "${hook_cwd}/notes/clean body.md" "${hook_cwd}/body.md"
	cp "${hook_cwd}/notes/message body.md" "${hook_cwd}/notes/body.md"
	assert_denied '{ cd notes; } && gh pr edit 1 -F body.md'
	assert_allowed '(cd notes) && gh pr edit 1 -F body.md'
	assert_denied 'env GH_REPO=example/repo gh pr create --body-file=notes/message\ body.md'
	assert_denied 'gh pr create --template "notes/message body.md"'
	assert_denied 'gh pr edit 1 --body-file - < "notes/message body.md"'
	assert_allowed 'gh pr edit 1 --body-file - < "notes/clean body.md"'
	assert_denied 'cat "notes/message body.md" | gh pr edit 1 -F -'
	assert_allowed 'cat "notes/clean body.md" | gh pr edit 1 -F -'
	assert_denied 'printf "安全"; cat "notes/message body.md" |& gh pr edit 1 -F -'
	assert_allowed 'printf "安全"; cat "notes/clean body.md" |& gh pr edit 1 -F -'
	assert_denied "gh pr comment 1 --body-file - <<'EOF'
moonberryfixture
EOF"
	assert_allowed "gh pr comment 1 --body-file - <<'EOF'
仕事用
EOF"
	assert_denied 'bash skills/create-pr/scripts/gh-pr-create-with-meta.sh --body-file "notes/message body.md"'
	assert_denied 'bash skills/create-pr/scripts/pr-body-update.sh --file "notes/message body.md"'
	assert_allowed 'gh pr create --base main --title "fix: update docs" --body-file "notes/clean body.md"'
	assert_allowed "cat > notes/new-commit <<'EOF'
fix: update docs
EOF
git commit -q -F notes/new-commit"
	assert_allowed "cat <<-'EOF' > notes/new-pr && gh pr create --body-file notes/new-pr
	仕事用
EOF"
	assert_allowed "T=notes; echo 'Safe body' > \"\$T/new-body.md\" && gh pr create --body-file \$T/new-body.md"
	assert_allowed "T=other; T=notes B=\$T; echo 'Safe body' > notes/assigned.md && gh pr create -F \"\$B/assigned.md\""
	assert_denied "T=safe; T=moonberryfixture B=\$T; printf '%s' \"\$B\" > notes/assigned.md && gh pr create -F notes/assigned.md"
	assert_denied "T=; : \"\${T:=moonberryfixture}\"; printf '%s' \"\$T\" > notes/expansion.md && gh pr create -F notes/expansion.md"
	assert_denied "_='notes/clean body.md'; : 'notes/message body.md'; gh pr create -F \"\$_\""
	assert_denied "B='notes/clean body.md'; printf '%s%n' '' B; gh pr create -F \"\$B\""
	assert_allowed 'git rev-parse --show-toplevel && git commit -F "notes/clean body.md"'
	assert_allowed 'cd notes; git commit -F "clean body.md"'
	assert_allowed 'cd notes && true; gh pr edit 1 -F "clean body.md"'
	assert_allowed '{ cd notes; } && true; gh pr edit 1 -F "clean body.md"'
	assert_allowed '> notes/empty && git commit -m safe'
	assert_allowed '{ > notes/empty; } && git commit -m safe'
	cp "${hook_cwd}/notes/message body.md" "${hook_cwd}/other-body.md"
	cp "${hook_cwd}/notes/clean body.md" "${hook_cwd}/notes/other-body.md"
	assert_allowed 'cd notes </dev/null && gh pr edit 1 -F other-body.md'
	assert_denied '{ cd notes </dev/null/missing; } && true; gh pr edit 1 -F other-body.md'
	assert_denied '{ cd notes </dev/null/missing; true; } && true; gh pr edit 1 -F other-body.md'
	assert_denied '{ cd notes </dev/null/missing; true; } && gh pr edit 1 -F other-body.md'
	rm "${hook_cwd}/other-body.md" "${hook_cwd}/notes/other-body.md"
	assert_allowed 'git commit -m Fix[1]'
	assert_allowed 'git branch feature/[1]'
	assert_allowed "export FOO=bar; git commit -m \"\$(printf '%s' 'fix: docs')\""
	assert_denied "if true; then alias echo='printf moonberryfixture'; shopt -s expand_aliases; fi
echo safe > '${hook_cwd}/notes/alias.md' && gh pr create -F '${hook_cwd}/notes/alias.md'"
	assert_allowed 'echo clean > notes/fallback.md; gh pr create -F notes/fallback.md || false'
	assert_denied 'gh pr create --body-file=notes/*-body.md'
	assert_denied 'git commit -q -Fnotes/{clean,message}.md'
	assert_allowed "printf '%s\\n' 'Safe body' > notes/new-issue && gh issue create -F notes/new-issue"
	assert_allowed "printf '%s' '' > notes/empty-body && gh pr edit 1 -F notes/empty-body"
	assert_allowed 'echo clean > notes/new-body; echo more >> notes/new-body; gh pr create -F notes/new-body'
	assert_allowed 'echo more >> "notes/clean body.md" && gh pr edit 1 -F "notes/clean body.md"'
	assert_allowed 'echo clean > "notes/message body.md" && git commit -q -F "notes/message body.md"'
	assert_denied 'echo clean > "notes/message body.md"; git commit -q -F "notes/message body.md"'
	out="$(run_hook "cat > 'notes/clean body.md' <<'EOF'
moonberryfixture
EOF
git commit -q -F 'notes/clean body.md'")"
	if [[ "${out}" != *'使用できない名称'* ]]; then
		fail_msg 'the overwritten commit message must be checked for a term'
	else
		pass=$((pass + 1))
	fi
	assert_denied "cat > 'notes/clean body.md' <<EOF
\$MESSAGE
EOF
gh pr create --body-file 'notes/clean body.md'"
	printf 'moonberry' >"${hook_cwd}/notes/append-base"
	out="$(run_hook 'echo fixture >> notes/append-base && gh issue create -F notes/append-base')"
	if [[ "${out}" != *'使用できない名称'* ]]; then
		fail_msg 'the term may span existing content and the appended text'
	else
		pass=$((pass + 1))
	fi
	assert_denied "printf '%s' moonberry > notes/new-body && echo fixture >> notes/new-body && gh pr create -F notes/new-body"
	assert_denied 'echo moonberryfixture > "notes/clean body.md" & gh issue create -F "notes/clean body.md"'
	assert_denied "echo clean > 'notes/clean body.md' && echo \"\$MESSAGE\" > 'notes/clean body.md' && gh issue create -F 'notes/clean body.md'"
	assert_denied 'echo clean > "notes/clean body.md" && sed -i.bak s/clean/moonberryfixture/ "notes/clean body.md" && gh issue create -F "notes/clean body.md"'
	out="$(run_hook "B='notes/clean body.md'; prettier --write \"\$B\" && bun scripts/ja-typography.ts --fix \"\$B\" && bash skills/create-pr/scripts/pr-body-update.sh --file \"\$B\"")"
	if [[ "${out}" != *'"deny"'* ]] || [[ "${out}" != *'別の呼び出し'* ]]; then
		fail_msg 'deny reason must suggest a separate call after running formatters'
	else
		pass=$((pass + 1))
	fi
	[[ ! -e "${hook_cwd}/notes/new-commit" && ! -e "${hook_cwd}/notes/new-pr" ]] || fail_msg 'hook executed a write'
	assert_allowed "${dynamic_cd} && gh pr create --repo \"\$REPO\" --title clean --body clean"
	assert_denied "${dynamic_cd} && gh pr create --repo \"\$REPO\" --title moonberryfixture --body clean"
	out="$(run_hook "git commit -m safe -- \"\$TARGET\"")"
	if [[ "${out}" != *'コミット対象のパス'* ]] || [[ "${out}" != *'固定の文字列'* ]]; then
		fail_msg 'deny reason must identify the dynamic commit path and suggest a literal path'
	else
		pass=$((pass + 1))
	fi
	assert_allowed 'gh pr merge 1 --squash'
	assert_allowed 'printf "%s" "gh pr create --body moonberryfixture"'
	assert_allowed "cat <<'EOF'
git commit -m moonberryfixture
EOF"

	printf 'moonberryfixture\n' >"${hook_cwd}/draft"
	assert_allowed 'git commit -m safe'
	assert_denied 'git add -- draft && git commit -m safe'
	git -C "${hook_cwd}" add -- draft
	assert_denied 'git commit -m safe'
	assert_denied "${dynamic_cd} && git -C \"${hook_cwd}\" commit -m safe"
	assert_denied "${dynamic_cd} && git --git-dir=\"${hook_cwd}/.git\" commit -m safe"
	printf '仕事用\n' >"${hook_cwd}/draft"
	git -C "${hook_cwd}" add -- draft
	git -C "${hook_cwd}" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm clean
	printf 'MoonberryFixture\n' >"${hook_cwd}/draft"
	assert_allowed 'git commit -m safe'
	assert_denied 'git commit -am safe'
	assert_denied 'git commit -m safe -- draft'
	printf 'notes/\n' >"${hook_cwd}/.git/info/exclude"
	printf 'Clean tracked edit\n' >"${hook_cwd}/draft"
	printf 'Clean untracked file\n' >"${hook_cwd}/new file"
	assert_allowed 'git add -- draft && git commit -m safe'
	assert_allowed 'git add -- "new file" && git commit -m safe'
	assert_allowed 'git add -A && git commit'
	assert_allowed 'git commit -am safe'
	printf 'MoonberryFixture\n' >"${hook_cwd}/new file"
	assert_denied 'git add -- "new file" && git commit -m safe'
	assert_denied 'git add -A && git commit'
	assert_allowed 'git add -u && git commit -m safe'
	assert_allowed 'git commit -am safe'
	printf 'MoonberryFixture\n' >"${hook_cwd}/draft"
	assert_denied 'git add -u && git commit -m safe'
	assert_denied 'git commit -am safe'
	printf 'Clean tracked edit\n' >"${hook_cwd}/draft"
	assert_denied 'git add -- draft && git add -- "new file" && git commit -m safe'
	printf 'new file\n' >>"${hook_cwd}/.git/info/exclude"
	assert_allowed 'git add -A && git commit -m safe'
	assert_denied 'git add -f -- "new file" && git commit -m safe'
	assert_denied "git add -- \"\$TARGET\" && git commit -m safe"

	printf 'MoonberryFixture\n' >"${hook_cwd}/draft"
	git -C "${hook_cwd}" add -- draft
	printf 'Clean tracked edit\n' >"${hook_cwd}/draft"
	assert_allowed 'git add -- draft && git commit -m safe'
	assert_allowed 'git add -A && git commit -m safe'
	assert_allowed 'git commit -am safe'
	assert_denied 'git add --dry-run -- draft && git commit -m safe'
	git -C "${hook_cwd}" add -- draft

	printf 'new file\n' >"${hook_cwd}/.git/info/exclude"
	printf 'MoonberryFixture\n' >"${hook_cwd}/notes/review.txt"
	assert_denied 'git -C notes add -- review.txt && git commit -m safe'
	assert_allowed 'cd notes && git add -- "clean body.md" && git -C .. commit -m safe'

	printf 'MoonberryFixture\n' >"${hook_cwd}/draft"
	printf 'draft\n' >"${hook_cwd}/paths.txt"
	assert_denied 'git commit --pathspec-from-file paths.txt -m safe'
	assert_denied 'git commit --pathspec-from-file=paths.txt -m safe'
	GIT_INDEX_FILE="${TMP}/alternate-index" git -C "${hook_cwd}" read-tree HEAD
	GIT_INDEX_FILE="${TMP}/alternate-index" git -C "${hook_cwd}" add -- draft
	assert_denied "GIT_INDEX_FILE=\"${TMP}/alternate-index\" git commit -m safe"
	assert_denied "env GIT_INDEX_FILE=\"${TMP}/alternate-index\" git commit -m safe"
	assert_allowed 'GIT_AUTHOR_NAME=Fixture git commit -m safe'

	assert_allowed 'git push --all origin'
	git -C "${hook_cwd}" branch feature/moonberryfixture
	assert_denied 'git push --all origin'
	assert_denied 'git push --branches origin'
	assert_denied 'git push --mirror origin'
	assert_denied 'git push origin :'
	assert_denied 'git push origin "refs/heads/*:refs/heads/*"'

	mkdir -p "${TMP}/not-a-repo"
	hook_cwd="${TMP}/not-a-repo" assert_denied 'git push'
	assert_allowed 'git push'

	git -C "${hook_cwd}" switch -q --detach
	assert_allowed 'git push'
	assert_allowed 'git push origin HEAD:refs/heads/feature/safe'
	assert_denied 'git push origin HEAD:refs/heads/feature/moonberryfixture'

	work_repo="${TMP}/work repo"
	public_repo="${TMP}/public"
	git init -q -b main "${work_repo}"
	git init -q -b main "${public_repo}"
	git -C "${work_repo}" remote add origin git@github.com:fixture-work/service.git
	git -C "${work_repo}" remote add public https://github.com/fixture-work-extra/public.git
	git -C "${public_repo}" remote add origin https://github.com/fixture-personal/public.git
	hook_cwd="${work_repo}" assert_denied 'git commit -m moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'gh pr create -b moonberryfixture'

	printf ' Fixture-Work\r\nfixture-partner/only\n' >"${XDG_CONFIG_HOME}/dotagents/blocked-terms-allowed-repos"
	hook_cwd="${work_repo}" assert_allowed 'git commit -m moonberryfixture'
	hook_cwd="${work_repo}" assert_denied "if true; then git remote set-url origin https://github.com/fixture-personal/public.git; fi; git -C '${work_repo}' push origin HEAD:feature/moonberryfixture"
	hook_cwd="${work_repo}" assert_denied "git commit -m \"\$MESSAGE\""
	hook_cwd="${work_repo}" assert_denied "${dynamic_cd} && git commit -m moonberryfixture"
	hook_cwd="${work_repo}" assert_allowed 'git -c user.name=Fixture commit -m moonberryfixture'
	hook_cwd="${work_repo}" assert_allowed 'git branch feature/moonberryfixture'
	hook_cwd="${public_repo}" assert_denied 'git commit -m moonberryfixture'
	hook_cwd="${public_repo}" assert_allowed 'git commit -m "仕事用"'
	assert_denied 'git commit -m moonberryfixture' # No remote.
	assert_allowed 'git commit -m "仕事用"'
	hook_cwd="${public_repo}" assert_allowed 'git -C .. -C "work repo" commit -m moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'git -C ../public branch feature/moonberryfixture'
	printf 'moonberryfixture\n' >"${work_repo}/work.txt"
	git -C "${work_repo}" add work.txt
	hook_cwd="${work_repo}" assert_allowed 'git commit -m safe'
	git -C "${work_repo}" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm fixture
	git -C "${work_repo}" branch public-branch
	git -C "${work_repo}" config branch.public-branch.remote public
	hook_cwd="${work_repo}" assert_denied 'git switch public-branch && git commit -m moonberryfixture'

	hook_cwd="${work_repo}" assert_denied 'git push public HEAD:feature/moonberryfixture'
	hook_cwd="${public_repo}" assert_allowed 'git push https://github.com/fixture-work/service.git HEAD:feature/moonberryfixture'
	git -C "${public_repo}" config url.https://github.com/fixture-personal/.pushInsteadOf https://github.com/fixture-work/
	hook_cwd="${public_repo}" assert_denied 'git push https://github.com/fixture-work/service.git HEAD:feature/moonberryfixture'
	git -C "${public_repo}" config --unset url.https://github.com/fixture-personal/.pushInsteadOf
	hook_cwd="${work_repo}" assert_allowed 'git push --repo=origin origin HEAD:feature/moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'git push --repo=origin public HEAD:feature/moonberryfixture'
	git -C "${work_repo}" remote set-url --push origin https://github.com/fixture-personal/publish.git
	hook_cwd="${work_repo}" assert_denied 'git push origin HEAD:feature/moonberryfixture'
	git -C "${work_repo}" config branch.main.remote public
	hook_cwd="${work_repo}" assert_denied 'git branch feature/moonberryfixture'
	git -C "${public_repo}" remote add work https://github.com/fixture-work/service.git
	git -C "${public_repo}" config branch.main.remote work
	hook_cwd="${public_repo}" assert_allowed 'git branch feature/moonberryfixture'
	git -C "${public_repo}" branch -m feature/moonberryfixture
	git -C "${public_repo}" config remote.pushDefault work
	hook_cwd="${public_repo}" assert_allowed 'git push'
	git -C "${public_repo}" config branch.feature/moonberryfixture.pushRemote origin
	hook_cwd="${public_repo}" assert_denied 'git push'

	hook_cwd="${work_repo}" assert_denied 'gh pr edit 1 -R fixture-personal/public -b moonberryfixture'
	hook_cwd="${public_repo}" assert_allowed 'gh pr edit 1 -R fixture-work/service -b moonberryfixture'
	hook_cwd="${public_repo}" assert_allowed 'gh --repo=github.com/fixture-partner/only issue create -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'gh issue create --repo=fixture-partner/other -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'gh issue create --repo=other.example/fixture-work/service -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'GH_REPO=fixture-personal/public gh issue create -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'export GH_REPO=fixture-personal/public && gh issue create -b moonberryfixture'
	hook_cwd="${public_repo}" assert_allowed 'env GH_REPO=fixture-work/service gh issue create -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'gh pr comment https://github.com/fixture-personal/public/pull/1 -b moonberryfixture'
	hook_cwd="${public_repo}" assert_denied 'gh issue edit 1 --milestone https://github.com/fixture-work/service/issues/1 -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'gh pr create -R fixture-work/service -b moonberryfixture && gh pr create -R fixture-personal/public -b moonberryfixture'
	git -C "${work_repo}" config remote.origin.gh-resolved base
	hook_cwd="${work_repo}" assert_allowed 'gh pr create -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'git remote set-url origin https://github.com/fixture-personal/service.git && gh pr create -b moonberryfixture'
	git -C "${work_repo}" config remote.origin.gh-resolved fixture-personal/public
	hook_cwd="${work_repo}" assert_denied 'gh pr create -b moonberryfixture'
	git -C "${work_repo}" remote remove public
	git -C "${work_repo}" config --unset remote.origin.gh-resolved
	hook_cwd="${work_repo}" assert_allowed 'gh pr create -b moonberryfixture'
	hook_cwd="${work_repo}" assert_denied 'GIT_DIR=../public/.git gh pr create -b moonberryfixture'

	out="$(run_hook 'git commit -m moonberryfixture')"
	if [[ "${out}" != *'仕事用'* ]] || grep -qiF moonberryfixture <<<"${out}"; then
		fail_msg 'deny reason must suggest 仕事用 without echoing the blocked term'
	else
		pass=$((pass + 1))
	fi
fi

if [[ "${fail}" -ne 0 ]]; then
	echo "FAIL: ${fail} case(s) failed, ${pass} passed" >&2
	exit 1
fi
echo "PASS: ${branch_pass} branch-name hook case(s), ${attribution_pass} PR attribution hook case(s), $((pass - branch_pass - attribution_pass)) blocked-term hook case(s)"
