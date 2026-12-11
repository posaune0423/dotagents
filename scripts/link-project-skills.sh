#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 4 || $1 != --target || $3 != --project || ! $4 =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]]; then
	echo 'Usage: link-project-skills.sh --target <project-root> --project <bucket>' >&2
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

for relative in .agents .agents/skills .claude .claude/skills; do
	dir="$target/$relative"
	if [[ -e "$dir" || -L "$dir" ]]; then
		resolved="$(cd -- "$dir" && pwd -P)"
		if [[ "$resolved" != "$target/"* ]]; then
			echo "Skill directory must stay inside the project: $dir" >&2
			exit 1
		fi
	fi
done

for relative in .agents/skills .claude/skills; do
	dir="$target/$relative"
	mkdir -p -- "$dir"
	for manifest in "${manifests[@]}"; do
		source="${manifest%/SKILL.md}"
		name="${source##*/}"
		destination="$dir/$name"
		if [[ -L "$destination" && "$(readlink "$destination")" == "$global_skills/$name" ]]; then
			ln -sfn -- "$source" "$destination"
		elif [[ ! -e "$destination" && ! -L "$destination" ]]; then
			ln -s -- "$source" "$destination"
		fi
	done
done
