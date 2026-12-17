import { spawnSync } from "node:child_process"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"
import process from "node:process"

const plugin = "pstack-orca"
const pluginId = `${plugin}@${plugin}`
const cachePath = ["plugins", "cache", plugin, plugin]
const versionPattern = /^\d+\.\d+\.\d+(-[A-Za-z0-9.-]+)?$/
const capabilities = {
  "poteto-mode": ["skills/poteto-mode/SKILL.md", "skills/poteto-mode/worker.md", "docs/harness/runtime.md"],
  reflect: ["skills/reflect/SKILL.md"],
  ruminate: ["skills/brainmaxxing-ruminate/SKILL.md", "vendor/lauren/brainmaxxing/.agents/skills/ruminate/SKILL.md"],
  meditate: ["skills/brainmaxxing-meditate/SKILL.md", "vendor/lauren/brainmaxxing/.agents/skills/meditate/SKILL.md"],
  "build-the-lever": ["skills/principle-build-the-lever/SKILL.md"],
  "encode-lessons-in-structure": ["skills/principle-encode-lessons-in-structure/SKILL.md"],
}

function within(root, path) {
  const rel = relative(root, path)
  return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)
}

function realWithin(root, path) {
  if (typeof path !== "string" || !isAbsolute(path)) return null
  try {
    const resolved = realpathSync(path)
    return within(realpathSync(root), resolved) ? resolved : null
  } catch {
    return null
  }
}

function pluginFile(home, path, shared) {
  return realWithin(home, path) || (shared && realWithin(shared, path))
}

function jsonWithin(root, path, shared) {
  const resolved = pluginFile(root, path, shared)
  if (!resolved) return null
  try {
    return JSON.parse(readFileSync(resolved, "utf8"))
  } catch {
    return null
  }
}

function listing(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
  if (result.error?.code === "ENOENT") return { status: "cli-unavailable" }
  if (result.status !== 0) return { status: "cli-error" }
  try {
    return { data: JSON.parse(result.stdout) }
  } catch {
    return { status: "cli-error" }
  }
}

function inspect({ home, path, version, enabled, manifest, shared, warning, trustedCache }) {
  if (typeof version !== "string" || !versionPattern.test(version)) {
    return { status: "invalid-version" }
  }
  const root = path === trustedCache ? trustedCache : pluginFile(home, path, shared)
  const metadata = root && jsonWithin(root, join(root, manifest))
  const missingCapabilities = Object.entries(capabilities)
    .filter(
      ([, files]) =>
        !root ||
        files.some(file => {
          const resolved = realWithin(root, join(root, file))
          return !resolved || !statSync(resolved, { throwIfNoEntry: false })?.isFile()
        }),
    )
    .map(([name]) => name)
  const status = !enabled
    ? "disabled"
    : warning ||
      (metadata?.name !== plugin || metadata.version !== version || missingCapabilities.length ? "incomplete" : "ready")
  return { status, version, missingCapabilities }
}

function codex() {
  const response = listing("codex", ["plugin", "list", "--marketplace", plugin, "--json"])
  if (response.status) return response
  if (!Array.isArray(response.data?.installed)) return { status: "cli-error" }
  const entries = response.data.installed.filter(row => row?.name === plugin && row.installed === true)
  if (entries.length !== 1) return { status: entries.length ? "ambiguous" : "missing" }
  const [{ version, enabled }] = entries
  const home = process.env.CODEX_HOME || join(homedir(), ".codex")
  const path = join(home, ...cachePath, typeof version === "string" ? version : "")
  return inspect({
    home,
    path,
    version,
    enabled,
    manifest: ".claude-plugin/plugin.json",
    shared: join(homedir(), ".codex", "plugins", "cache"),
  })
}

function claude() {
  const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")
  const shared = join(homedir(), ".claude", "plugins")
  const registry = jsonWithin(home, join(home, "plugins", "installed_plugins.json"), shared)
  const registered = registry?.plugins?.[pluginId]
  if (registered !== undefined && !Array.isArray(registered)) return { status: "invalid-registration" }
  const entries = registered?.filter(row => row?.scope === "user") ?? []
  if (entries.length !== 1) return { status: entries.length ? "ambiguous" : "missing" }
  const [{ installPath, version }] = entries
  if (typeof version !== "string" || !versionPattern.test(version)) return { status: "invalid-version" }
  const settings = jsonWithin(home, join(home, "settings.json"))
  const marketplace = jsonWithin(home, join(home, "plugins", "known_marketplaces.json"), shared)
  const cache = join(home, ...cachePath, version)
  const trustedCache = canonicalDirectory(cache)
  const registeredRoot = canonicalDirectory(installPath)
  const listedPath =
    registeredRoot === trustedCache
      ? trustedCache
      : registeredRoot &&
        (within(home, installPath) || within(shared, installPath)) &&
        pluginFile(home, installPath, shared)
  const warning = listedPath
    ? marketplace?.[plugin] && settings
      ? undefined
      : "missing-registration"
    : "registered-path-unverified"
  return inspect({
    home,
    shared,
    path: listedPath || trustedCache || cache,
    version,
    enabled: settings?.enabledPlugins?.[pluginId] !== false,
    manifest: ".claude-plugin/plugin.json",
    warning,
    trustedCache,
  })
}

function canonicalDirectory(path) {
  if (typeof path !== "string" || !isAbsolute(path)) return null
  try {
    const resolved = realpathSync(path)
    return statSync(resolved).isDirectory() ? resolved : null
  } catch {
    return null
  }
}

function antigravity() {
  const response = listing("agy", ["plugin", "list", "--json"])
  if (response.status) return response
  if (!Array.isArray(response.data)) return { status: "cli-error" }
  const entries = response.data.filter(row => row?.name === plugin)
  if (entries.length !== 1) return { status: entries.length ? "ambiguous" : "missing" }
  const [{ path, version, enabled }] = entries
  return inspect({ home: join(homedir(), ".gemini"), path, version, enabled, manifest: "plugin.json" })
}

export function doctor() {
  const hosts = { codex: codex(), claude: claude(), antigravity: antigravity() }
  const versions = Object.values(hosts).flatMap(host => (host.version ? [host.version] : []))
  return {
    status: Object.values(hosts).every(host => host.status === "ready") ? "ready" : "needs-attention",
    versionDrift: new Set(versions).size > 1,
    hosts,
  }
}
