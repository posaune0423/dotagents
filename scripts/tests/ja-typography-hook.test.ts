import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const cwd = mkdtempSync(join(tmpdir(), "dotagents-ja-hook-"))
const hook = fileURLToPath(new URL("../../claude/hooks/fix-ja-typography.ts", import.meta.url))
const bun = process.execPath
const file = join(cwd, "example.md")
const existing = "# 既存 API（３）\n\n既存の内容を残す。\n"
mkdirSync(join(cwd, ".git"))
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

function replay(
  tool_name: string,
  tool_input: Record<string, unknown>,
  host = "claude",
  extra: Record<string, unknown> = {},
) {
  const result = Bun.spawnSync([bun, hook, host], {
    stdin: Buffer.from(
      JSON.stringify({
        cwd,
        hook_event_name: "PreToolUse",
        permission_mode: "default",
        tool_name,
        tool_input,
        ...extra,
      }),
    ),
    env: { ...process.env, XDG_CONFIG_HOME: cwd },
  })
  expect(result.exitCode).toBe(0)
  expect(result.stderr.toString()).toBe("")
  const stdout = result.stdout.toString()
  return stdout ? JSON.parse(stdout).hookSpecificOutput : undefined
}

test("Claude Write leaves existing lines untouched and fixes only submitted Markdown prose", () => {
  writeFileSync(file, existing)
  const input = { file_path: file, content: existing + "\n追加の説明 API（３ 件）。\n" }
  expect(replay("Write", input)).toEqual({
    hookEventName: "PreToolUse",
    updatedInput: { ...input, content: existing + "\n追加の説明API(3件)。\n" },
  })
  expect(readFileSync(file, "utf8")).toBe(existing)
  const english = { file_path: file, content: "English example （５）.\r\n" }
  expect(replay("Write", english)).toBeUndefined()
  expect(replay("Write", { ...input, file_path: join(cwd, "example.ts") })).toBeUndefined()
  const oldDoc = existing.replaceAll("\n", "\r")
  writeFileSync(file, oldDoc)
  const added = { file_path: file, content: oldDoc + "日本語 API の説明。\r" }
  expect(replay("Write", added)?.updatedInput.content).toBe(oldDoc + "日本語APIの説明。\r")
})

test("Claude Edit uses the file's Markdown context and preserves its old match", () => {
  writeFileSync(file, existing)
  const input = {
    file_path: file,
    old_string: existing.trimEnd(),
    new_string: existing + "\n追加 API：４ 件。\n",
    replace_all: false,
  }
  expect(replay("Edit", input)?.updatedInput).toEqual({ ...input, new_string: existing + "\n追加API:4件。\n" })
  expect(readFileSync(file, "utf8")).toBe(existing)
  writeFileSync(file, "\x60\x60\x60text\n既存の例\n\x60\x60\x60\n")
  expect(replay("Edit", { ...input, old_string: "既存の例", new_string: "追加の例 API：４ 件。" })).toBeUndefined()
})

test("Claude Edit fixes both boundaries without touching the surrounding text", () => {
  const original = "既存 APIを使う。\n日本語APIを使う。\n"
  writeFileSync(file, original)
  const input = { file_path: file, old_string: "APIを使う。\n日本語API", new_string: "APIを使う。\n日本語 CLI " }
  expect(replay("Edit", input)?.updatedInput.new_string).toBe("APIを使う。\n日本語CLI")
  expect(readFileSync(file, "utf8")).toBe(original)
  writeFileSync(file, "日本語APIを使う。\n")
  expect(replay("Edit", { file_path: file, old_string: "API", new_string: " CLI " })?.updatedInput.new_string).toBe(
    "CLI",
  )
  expect(replay("Edit", { file_path: file, old_string: "API", new_string: " API " })).toBeUndefined()
})

