#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf -- "$TMP"' EXIT

export HOME="$TMP/home"
bucket="$HOME/.agents/skills/projects/example/.skills"
project="$TMP/project"
outside="$TMP/outside"
mkdir -p "$bucket"/{private-skill,existing-skill} "$HOME/.agents/skills/shared-skill" "$outside"
mkdir -p "$project/.claude/skills/existing-skill" "$project/.agents"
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
