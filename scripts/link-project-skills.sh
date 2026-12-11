#!/usr/bin/env bash
set -euo pipefail

valid_name() {
	[[ "$1" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]]
}

if [[ $# != 4 && $# != 6 ]] || [[ $1 != --target || $3 != --project ]] ||
	[[ $# == 6 && $5 != --existing-under ]] || ! valid_name "$4"; then
	echo 'Usage: link-project-skills.sh --target <project-root> --project <bucket> [--existing-under <parent>]' >&2
	exit 2
fi

target="$(cd -- "$2" && pwd -P)"
global_skills="$HOME/.agents/skills"
bucket="$global_skills/projects/$4/.skills"
shopt -s nullglob
manifests=("$bucket"/*/SKILL.md)
if [[ ${#manifests[@]} == 0 ]]; then
	echo "No project skills in $bucket" >&2
	exit 1
fi

for manifest in "${manifests[@]}"; do
	source="${manifest%/SKILL.md}"
	if ! valid_name "${source##*/}"; then
		echo "Invalid project skill directory: $source" >&2
		exit 1
	fi
done

link_workspace() {
	local workspace="$1"
	local top exclude relative dir resolved manifest source name destination path
	top="$(git -C "$workspace" rev-parse --show-toplevel)"
	if [[ "$(cd -- "$top" && pwd -P)" != "$workspace" ]]; then
		echo "Expected a Git checkout root: $workspace" >&2
		exit 1
	fi
	exclude="$(git -C "$workspace" rev-parse --path-format=absolute --git-path info/exclude)"

	for relative in .agents .agents/skills .claude .claude/skills; do
		dir="$workspace/$relative"
		if [[ -e "$dir" || -L "$dir" ]]; then
			resolved="$(cd -- "$dir" && pwd -P)"
			if [[ "$resolved" != "$workspace/"* ]]; then
				echo "Skill directory must stay inside the project: $dir" >&2
				exit 1
			fi
		fi
	done

	for relative in .agents/skills .claude/skills; do
		mkdir -p -- "$workspace/$relative"
		dir="$(cd -- "$workspace/$relative" && pwd -P)"
		for manifest in "${manifests[@]}"; do
			source="${manifest%/SKILL.md}"
			name="${source##*/}"
			destination="$dir/$name"
			path="${destination#"$workspace/"}"
			if git -C "$workspace" ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then
				continue
			fi
			if [[ -e "$destination" || -L "$destination" ]]; then
				[[ -L "$destination" ]] || continue
				case "$(readlink "$destination")" in
				"$source" | "$global_skills/$name") ;;
				*) continue ;;
				esac
			fi
			if ! git -C "$workspace" check-ignore -q -- "$path"; then
				mkdir -p -- "$(dirname -- "$exclude")"
				printf '\n/%s\n' "$path" >>"$exclude"
			fi
			if ! git -C "$workspace" check-ignore -q -- "$path"; then
				echo "Could not exclude project skill from Git: $path" >&2
				exit 1
			fi
			if [[ ! -L "$destination" || "$(readlink "$destination")" != "$source" ]]; then
				ln -sfn -- "$source" "$destination"
			fi
		done
	done
}

if [[ $# == 4 ]]; then
	link_workspace "$target"
else
	parent="$(cd -- "${6:?Expected a parent directory}" && pwd -P)"
	git -C "$target" worktree list --porcelain -z | {
		processed=0
		while IFS= read -r -d '' field; do
			case "$field" in
			"worktree $parent/"*)
				workspace="${field#worktree }"
				if [[ -d "$workspace" ]]; then
					link_workspace "$(cd -- "$workspace" && pwd -P)"
					printf 'Processed worktree: %s\n' "$workspace"
					processed=$((processed + 1))
				fi
				;;
			esac
		done
		if [[ $processed == 0 ]]; then
			echo "No registered worktrees found under $parent" >&2
			exit 1
		fi
	}
fi