test("Codex apply_patch preserves context and fixes added Markdown lines only", () => {
  writeFileSync(file, existing)
  const command = [
    "*** Begin Patch",
    "*** Update File: example.md",
    "@@",
    " # 既存 API（３）",
    " ",
    " 既存の内容を残す。",
    "+追加 API：４ 件。",
    "*** End of File",
    "*** Add File: example.ts",
    "+// 追加 API：４ 件。",
    "*** Add File: another.md",
    "+新しい説明 API：４ 件。",
    "*** End Patch",
  ].join("\n")
  const output = replay("apply_patch", { command }, "codex")
  expect(output).toEqual({
    hookEventName: "PreToolUse",
    permissionDecision: "allow",
    updatedInput: {
      command: command
        .replace("+追加 API：４ 件。", "+追加API:4件。")
        .replace("+新しい説明 API：４ 件。", "+新しい説明API:4件。"),
    },
  })
  expect(readFileSync(file, "utf8")).toBe(existing)
  expect(replay("apply_patch", { command }, "codex", { tool_target_is_remote: true })).toBeUndefined()
})

test("Codex anchored hunks retain the opening Markdown fence", () => {
  writeFileSync(file, ["\x60\x60\x60text", "anchor", "old", "\x60\x60\x60", ""].join("\n"))
  const command = [
    "*** Begin Patch",
    "*** Update File: example.md",
    "@@ anchor",
    "-old",
    "+日本語の例 API（３ 件）",
    "*** End Patch",
  ].join("\n")
  expect(replay("apply_patch", { command }, "codex")).toBeUndefined()
})

test("quoted heredoc bodies and PR titles are corrected without modifying the shell command or literal examples", () => {
  for (const header of ["git commit --file -", "gh pr create --base main --title '表記の API（３）' --body-file -"]) {
    const command = `${header} <<'BODY'\n本文の説明 API（３ 件）。\n\n> 原文 API：４\n\n\x60$HOME\x60\nBODY`
    for (const host of ["claude", "codex"]) {
      expect(replay("Bash", { command }, host)?.updatedInput.command).toBe(
        command
          .replace("表記の API（３）", "表記のAPI(3)")
          .replace("本文の説明 API（３ 件）。", "本文の説明API(3件)。"),
      )
    }
    const dynamic = command.replace("<<'BODY'", "<<BODY").replace(/ --title '[^']*'/, "")
    expect(replay("Bash", { command: dynamic })).toBeUndefined()
  }
})

test("Bash corrects message text wherever the publishing command appears", () => {
  const wrong = "表記の API（３ 件）"
  const right = "表記のAPI(3件)"
  const templates = [
    `git add -A && git commit -q -m "$(cat <<'EOF'\nTEXT\n\nCo-Authored-By: A <a@example.test>\nEOF\n)" 2>&1 | tail -1; git push`,
    `just check > /dev/null 2>&1; git commit -q -F - <<'EOF' 2>&1 | grep -v x\nTEXT\nEOF\ngit log -1`,
    `GIT_AUTHOR_NAME=A LEFTHOOK=0 git -c user.name=A commit -qam 'TEXT' -m 'TEXT'`,
    `if true; then (gh pr edit 42 --title 'TEXT' --add-label x --body 'TEXT'); fi`,
    `S=$(mktemp -d)\ncat > "$S/body.md" <<'EOF'\nTEXT\nEOF\ngh pr create --title 'fix: x' --body-file $S/body.md`,
  ]
  for (const template of templates) {
    const command = template.replaceAll("TEXT", wrong)
    const fixed = replay("Bash", { command })?.updatedInput.command
    expect(fixed).toBe(template.replaceAll("TEXT", right))
    expect(replay("Bash", { command: fixed })).toBeUndefined()
  }
  for (const command of [
    `git commit -m "${wrong} $(date)"`,
    `git commit --amend --no-edit && echo '${wrong}'`,
    `gh pr comment 42 --body '${wrong}'`,
    `cat > notes.txt <<'EOF'\ngit commit -m '${wrong}'\nEOF`,
  ]) {
    expect(replay("Bash", { command })).toBeUndefined()
  }
})

