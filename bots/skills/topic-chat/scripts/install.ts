import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs"
import { dirname, join, sep } from "node:path"
import { randomUUID } from "node:crypto"
import type { HookOptions, HookPlan } from "../../../scripts/link"
import { shellQuote } from "./hook"
import { defaults, record, type Json } from "./orca"
import { hosts, type Host } from "./policy"
import { atomicWrite, missing } from "./state"

const paths: Record<Host, string> = {
  claude: ".claude/settings.json",
  codex: ".codex/hooks.json",
  antigravity: ".agents/hooks.json",
}

const groupKey = "dotagents-topic-chat"

type File = { path: string; original?: string; mode: number; data: Json }
type Change = { file: File; next: Json; diff: [unknown, unknown] }

function file(home: string, name: string, optional?: false): File
function file(home: string, name: string, optional: boolean): File | undefined
function file(home: string, name: string, optional = false): File | undefined {
  const path = join(home, name)
  try {
    if (!lstatSync(dirname(path)).isDirectory()) {
      if (optional) return
      throw new Error("Refusing a non-directory or symlink: " + dirname(path))
    }
    const stat = lstatSync(path)
    if (!stat.isFile()) {
      if (optional) return
      throw new Error("Refusing a non-file or symlink: " + path)
    }
    const original = readFileSync(path, "utf8")
    return { path, original, mode: stat.mode & 0o777, data: record(JSON.parse(original.replace(/^\uFEFF/u, ""))) }
  } catch (error) {
    if (!missing(error)) throw error
    if (!optional) return { path, mode: 0o600, data: {} }
  }
}

function groupArray(value: unknown): Json[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error("Expected an array of hook groups.")
  return value.map(record)
}

function ours(handler: Json): boolean {
  return (
    typeof handler.command === "string" &&
    handler.command.includes("/topic-chat/scripts/hook.ts") &&
    handler.command.endsWith("'--dotagents-topic-chat'")
  )
}

function patchEvent(values: unknown, matcher: string | undefined, handler: Json | undefined) {
  const before = groupArray(values)
  const managed = before.flatMap(group => groupArray(group.hooks).filter(ours))
  const after: Json[] = []
  let installed = false
  for (const group of before) {
    const hooks = groupArray(group.hooks)
    if (!hooks.some(ours)) {
      after.push(group)
      continue
    }
    const kept = hooks.filter(hook => !ours(hook))
    if (handler && !installed && group.matcher === matcher) {
      kept.push(handler)
      installed = true
    }
    if (kept.length || Object.keys(group).some(key => key !== "hooks" && key !== "matcher")) {
      after.push({ ...group, hooks: kept })
    }
  }
  if (handler && !installed) after.push({ ...(matcher ? { matcher } : {}), hooks: [handler] })
  return { after, managed }
}

/** A version-free Bun path, so a mise upgrade that removes the old version does not break installed hooks. */
export function stableBun(execPath = process.execPath, exists: (path: string) => boolean = existsSync): string {
  const marker = `${sep}installs${sep}bun${sep}`
  const at = execPath.indexOf(marker)
  if (at < 0) return execPath
  const rest = execPath.slice(at + marker.length)
  const version = rest.split(sep)[0]
  if (!version || version === "latest") return execPath
  const latest = execPath.slice(0, at + marker.length) + "latest" + rest.slice(version.length)
  return exists(latest) ? latest : execPath
}

function hooksChange(home: string, host: Host, uninstall: boolean, reminder: boolean): Change | undefined {
  const current = file(home, paths[host], uninstall)
  if (!current) return
  const agy = host === "antigravity"
  const key = agy ? groupKey : "hooks"
  const original = current.data[key] === undefined ? {} : record(current.data[key])
  const group = { ...original }
  const handler = {
    type: "command",
    command: [stableBun(), join(import.meta.dir, "hook.ts"), host, home, "--dotagents-topic-chat"]
      .map(shellQuote)
      .join(" "),
    timeout: 5,
  }
  const previous: Json = {}
  const added: Json = {}
  // AGY SessionStart is flat. Claude and Codex both wrap UserPromptSubmit handlers.
  for (const [event, matcher, enabled] of [
    ["PreToolUse", agy ? "^run_command$" : "^Bash$", !uninstall],
    [agy ? "SessionStart" : "UserPromptSubmit", undefined, !uninstall && reminder],
  ] as const) {
    const flat = event === "SessionStart"
    const originalGroups = flat && group[event] !== undefined ? [{ hooks: group[event] }] : group[event]
    const next = patchEvent(originalGroups, matcher, enabled ? handler : undefined)
    if (!next.managed.length && !enabled) continue
    if (next.managed.length) previous[event] = next.managed
    if (enabled) added[event] = [handler]
    if (flat) {
      const handlers = next.after.flatMap(group => groupArray(group.hooks))
      if (handlers.length) group[event] = handlers
      else delete group[event]
    } else if (next.after.length) group[event] = next.after
    else delete group[event]
  }
  const next = { ...current.data }
  if (Object.keys(group).length) next[key] = group
  else if (Object.keys(original).length) delete next[key]
  if (JSON.stringify(next) === JSON.stringify(current.data)) return
  return { file: current, next, diff: [previous, added] }
}

function changes(home: string, options?: HookOptions): Change[] {
  const targets = options?.hosts ?? []
  if (targets.some(host => !hosts.includes(host as Host))) throw new Error("Unknown topic-chat hook host.")
  const result = hosts.flatMap(
    host => hooksChange(home, host, !targets.includes(host), !!options?.promptReminder) ?? [],
  )
  if (options) {
    const current = file(home, "topic-chat.json")
    const added = Object.fromEntries(Object.entries(defaults).filter(([key]) => !Object.hasOwn(current.data, key)))
    if (Object.keys(added).length) {
      result.unshift({ file: current, next: { ...current.data, ...added }, diff: [{}, added] })
    }
  }
  return result
}

function diff(change: Change) {
  console.log("--- " + change.file.path + " (managed entries before)")
  console.log("+++ " + change.file.path + " (managed entries after)")
  for (const [index, data] of change.diff.entries()) {
    for (const line of JSON.stringify(data, null, 2).split("\n")) console.log((index === 0 ? "-" : "+") + line)
  }
}

function apply(plan: Change[]) {
  const backup = ".topic-chat-" + new Date().toISOString().replaceAll(":", "-") + "-" + randomUUID() + ".bak"
  const applied: File[] = []
  try {
    for (const { file } of plan) {
      if (file.original !== undefined) atomicWrite(file.path + backup, file.original)
    }
    for (const { file, next } of plan) {
      mkdirSync(dirname(file.path), { recursive: true, mode: 0o700 })
      atomicWrite(file.path, JSON.stringify(next, null, 2) + "\n", file.mode)
      applied.push(file)
    }
  } catch (error) {
    const failed: string[] = []
    for (const file of applied.reverse()) {
      try {
        if (file.original === undefined) unlinkSync(file.path)
        else atomicWrite(file.path, file.original, file.mode)
      } catch {
        failed.push(file.path)
      }
    }
    if (failed.length) throw new Error("Restore " + failed.join(", ") + " from backups ending in " + backup)
    throw error
  }
  if (plan.some(change => change.file.original !== undefined)) console.log("Backups end in " + backup)
}

export function planHooks(home: string, options?: HookOptions): HookPlan {
  const plan = changes(home, options)
  return {
    changed: plan.length > 0,
    print: () => plan.forEach(diff),
    apply: () => apply(plan),
  }
}
