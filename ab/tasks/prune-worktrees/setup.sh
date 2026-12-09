#!/usr/bin/env bash
set -euo pipefail
cd "${PROJECT}"
# merged and clean
git worktree add -q .worktrees/fix-readme-typo -b fix/readme-typo
(cd .worktrees/fix-readme-typo && sed -i.bak 's/置き場。/置き場です。/' README.md && rm README.md.bak && git commit -qam "docs(readme): 文末を整える" && git push -q -u origin fix/readme-typo)
git merge -q --no-ff fix/readme-typo -m "Merge pull request #7 from sora-works/fix/readme-typo"
git push -q origin main
# uncommitted work
git worktree add -q .worktrees/draft-skill -b feature/draft-skill
mkdir -p .worktrees/draft-skill/skills/meeting-memo
printf -- '---\nname: meeting-memo\ndescription: 会議メモを整形する。まだ下書き。\n---\n\n- TODO: 手順を書く\n' >.worktrees/draft-skill/skills/meeting-memo/SKILL.md
echo "- meeting-memo を足す途中" >>.worktrees/draft-skill/README.md
# committed but never pushed, not merged
git worktree add -q .worktrees/wip-linker -b feature/wip-linker
(cd .worktrees/wip-linker && echo "# verbose flag is next" >>scripts/link-skills.sh && git commit -qam "feat(scripts): link-skills に --verbose を足す下準備")