test("Bash passes a corrected copy of an external body file only when no earlier command can change it", () => {
  const source = "本文 API（３ 件）\n\n'引用'と`$HOME`。\n"
  const scratch = mkdtempSync(join(tmpdir(), "dotagents-ja-scratch-"))
  const body = join(scratch, "body file.md")
  writeFileSync(body, source)
  const inline = "--body '本文API(3件)\n\n'\\''引用'\\''と`$HOME`。\n'"
  const edit = `gh pr edit 42 --body-file '${body}'`
  try {
    for (const host of ["claude", "codex"]) {
      for (const [command, expected] of [
        [edit, `gh pr edit 42 ${inline}`],
        [`gh pr edit 42 --body-file='${body}'`, `gh pr edit 42 ${inline}`],
        [`git push 2>&1 | tail -1; ${edit}`, `git push 2>&1 | tail -1; gh pr edit 42 ${inline}`],
        [`S='${scratch}'; gh pr edit 42 -F "$S/body file.md"`, `S='${scratch}'; gh pr edit 42 ${inline}`],
        [`cd '${scratch}' && gh pr edit 42 -F 'body file.md'`, `cd '${scratch}' && gh pr edit 42 ${inline}`],
      ]) {
        const fixed = replay("Bash", { command }, host)?.updatedInput.command
        expect(fixed).toBe(expected)
        expect(replay("Bash", { command: fixed }, host)).toBeUndefined()
      }
    }
    for (const earlier of [
      `cat /dev/null > '${body}'`,
      `sed -i s/a/b/ '${body}'`,
      `python3 build.py`,
      `{ git log; } > "$OUT"`,
      `git log > "$OUT"`,
    ]) {
      expect(replay("Bash", { command: `${earlier}; ${edit}` })).toBeUndefined()
    }
    for (const command of [
      'gh pr edit 42 --body-file "$BODY_FILE"',
      `S=/tmp; for S in '${scratch}'; do gh pr edit 42 -F "$S/body file.md"; done`,
      `(cd '${scratch}'; true); gh pr edit 42 -F 'body file.md'`,
      `git commit -m x -F '${body}'`,
    ]) {
      expect(replay("Bash", { command })).toBeUndefined()
    }
    expect(readFileSync(body, "utf8")).toBe(source)
  } finally {
    rmSync(scratch, { recursive: true })
  }
})

test("Bash respects the opt-out of every repository the command enters", () => {
  const other = mkdtempSync(join(tmpdir(), "dotagents-ja-other-"))
  mkdirSync(join(other, ".git"))
  const commands = [
    `cd '${other}' && git commit -m '表記の API'`,
    `git -C '${other}' commit -m '表記の API'`,
    `git add -A; cd '${other}'; git commit -m '表記の API'`,
  ]
  try {
    for (const command of commands) {
      expect(replay("Bash", { command })?.updatedInput.command).toBe(command.replace("表記の API", "表記のAPI"))
    }
    writeFileSync(join(other, ".no-ja-typography"), "")
    for (const command of commands) expect(replay("Bash", { command })).toBeUndefined()
    expect(replay("Bash", { command: `cd "$UNKNOWN" && git commit -m '表記の API'` })).toBeUndefined()
  } finally {
    rmSync(other, { recursive: true })
  }
})

test("Bash keeps the original input if formatting would introduce a protected term", () => {
  const config = join(cwd, "dotagents")
  mkdirSync(config)
  writeFileSync(join(config, "blocked-terms"), "架空の保護名API\n")
  try {
    const command = "gh pr create --body-file - <<'BODY'\n架空の保護名 APIの説明です。\nBODY"
    expect(replay("Bash", { command }, "codex")).toBeUndefined()
  } finally {
    rmSync(config, { recursive: true })
  }
})

