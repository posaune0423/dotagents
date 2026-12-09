---
name: daily-log
description: Append today's work log to logs/YYYY-MM-DD.md from the git history of the current repository. Use when asked for a daily log or 日報.
---

1. Collect today's commits: `git log --since=midnight --pretty='- %s (%h)'`.
2. Group them under `## Done`. Add `## Next` with open items the user mentions.
3. Append to `logs/$(date +%F).md`, creating the file when missing. Never rewrite earlier entries.
4. Reply with the path and the lines you added.
