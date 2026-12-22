import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fixTypography } from "../../scripts/ja-typography"

const maxSize = 256 * 1024
const markdownPath = /\.(?:md|markdown)$/i

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function optedOut(dir: string) {
  for (let parent = dir; ; parent = dirname(parent)) {
    if (existsSync(join(parent, ".no-ja-typography"))) return true
    if (existsSync(join(parent, ".git")) || parent === dirname(parent)) return false
  }
}

function workspaceRoot(cwd: string) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir
    if (dir === dirname(dir)) return cwd
  }
}

function document(cwd: string, path: string) {
  const target = resolve(cwd, path)
  if (!markdownPath.test(target)) return
  let parent = dirname(target)
  while (!existsSync(parent)) parent = dirname(parent)
  const physicalParent = realpathSync(parent)
  const scopedPath = relative(workspaceRoot(realpathSync(cwd)), physicalParent)
  if (scopedPath === ".." || scopedPath.startsWith(`..${sep}`) || isAbsolute(scopedPath) || optedOut(physicalParent)) {
    return
  }
  const file = resolve(physicalParent, relative(parent, target))
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.size > maxSize)) return
  if (!stat) return { text: "", exists: false }
  const bytes = readFileSync(file)
  const text = bytes.toString("utf8")
  if (bytes.length > maxSize || text.includes("\0") || !Buffer.from(text).equals(bytes)) return
  return { text, exists: true }
}

function fixNewText(after: string, before: string, start = 0, end = after.length) {
  if (after.length > maxSize) return after
  const oldLines = new Set(before.split(/\r\n|\r|\n/))
  const editable = []
  for (const line of after.matchAll(/[^\r\n]+/g)) {
    if (oldLines.has(line[0])) continue
    const from = Math.max(line.index, start)
    const to = Math.min(line.index + line[0].length, end)
    if (from < to) editable.push({ start: from, end: to })
  }
  return fixTypography(after, editable)
}

function claudeEdit(cwd: string, tool: "Edit" | "Write", input: Record<string, unknown>) {
  if (typeof input.file_path !== "string") return
  const file = document(cwd, input.file_path)
  if (!file) return
  if (tool === "Write" && typeof input.content === "string") {
    const content = fixNewText(input.content, file.text)
    if (content !== input.content) return { ...input, content }
  }
  if (tool !== "Edit" || !file.exists || input.replace_all) return
  const { old_string: old, new_string: added } = input
  if (typeof old !== "string" || !old || typeof added !== "string") return
  const start = file.text.indexOf(old)
  if (start < 0 || file.text.indexOf(old, start + 1) >= 0) return
  const suffix = file.text.slice(start + old.length)
  const after = file.text.slice(0, start) + added + suffix
  const fixed = fixNewText(after, file.text, start, start + added.length)
  const replacement = fixed.slice(start, fixed.length - suffix.length)
  // Claude rejects edits whose old and new strings are identical.
  if (replacement !== added && replacement !== old) return { ...input, new_string: replacement }
}

function fixPatchFile(cwd: string, header: string, patch: string[]) {
  const operation = /^\*\*\* (Add|Update) File: (.+)$/.exec(header)
  if (!operation) return
  const file = document(cwd, operation[2])
  if (!file || file.text.includes("\r")) return
  const proposed: string[] = []
  const added = new Map<number, number>()
  if (operation[1] === "Add") {
    if (file.exists || !patch.every(line => line.startsWith("+"))) return
    for (const [index, line] of patch.entries()) {
      added.set(index, index)
      proposed.push(line.slice(1))
    }
  } else {
    if (!file.exists) return
    const before = file.text.split("\n")
    let prev = 0
    for (let index = 0; index < patch.length; ) {
      const marker = patch[index++]
      if (marker.startsWith("@@ ")) {
        const anchor = marker.slice(3)
        const at = before.indexOf(anchor, prev)
        if (at < 0 || before.indexOf(anchor, at + 1) >= 0) return
        proposed.push(...before.slice(prev, at + 1))
        prev = at + 1
      } else if (marker !== "@@") return
      const start = index
      while (index < patch.length && /^[ +-]/.test(patch[index])) index++
      const hunk = patch.slice(start, index)
      const atEnd = patch[index] === "*** End of File"
      if (atEnd && ++index !== patch.length) return
      const context = hunk.filter(line => !line.startsWith("+")).map(line => line.slice(1))
      if (!context.length) return
      // Apply only hunks with one exact match. Codex remains responsible for applying the patch.
      const matches = before.flatMap((_, line) =>
        line >= prev && context.every((text, offset) => text === before[line + offset]) ? [line] : [],
      )
      if (matches.length !== 1) return
      const [at] = matches
      if (atEnd && at + context.length !== before.length - Number(before.at(-1) === "")) return
      proposed.push(...before.slice(prev, at))
      for (const [offset, line] of hunk.entries()) {
        if (line.startsWith("-")) continue
        if (line.startsWith("+")) added.set(proposed.length, start + offset)
        proposed.push(line.slice(1))
      }
      prev = at + context.length
    }
    proposed.push(...before.slice(prev))
  }
  const text = proposed.join("\n")
  const editable = []
  let offset = 0
  const existing = new Set(file.text.split("\n"))
  for (const [line, value] of proposed.entries()) {
    if (added.has(line) && !existing.has(value)) editable.push({ start: offset, end: offset + value.length })
    offset += value.length + 1
  }
  if (text.length > maxSize || !editable.length) return
  const fixed = fixTypography(text, editable)
  if (fixed === text) return
  const result = fixed.split("\n")
  for (const [line, index] of added) patch[index] = "+" + result[line]
  return patch
}