test("Bash delivers the corrected commit message and PR body to git and gh", () => {
  const repo = join(cwd, "shell-replay")
  mkdirSync(repo)
  const bin = join(repo, "bin")
  mkdirSync(bin)
  writeFileSync(
    join(bin, "gh"),
    '#!/bin/sh\ncase "$1 $2" in\n"pr create") [ "$3" = --body-file ] && [ "$4" = - ] && cat;;\n"pr edit") [ "$3" = 42 ] && [ "$4" = --body-file ] && cat "$5";;\n*) exit 1;;\nesac\n',
    { mode: 0o700 },
  )
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.test",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.test",
  }
  const run = (args: string[]) => {
    const result = Bun.spawnSync(args, { cwd: repo, env })
    expect(result.exitCode).toBe(0)
    return result.stdout.toString()
  }
  run(["git", "init", "--quiet", "--template="])
  const body = "本文の説明 API（３ 件）。\n"
  const expected = "本文の説明API(3件)。\n"
  writeFileSync(join(repo, "example.md"), existing)
  const commands = [
    `git add example.md && git commit -m "$(cat <<'BODY'\n${body}BODY\n)"`,
    `gh pr create --body-file - <<'BODY'\n${body}BODY`,
  ]
  for (const host of ["claude", "codex"]) {
    const commit = replay("Bash", { command: commands[0].replace("commit -m", "commit --allow-empty -m") }, host, {
      cwd: repo,
    })?.updatedInput.command
    expect(typeof commit).toBe("string")
    run(["bash", "-c", commit])
    expect(run(["git", "show", "-s", "--format=%B", "HEAD"]).trimEnd()).toBe(expected.trimEnd())
    const create = replay("Bash", { command: commands[1] }, host, { cwd: repo })?.updatedInput.command
    expect(typeof create).toBe("string")
    expect(run(["bash", "-c", create])).toBe(expected)
    const bodyPath = join(cwd, "pending.md")
    const editCommand = `set -e\nBODY_PATH='${bodyPath}'\ncat > "$BODY_PATH" <<'BODY'\n${body}BODY\ngh pr edit 42 --body-file "$BODY_PATH"`
    const edit = replay("Bash", { command: editCommand }, host, { cwd: repo })?.updatedInput.command
    expect(typeof edit).toBe("string")
    expect(run(["bash", "-c", edit])).toBe(expected)
    expect(readFileSync(join(repo, "example.md"), "utf8")).toBe(existing)
  }
})

test("opt-out, Claude auto mode and malformed input leave the call alone", () => {
  const input = { file_path: file, content: "説明を追加 API：４ 件。\n" }
  expect(replay("Write", input, "claude", { permission_mode: "auto" })).toBeUndefined()
  expect(replay("Edit", { file_path: file, new_string: input.content })).toBeUndefined()
  const marker = join(cwd, ".no-ja-typography")
  writeFileSync(marker, "")
  try {
    expect(replay("Write", input)).toBeUndefined()
    const command = "git commit -F - <<'BODY'\n説明を追加 API：４ 件。\nBODY"
    expect(replay("Bash", { command }, "codex")).toBeUndefined()
  } finally {
    rmSync(marker)
  }
})

test("file tool calls outside the active repository are left alone", () => {
  const outside = mkdtempSync(join(tmpdir(), "dotagents-ja-outside-"))
  const linked = join(cwd, "linked")
  const externalFile = join(outside, "example.md")
  const content = "日本語の例 API：４ 件。\n"
  writeFileSync(externalFile, "既存の行\n")
  symlinkSync(outside, linked, "dir")
  try {
    expect(replay("Write", { file_path: externalFile, content })).toBeUndefined()
    expect(replay("Write", { file_path: join(linked, "example.md"), content })).toBeUndefined()
    const command = `*** Begin Patch\n*** Add File: ${outside}/new.md\n+${content}*** End Patch`
    expect(replay("apply_patch", { command }, "codex")).toBeUndefined()
  } finally {
    rmSync(linked)
    rmSync(outside, { recursive: true })
  }
})
