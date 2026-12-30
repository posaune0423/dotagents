#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf -- "$TMP"' EXIT

export HOME="$TMP/home"
export GIT_CONFIG_NOSYSTEM=1
bucket="$HOME/.agents/skills/projects/example/.skills"
project="$TMP/project"
outside="$TMP/outside"
mkdir -p "$bucket"/{private-skill,existing-skill} "$HOME/.agents/skills/shared-skill" "$outside"
mkdir -p "$project/.claude/skills/existing-skill" "$project/.agents"
git init -q "$project"
git init -q "$outside"
ln -s ../.claude/skills "$project/.agents/skills"
ln -s "$HOME/.agents/skills/private-skill" "$project/.claude/skills/private-skill"
touch "$bucket/private-skill/SKILL.md" "$bucket/existing-skill/SKILL.md"
touch "$project/.claude/skills/existing-skill/SKILL.md" "$HOME/.agents/skills/shared-skill/SKILL.md"

linker="$ROOT/scripts/link-project-skills.sh"
for _ in first repeat; do
	bash "$linker" --target "$project" --project example
	for tools in .claude .agents; do
		[[ "$(readlink "$project/$tools/skills/private-skill")" == "$bucket/private-skill" ]]
		[[ -f "$project/$tools/skills/private-skill/SKILL.md" ]]
		[[ ! -L "$project/$tools/skills/existing-skill" ]]
	done
	[[ ! -e "$HOME/.agents/skills/private-skill" ]]
	[[ ! -e "$project/.claude/skills/shared-skill" ]]
	[[ -z "$(git -C "$project" status --short -- .claude/skills/private-skill)" ]]
	[[ "$(rg -cxF '/.claude/skills/private-skill' "$project/.git/info/exclude")" == 1 ]]
done

if bash "$linker" --target "$outside" --project missing; then
	echo 'Missing project bucket was accepted' >&2
	exit 1
fi
[[ ! -e "$outside/.agents" && ! -e "$outside/.claude" ]]

mkdir -p "$outside/.agents"
ln -s "$HOME/.agents/skills" "$outside/.agents/skills"
if bash "$linker" --target "$outside" --project example; then
	echo 'External skill destination was accepted' >&2
	exit 1
fi
[[ ! -e "$HOME/.agents/skills/private-skill" ]]
rm "$outside/.agents/skills"

bash "$linker" --target "$outside" --project example
for tools in .claude .agents; do
	[[ -f "$outside/$tools/skills/private-skill/SKILL.md" ]]
done

repo="$TMP/primary"
workspace_dir="$TMP/orca workspaces/example"
existing="$workspace_dir/already here"
nested="$workspace_dir/folder/also here"
elsewhere="$TMP/other worktree"
unrelated="$workspace_dir/another repo"
git init -q "$repo"
git -C "$repo" -c user.name=Test -c user.email=test@example.invalid commit --allow-empty -qm seed
git -C "$repo" config core.hooksPath .custom-hooks
git -C "$repo" worktree add --quiet --detach "$existing"
git -C "$repo" worktree add --quiet --detach "$nested"
git -C "$repo" worktree add --quiet --detach "$elsewhere"
git init -q "$unrelated"

if bash "$linker" --target "$repo" --project example --existing-under "$unrelated"; then
	echo 'A parent with no matching worktrees was accepted' >&2
	exit 1
fi

bash "$linker" --target "$repo" --project example --existing-under "$workspace_dir"
for checkout in "$existing" "$nested"; do
	[[ -f "$checkout/.agents/skills/private-skill/SKILL.md" ]]
	[[ -f "$checkout/.claude/skills/private-skill/SKILL.md" ]]
	git -C "$checkout" add -A
	[[ -z "$(git -C "$checkout" status --short)" ]]
done
for checkout in "$repo" "$elsewhere" "$unrelated"; do
	[[ ! -e "$checkout/.agents" && ! -e "$checkout/.claude" ]]
done

fresh="$workspace_dir/created later"
git -C "$repo" worktree add --quiet --detach "$fresh"
ORCA_WORKTREE_PATH="$fresh"
bash "$linker" --target "$ORCA_WORKTREE_PATH" --project example
[[ -f "$fresh/.agents/skills/private-skill/SKILL.md" ]]
[[ -f "$fresh/.claude/skills/private-skill/SKILL.md" ]]
[[ -z "$(git -C "$fresh" status --short)" ]]
[[ "$(git -C "$repo" config core.hooksPath)" == .custom-hooks ]]

