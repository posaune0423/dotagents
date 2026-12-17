Transform the given `git log` output into a daily report in English using a Markdown table that includes only commits authored by the current user, formatted for copy-pasting into a spreadsheet.

## Input

```bash
git log --since="7 days ago" --author="$(git config user.name)" --date=iso --pretty=format:"%ad|%s"
```

## Rules

- Include only commits by the current Git user (`--author="$(git config user.name)"`).
- Group commits by date (`YYYY/MM/DD`), sorted oldest to newest, with the weekday in parentheses (`Mon`–`Sun`).
- Rewrite commit messages into concise natural English summaries: drop Conventional Commits prefixes (`feat:`, `fix:`, `chore:`, `refactor:`) and phrase naturally (e.g. `fix: handle null values` -> `Fixed null value handling`).
- Keep one row per day: column 1 has `**YYYY/MM/DD (Day)**`, and column 2 lists tasks prefixed with `・` separated by `<br>` (so each day stays a single Markdown table row and pastes into one spreadsheet cell).
- Omit commit hashes, timestamps, and author names.
- Output only the Markdown table with no surrounding commentary.

## Example

Input:

```text
2025-09-28 13:22:15 +0900|feat: add API endpoint for user stats
2025-09-28 18:44:01 +0900|fix: handle null values in user stats
2025-09-29 09:10:45 +0900|refactor: optimize database query
2025-09-30 14:03:10 +0900|chore: update dependencies
2025-10-01 11:54:20 +0900|feat: implement dashboard layout
```

Output:

```markdown
| 📅 Date              | Tasks                                                                        |
| :------------------- | :--------------------------------------------------------------------------- |
| **2025/09/28 (Sun)** | ・Added user stats API endpoint<br>・Fixed null value handling in user stats |
| **2025/09/29 (Mon)** | ・Optimized database query                                                   |
| **2025/09/30 (Tue)** | ・Updated dependencies                                                       |
| **2025/10/01 (Wed)** | ・Implemented dashboard layout                                               |
```