function codexPatch(cwd: string, command: string) {
  const lines = command.split("\n")
  const end = lines.at(-1) === "" ? lines.length - 2 : lines.length - 1
  if (lines[0] !== "*** Begin Patch" || lines[end] !== "*** End Patch") return
  const fileHeader = /^\*\*\* (?:Add|Update|Delete) File: /
  let changed = false
  for (let index = 1; index < end; ) {
    const header = lines[index++]
    if (!fileHeader.test(header)) return
    const start = index
    while (index < end && !fileHeader.test(lines[index])) index++
    const patch = fixPatchFile(cwd, header, lines.slice(start, index))
    if (!patch) continue
    changed = true
    lines.splice(start, patch.length, ...patch)
  }
  if (changed) return lines.join("\n")
}

const gitCommit = /^git commit (?:--allow-empty )?(?:-F |--file )-$/
const prCreate =
  /^gh pr create(?: (?:--base|--head) [\w./-]+| --title (?:'[^']*'|"[^"\\$`]*")| --draft)* --body-file -$/

function bashBody(cwd: string, command: string, input: Record<string, unknown>) {
  const literal = /^(.*) << ?'([A-Za-z_][A-Za-z0-9_]*)'\n([\s\S]*\n)\2\n?$/.exec(command)
  if (!literal) return
  const [header, delimiter, body] = literal.slice(1)
  const commit = gitCommit.test(header)
  if ((!commit && !prCreate.test(header)) || body.split("\n").includes(delimiter)) return
  const fixed = fixTypography(body)
  if (fixed === body || fixed.split("\n").includes(delimiter)) return
  if (
    commit &&
    fixed.split("\n").some((line, index) => line.startsWith("#") && !body.split("\n")[index].startsWith("#"))
  ) {
    return
  }
  const bodyStart = command.indexOf("\n") + 1
  const changed = command.slice(0, bodyStart) + fixed + command.slice(bodyStart + body.length)

  // Other PreToolUse hooks see the original input. Keep it if the existing guard rejects the rewrite.
  const guard = Bun.spawnSync([process.execPath, join(import.meta.dirname, "block-protected-terms.ts")], {
    stdin: Buffer.from(JSON.stringify({ cwd, tool_input: { ...input, command: changed } })),
    stdout: "pipe",
    stderr: "ignore",
    timeout: 700,
  })
  if (guard.success && !guard.stdout.toString().trim()) return changed
}

function updatedInput(event: unknown, host: string | undefined) {
  if (!isObject(event) || event.hook_event_name !== "PreToolUse") return
  const { cwd, tool_name, tool_input } = event
  if (typeof cwd !== "string" || !isObject(tool_input) || event.tool_target_is_remote === true) return
  if (host === "claude") {
    // In auto mode an updated input without an approval can trigger a denial and a retry.
    if (!["default", "acceptEdits", "bypassPermissions"].includes(String(event.permission_mode))) return
    if (tool_name === "Write" || tool_name === "Edit") {
      if (!optedOut(realpathSync(cwd))) return claudeEdit(cwd, tool_name, tool_input)
      return
    }
  }
  const { command } = tool_input
  if (typeof command !== "string" || command.length > maxSize || optedOut(realpathSync(cwd))) return
  let fixed: string | undefined
  if (tool_name === "Bash") fixed = bashBody(cwd, command, tool_input)
  if (host === "codex" && tool_name === "apply_patch") fixed = codexPatch(cwd, command)
  if (fixed !== undefined) return { ...tool_input, command: fixed }
}

try {
  const host = Bun.argv[2]
  const event: unknown = JSON.parse(readFileSync(0, "utf8"))
  const updated = updatedInput(event, host)
  if (updated) {
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          ...(host === "codex" && { permissionDecision: "allow" }),
          updatedInput: updated,
        },
      }),
    )
  }
} catch {
  // Preserve the original tool call if the optional formatter cannot run.
}