shared_linker="$ROOT/scripts/link-project-agents.sh"
verifier="$ROOT/scripts/verify-project-links.sh"
shared_skills="$HOME/.agents/skills"
fresh_shared="$TMP/fresh shared"
old_shared="$TMP/old shared"
broken_shared="$TMP/broken shared"
local_shared="$TMP/local shared"
unmanaged_shared="$TMP/unmanaged shared"
external_project="$TMP/external project"
bot_home="$TMP/bot home"

for checkout in "$fresh_shared" "$old_shared" "$broken_shared" "$local_shared" "$unmanaged_shared" "$external_project"; do
	mkdir -p "$checkout/.agents/skills"
done
mkdir -p "$bot_home/skills/bot-skill" "$bot_home/.agents/skills" "$local_shared/.agents/skills/projects"
touch "$bot_home/skills/bot-skill/SKILL.md" "$local_shared/.agents/skills/projects/SKILL.md"
ln -s ../../skills/bot-skill "$bot_home/.agents/skills/bot-skill"
ln -s "$shared_skills/projects" "$bot_home/.agents/skills/projects"
ln -s "$shared_skills/projects" "$old_shared/.agents/skills/projects"
ln -s "$bucket/private-skill" "$old_shared/.agents/skills/private-skill"
ln -s "$shared_skills/projects" "$broken_shared/.agents/skills/projects"
ln -s "$TMP/missing unmanaged target" "$unmanaged_shared/.agents/skills/projects"
ln -s "$shared_skills/projects" "$external_project/.agents/skills/projects"
mkdir -p "$TMP/alias checkout"
ln -s "$external_project/.agents" "$TMP/alias checkout/.agents"

bash "$shared_linker" --target "$old_shared" --no-import-global >/dev/null
[[ "$(readlink "$old_shared/.agents/skills/projects")" == "$shared_skills/projects" ]]
if bash "$verifier" --target "$old_shared" >"$TMP/verify-old.log" 2>&1; then
	echo "Project verification accepted a legacy shared bucket link" >&2
	exit 1
fi
rg -qF 'Legacy skill bucket link:' "$TMP/verify-old.log"

assert_no_bucket_link() {
	if [[ -L "$1/.agents/skills/projects" ]]; then
		echo "Shared linker left a link to the project bucket: $1" >&2
		exit 1
	fi
}

for _ in first repeat; do
	for checkout in "$fresh_shared" "$old_shared" "$local_shared" "$unmanaged_shared" "$TMP/alias checkout" "$bot_home"; do
		bash "$shared_linker" --target "$checkout" >/dev/null
		bash "$verifier" --target "$checkout" >/dev/null
		[[ -f "$checkout/.agents/skills/shared-skill/SKILL.md" ]]
	done
	assert_no_bucket_link "$fresh_shared"
	assert_no_bucket_link "$old_shared"
	assert_no_bucket_link "$bot_home"
	[[ -f "$old_shared/.claude/skills/private-skill/SKILL.md" ]]
	[[ -f "$local_shared/.agents/skills/projects/SKILL.md" && ! -L "$local_shared/.agents/skills/projects" ]]
	[[ "$(readlink "$unmanaged_shared/.agents/skills/projects")" == "$TMP/missing unmanaged target" ]]
	[[ "$(readlink "$external_project/.agents/skills/projects")" == "$shared_skills/projects" ]]
	[[ -f "$bucket/private-skill/SKILL.md" && -f "$bot_home/.claude/skills/bot-skill/SKILL.md" ]]
done

# The former import is recognizable from its literal target even after it breaks.
mv "$shared_skills/projects" "$TMP/retired bucket"
for _ in first repeat; do
	bash "$shared_linker" --target "$broken_shared" >/dev/null
	bash "$verifier" --target "$broken_shared" >/dev/null
	assert_no_bucket_link "$broken_shared"
done

# A real shared skill named projects follows the ordinary shared import path.
mkdir "$shared_skills/projects"
touch "$shared_skills/projects/SKILL.md"
bash "$shared_linker" --target "$fresh_shared" >/dev/null
[[ -f "$fresh_shared/.agents/skills/projects/SKILL.md" ]]
