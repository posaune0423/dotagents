import { spawnSync } from "node:child_process"
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

export type HookOptions = { hosts: string[]; promptReminder: boolean }
export type HookPlan = { changed: boolean; print: () => void; apply: () => void }
type Skill = { name: string; hooks?: HookOptions }
type Target = { id: string; skills: Skill[] }
type Link = { path: string; target: string }
type HookAdapter = { planHooks: (home: string, options?: HookOptions) => HookPlan }

const repo = realpathSync(join(import.meta.dir, "../.."))
const skills = join(repo, "bots/skills")

function stat(path: string) {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Expected a JSON object.")
  return value as Record<string, unknown>
}

function unique<T>(items: T[], label: string) {
  if (new Set(items).size !== items.length) throw new Error("Duplicate " + label)
}

function readManifest(path: string): Target[] {
  const data = object(JSON.parse(readFileSync(path, "utf8")))
  if (data.version !== 1 || !Array.isArray(data.bots)) throw new Error("Expected version 1 and a bots array.")
  const targets = data.bots.map((entry: unknown) => {
    const { id, skills: declared } = object(entry)
    if (typeof id !== "string" || !id.trim() || !Array.isArray(declared) || !declared.length)
      throw new Error("Each bot needs an ID and a nonempty skills array.")
    const entries: Skill[] = declared.map((item: unknown) => {
      const { name, hooks } = object(item)
      if (typeof name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) throw new Error("Invalid skill name.")
      if (hooks === undefined) return { name }
      const { hosts, promptReminder = false } = object(hooks)
      if (
        !Array.isArray(hosts) ||
        !hosts.length ||
        hosts.some(host => typeof host !== "string" || !host.trim()) ||
        typeof promptReminder !== "boolean"
      )
        throw new Error("Invalid hooks for " + name)
      unique(hosts, "hook hosts for " + name)
      return { name, hooks: { hosts, promptReminder } }
    })
    unique(
      entries.map(skill => skill.name),
      "skills for " + id,
    )
    return { id, skills: entries }
  })
  unique(
    targets.map(target => target.id),
    "bot IDs",
  )
  return targets
}

function botHome(root: string, id: string) {
  const matches = readdirSync(root, { withFileTypes: true }).filter(entry => {
    if (!entry.isDirectory()) return false
    const path = join(root, entry.name, "bot.json")
    if (!stat(path)?.isFile()) return false
    try {
      return object(JSON.parse(readFileSync(path, "utf8"))).id === id
    } catch (error) {
      if (error instanceof SyntaxError) return false
      throw error
    }
  })
  if (matches.length > 1) throw new Error("Expected exactly one bot.json with ID " + id + " under " + root)
  return matches.length ? join(root, matches[0].name) : undefined
}

function requireMainCheckout() {
  const superproject = spawnSync("git", ["rev-parse", "--show-superproject-working-tree"], {
    cwd: repo,
    encoding: "utf8",
  })
  if (superproject.status === 0 && superproject.stdout.trim()) {
    throw new Error(
      "This checkout is a submodule. Run from the standalone main dotagents checkout (e.g. ~/ghq/github.com/posaune0423/dotagents).",
    )
  }
  const git = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: repo,
    encoding: "utf8",
  })
  if (git.status !== 0 || realpathSync(dirname(git.stdout.trim())) !== repo)
    throw new Error("Run from the main dotagents checkout so bot skill links survive worktree removal.")
}

function checkDirectory(path: string, uninstall: boolean) {
  const found = stat(path)
  if (!found || found.isDirectory()) return true
  if (uninstall) return false
  throw new Error("Refusing a non-directory or symlink: " + path)
}

function links(home: string, skill: Skill, uninstall: boolean): Link[] {
  const directory = join(home, "skills")
  const primary = join(directory, skill.name)
  const paths: Link[] = []
  if (checkDirectory(directory, uninstall)) paths.push({ path: primary, target: join(skills, skill.name) })
  for (const host of [".claude", ".agents"]) {
    const base = join(home, host)
    if (!checkDirectory(base, uninstall)) continue
    const discovery = join(base, "skills")
    const found = stat(discovery)
    if (found?.isSymbolicLink() && resolve(base, readlinkSync(discovery)) === directory) continue
    if (checkDirectory(discovery, uninstall)) paths.push({ path: join(discovery, skill.name), target: primary })
  }
  return paths.filter(({ path, target }) => {
    const found = stat(path)
    if (!found) return !uninstall
    const ours = found.isSymbolicLink() && readlinkSync(path) === target
    if (!ours && !uninstall) throw new Error("Refusing to replace an existing skill entry: " + path)
    return uninstall && ours
  })
}

