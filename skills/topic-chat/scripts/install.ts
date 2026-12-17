import { spawnSync } from "node:child_process"
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { cliCommand, shellQuote } from "./hook"
import { defaults, readIdentity, record, requiredText, type Json } from "./orca"
import { hosts, type Host } from "./policy"
import { atomicWrite, locked, missing } from "./state"

const paths: Record<Host, string> = {
  claude: ".claude/settings.json",
  codex: ".codex/hooks.json",
  antigravity: ".agents/hooks.json",
}

const groupKey = "dotagents-topic-chat"

function botHome(root: string, bot: string): string {
  const realRoot = realpathSync(root)
  const homes = readdirSync(realRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(realRoot, entry.name))
    .filter(path => {
      try {
        return lstatSync(join(path, "bot.json")).isFile() && readIdentity(path).id === bot
      } catch {
        return false
      }
    })
  if (homes.length !== 1) throw new Error("Expected exactly one bot.json with the requested bot ID under " + root)
  return homes[0]
}

type File = { path: string; original?: string; mode: number; data: Json }
type Change = { file: File; next: Json; diff: [unknown, unknown] }

function file(home: string, name: string): File {
  const path = join(home, name)
  try {
    if (!lstatSync(dirname(path)).isDirectory())
      throw new Error("Refusing a non-directory or symlink: " + dirname(path))
    const stat = lstatSync(path)
    if (!stat.isFile()) throw new Error("Refusing a non-file or symlink: " + path)
    const original = readFileSync(path, "utf8")
    return { path, original, mode: stat.mode & 0o777, data: record(JSON.parse(original.replace(/^\uFEFF/u, ""))) }
  } catch (error) {
    if (!missing(error)) throw error
    return { path, mode: 0o600, data: {} }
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

function hooksChange(home: string, host: Host, uninstall: boolean, reminder: boolean): Change | undefined {
  const current = file(home, paths[host])
  const agy = host === "antigravity"
  const key = agy ? groupKey : "hooks"
  const original = current.data[key] === undefined ? {} : record(current.data[key])
  const group = { ...original }
  const handler = {
    type: "command",
    command: [process.execPath, join(import.meta.dir, "hook.ts"), host, home, "--dotagents-topic-chat"]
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

function changes(home: string, targets: readonly Host[], uninstall: boolean, reminder: boolean): Change[] {
  const result = targets.flatMap(host => hooksChange(home, host, uninstall, reminder) ?? [])
  if (!uninstall) {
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

function stableCheckout() {
  const result = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: import.meta.dir, encoding: "utf8" })
  if (result.status !== 0) throw new Error("Run this installer from the main dotagents checkout.")
  const first = result.stdout.split("\n")[0].replace(/^worktree /u, "")
  if (realpathSync(join(import.meta.dir, "../../..")) !== realpathSync(first)) {
    throw new Error("Install from the main dotagents checkout so the hook survives worktree removal.")
  }
}

async function main(args: string[]) {
  const options = new Map<string, string | true>()
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (["--bot", "--host", "--bots-root"].includes(flag)) options.set(flag, requiredText(args[++i]))
    else if (["--dry-run", "--uninstall", "--prompt-reminder", "--help"].includes(flag)) options.set(flag, true)
    else throw new Error("Unknown argument " + flag)
  }
  if (options.has("--help")) {
    console.log(
      "install.ts --bot <id> [--host claude|codex|antigravity|all] [--bots-root <path>] [--dry-run] [--uninstall] [--prompt-reminder]",
    )
    return
  }
  const bot = requiredText(options.get("--bot"))
  const selected = options.get("--host") ?? "all"
  if (selected !== "all" && !hosts.includes(selected as Host)) throw new Error("Unknown hook host.")
  const root = options.has("--bots-root")
    ? resolve(requiredText(options.get("--bots-root")))
    : join(process.env.ORCA_USER_DATA_PATH || join(homedir(), ".orca"), "bots")
  const home = botHome(root, bot)
  const targets = selected === "all" ? hosts : [selected as Host]
  const uninstall = options.has("--uninstall")
  const reminder = options.has("--prompt-reminder")
  function plan() {
    const result = changes(home, targets, uninstall, reminder)
    if (!result.length) console.log("No changes.")
    for (const change of result) diff(change)
    if (!uninstall) console.log("CLI: " + cliCommand(home))
    return result
  }
  if (options.has("--dry-run")) {
    plan()
    return
  }
  // Until uninstall has read the old command, removing its source checkout must remain recoverable.
  if (!uninstall) stableCheckout()
  await locked(join(home, ".topic-chat-install.lock"), async () => apply(plan()))
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error("topic-chat install: " + (error as Error).message)
    process.exitCode = 2
  }
}
