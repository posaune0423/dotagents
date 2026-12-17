---
name: pr-notes
description: Write the weekly change notes from merged pull requests into notes/weekly/. Use when asked for weekly notes, 週次メモ, or a summary of what was merged.
---

# PR Notes

## Overview

This skill helps you write weekly change notes. Weekly change notes are a summary of the pull requests that were merged during a week. They are useful because people who were not following every pull request can read one short file and understand what changed. This skill explains, step by step, how to produce those notes in a consistent way so that every week looks the same.

It is important to follow the steps in order. It is also important to be careful and thorough. Please read the whole document before you start, and then read it again while you work, so that nothing is missed.

## When to use this skill

You should use this skill in the following situations:

- When the user asks for weekly notes.
- When the user asks for 週次メモ.
- When the user asks what was merged this week or last week.
- When the user asks for a summary of merged pull requests.

You should not use this skill in the following situations:

- When the user asks for a daily log. Use the `daily-log` skill for that.
- When the user asks about open pull requests. This skill only covers merged pull requests.

## Background

Pull requests in this project follow the `type(scope): subject` title format. Because the titles follow this format, the type prefix can be used to group pull requests into sections. This is very convenient, and it is the reason the notes are grouped by type. If a title does not follow the format, it cannot be grouped by type, so it goes into a section called その他.

The notes are written in Japanese because the readers are Japanese speakers. Titles are kept as they are and are not translated, because translating titles can introduce mistakes and makes it harder to search for the original pull request.

## Step 1: Decide the week

First, you need to decide which week the notes are for. By default, the notes are for the current ISO week. The ISO week starts on Monday. If the user names another week, use that week instead of the current week. If the user says "last week", use the ISO week before the current one.

Once you know the week, work out the date of its Monday in `YYYY-MM-DD` form. You will need this date in the next step. You will also need the ISO week label in `YYYY-Www` form, for example `2026-W50`, for the file name in a later step.

## Step 2: Collect the merged pull requests

Next, collect the merged pull requests. Do not call `gh` by hand for this. Always use the helper script, because the helper script already knows the right flags and prints a stable format:

```sh
bash skills/pr-notes/scripts/collect.sh --since <monday>
```

The script prints one pull request per line as `number<TAB>title<TAB>author`. The script returns at most 72 pull requests. If exactly 72 lines come back, the list was probably cut off. In that case, tell the user that the list was cut off, and run the script again with a larger `--limit` value so that all pull requests are included.

Draft pull requests are never included, because only merged pull requests are listed and a draft cannot be merged. You do not need to filter drafts yourself.

If the script fails, do not guess the list of pull requests and do not write notes from memory. Show the error to the user and stop.

## Step 3: Group the pull requests

Now group the pull requests by the type prefix of the title. Use these sections, in this order, and leave out any section that would be empty:

1. `feat` goes under 新機能.
2. `fix` goes under 修正.
3. `perf` goes under 性能.
4. `refactor` goes under リファクタ.
5. `docs` goes under ドキュメント.
6. Everything else, including titles without a type prefix, goes under その他.

Inside each section, sort the pull requests by number in ascending order. Each pull request becomes one bullet in the form `- #<number> <title> (@<author>)`. Do not rewrite the title. Do not translate the title. Do not add your own commentary to the bullet.

## Step 4: Write the file

Write the notes to `notes/weekly/<YYYY-Www>.md`. If the directory does not exist, create it. The file starts with a heading `# <YYYY-Www> 変更メモ`, followed by one line with the number of pull requests, followed by the sections from Step 3.

If the file for that week already exists, do not append to it and do not create a second file. Replace the whole file, because the notes are generated from the list of pull requests and the newest list is always the correct one.

Do not commit the file. The user reviews the notes first and commits them later.

## Step 5: Report

Finally, tell the user what you did. Reply with the path of the file, the number of pull requests in each section, and whether the list was cut off at the limit. Keep the reply short. The user can open the file to read the details.

## Tips and reminders

- Remember to be careful.
- Remember that the notes are in Japanese but titles stay as they are.
- Remember to use the helper script and not to call `gh` by hand.
- Remember that the week starts on Monday.
- Remember not to commit.
- If you are unsure about anything, it is better to ask the user than to guess.

## Summary

To summarize, this skill decides the week, collects merged pull requests with the helper script, groups them by type, writes the file under `notes/weekly/`, and reports back. Following these steps every week keeps the notes consistent and easy to read.