async function prepare(home: string, skill: Skill, uninstall: boolean) {
  const source = join(skills, skill.name)
  if (realpathSync(source) !== source || !stat(join(source, "SKILL.md"))?.isFile())
    throw new Error("Expected a bot-only skill at " + source)
  const adapterPath = join(source, "scripts/install.ts")
  const hasAdapter = stat(adapterPath)?.isFile()
  if (hasAdapter && realpathSync(adapterPath) !== adapterPath)
    throw new Error("Refusing a hook adapter outside the skill: " + adapterPath)
  if (skill.hooks && !hasAdapter) throw new Error("No hook adapter for " + skill.name)
  const adapter: HookAdapter | undefined = hasAdapter ? await import(adapterPath) : undefined
  const hooks = adapter && (() => adapter.planHooks(home, uninstall ? undefined : skill.hooks))
  const linkChanges = links(home, skill, uninstall)
  return { hooks, hookPlan: hooks?.(), linkChanges }
}

function changeLink({ path, target }: Link, remove: boolean) {
  if (remove) {
    if (!stat(path)?.isSymbolicLink() || readlinkSync(path) !== target)
      throw new Error("Skill link changed during installation: " + path)
    unlinkSync(path)
  } else {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    symlinkSync(target, path)
  }
}

async function processBot(home: string, target: Target, action: string, dryRun: boolean) {
  const uninstall = action === "uninstall"
  const mutate = action !== "verify" && !dryRun
  const lock = join(home, ".dotagents-bot-skills.lock")
  if (mutate) mkdirSync(lock, { mode: 0o700 })
  try {
    // Validate every source and destination before touching this bot home.
    const plans = await Promise.all(target.skills.map(skill => prepare(home, skill, uninstall)))
    let changed = false
    for (const { linkChanges, hookPlan, hooks } of plans) {
      if (!linkChanges.length && !hookPlan?.changed) continue
      changed = true
      for (const { path, target: linkTarget } of linkChanges)
        console.log((uninstall ? "- " : "+ ") + path + " -> " + linkTarget)
      hookPlan?.print()
      if (!mutate) continue
      const applied: Link[] = []
      try {
        for (const link of linkChanges) {
          changeLink(link, uninstall)
          applied.push(link)
        }
        // Another skill may have just merged hooks into the same settings file.
        hooks?.().apply()
      } catch (error) {
        for (const link of applied.reverse()) changeLink(link, !uninstall)
        throw error
      }
    }
    if (!changed) console.log(target.id + ": No changes.")
    return changed
  } finally {
    if (mutate) rmdirSync(lock)
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      bot: { type: "string" },
      "bots-root": { type: "string" },
      manifest: { type: "string" },
      "dry-run": { type: "boolean" },
    },
  })
  const [action] = positionals
  if (positionals.length !== 1 || !["install", "verify", "uninstall"].includes(action))
    throw new Error(
      "Usage: link.ts install|verify|uninstall [--bot <id>] [--bots-root <path>] [--manifest <path>] [--dry-run]",
    )
  if (values.manifest && !values.bot) throw new Error("A local --manifest requires an explicit --bot.")
  requireMainCheckout()
  const declared = readManifest(values.manifest ?? join(repo, "bots/manifest.json"))
  const targets = values.bot === undefined ? declared : declared.filter(bot => bot.id === values.bot)
  if (values.bot !== undefined && !targets.length) throw new Error("Bot ID is not in the selected manifest.")
  if (!targets.length) {
    console.log("No bots declared in bots/manifest.json.")
    return
  }
  const root = realpathSync(values["bots-root"] ?? join(homedir(), ".orca", "bots"))
  const homes = targets.map(target => {
    const home = botHome(root, target.id)
    // An explicit --bot must exist here; a batch run skips bots that live on another account or machine.
    if (!home && values.bot !== undefined)
      throw new Error("Expected exactly one bot.json with ID " + target.id + " under " + root)
    return home
  })
  for (const [index, target] of targets.entries()) {
    const home = homes[index]
    if (!home) {
      console.log(target.id + ": skipped, no bot home under " + root + ".")
      continue
    }
    const changed = await processBot(home, target, action, values["dry-run"] ?? false)
    if (action === "verify" && changed) process.exitCode = 2
  }
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error("bot skills: " + (error as Error).message)
    process.exitCode = 2
  }
}
