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
