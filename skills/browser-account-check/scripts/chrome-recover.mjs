#!/usr/bin/env node
// Recover from Claude in Chrome connection failures.
//   --hook                      Claude Code PostToolUse / PostToolUseFailure hook (JSON on stdin)
//   --error <text> [--url <u>]  Same diagnosis from a terminal or another harness
//   --remember <pin> <deviceId> Record the browser the owner confirmed for a pin
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { listBrowsers, sessionAccount } from "./inventory.mjs"
import { loadPins, pinForDevice, pinForUrl, pinsPath, rememberPin, resolvePin } from "./pins.mjs"

const SELF = fileURLToPath(import.meta.url)
const TOOL_PREFIX = "mcp__claude-in-chrome__"
const CACHE_MS = 60_000

export function classify(text) {
  if (/No connected browser has deviceId/.test(text)) return "stale-device"
  if (/Multiple Chrome browsers are connected to this account and none has been selected/.test(text))
    return "unselected"
  if (/Claude in Chrome is not connected|Browser extension is not connected/.test(text)) return "not-connected"
  if (/did not respond (in time|within)|offline or asleep/.test(text)) return "unresponsive"
  return null
}

function flatten(value) {
  if (typeof value === "string") return value
  if (Array.isArray(value)) return value.map(flatten).join("\n")
  if (value && typeof value === "object") return typeof value.text === "string" ? value.text : JSON.stringify(value)
  return ""
}

const env = process.env
const waitMs = Number(env.CHROME_RECOVER_WAIT_MS ?? 20_000)
const platform = env.CHROME_RECOVER_FORCE_PLATFORM || process.platform
const describe = browsers => browsers.map(b => `"${b.name}" (deviceId ${b.deviceId})`).join(", ")
const orgLabel = account => account?.orgName || account?.orgId || "unknown account"
const rememberHint = (key, deviceId = "<deviceId>") => `node "${SELF}" --remember ${key} ${deviceId}`

// Launch Chrome without bringing it to the front; an extension in a closed browser never connects.
function ensureChrome() {
  if (platform !== "darwin") return "unknown"
  if (spawnSync("pgrep", ["-x", "Google Chrome"]).status === 0) return "running"
  spawnSync("open", ["-g", "-a", "Google Chrome"])
  return "launched"
}

async function waitForBrowsers() {
  const started = Date.now()
  for (;;) {
    const inventory = await listBrowsers(env)
    if (inventory.status === "connected" || Date.now() - started >= waitMs) return inventory
    await sleep(2000)
  }
}

function otherAccounts() {
  const root = env.CLAUDE_PROFILES_ROOT || join(homedir(), "Library", "Application Support", "orca", "claude-profiles")
  if (!existsSync(root)) return []
  const real = path => {
    try {
      return realpathSync(path)
    } catch {
      return path
    }
  }
  const current = real(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"))
  return readdirSync(root)
    .map(id => join(root, id, "home"))
    .filter(dir => existsSync(dir) && real(dir) !== current)
    .slice(0, 6)
}

async function probeOtherAccounts() {
  const results = await Promise.all(
    otherAccounts().map(async dir => {
      const scoped = { ...env, CLAUDE_CONFIG_DIR: dir }
      const inventory = await listBrowsers(scoped)
      return inventory.status === "connected"
        ? { dir, account: sessionAccount(scoped), browsers: inventory.browsers }
        : null
    }),
  )
  return results.filter(Boolean)
}

function chromeNote(chrome) {
  return chrome === "launched" ? " Chrome was not running, so it was started in the background." : ""
}

// Device ids that other Claude accounts on this machine can see, probed only when a pin is not live here.
async function browsersElsewhere(map, key, inventory) {
  const deviceId = map.profiles[key]?.deviceId
  if (!deviceId || inventory.browsers.some(b => b.deviceId === deviceId)) return new Map()
  const elsewhere = new Map()
  for (const other of await probeOtherAccounts()) {
    for (const browser of other.browsers) elsewhere.set(browser.deviceId, other)
  }
  return elsewhere
}

// Pick the owner's pin for this call, repairing a stale device id when that is unambiguous.
async function pinAdvice({ key, inventory, account, file, map, why }) {
  const elsewhere = await browsersElsewhere(map, key, inventory)
  const resolved = resolvePin(map, key, inventory.browsers, account?.orgId, elsewhere)
  if (resolved.status === "other-account") {
    const owner = resolved.where.account ? orgLabel(resolved.where.account) : `org ${resolved.where.orgId}`
    const dir = resolved.where.dir ? ` (CLAUDE_CONFIG_DIR=${resolved.where.dir})` : ""
    return `Owner pin '${key}'${why} points to a browser connected to another Claude account: ${owner}${dir}. This session's account (${orgLabel(account)}) cannot drive it, and no other browser may stand in for it. Tell the user to run this task from an Orca workspace that uses ${owner}, or to sign that Chrome profile's Claude extension into ${orgLabel(account)}.`
  }
  if (resolved.status === "live") {
    return `Owner pin '${key}'${why} is the owner's confirmed choice: call select_browser with deviceId ${resolved.deviceId} instead of asking, then retry.`
  }
  if (resolved.status === "org-mismatch") {
    return `Owner pin '${key}'${why} was confirmed under Claude org ${map.profiles[key].orgId}, but its deviceId ${resolved.deviceId} is now connected to this session's account (${orgLabel(account)}). The extension account behind it is not verified, so do not select it. Tell the user to run this task from an Orca workspace that uses that org, or, if they signed this Chrome profile's Claude extension into ${orgLabel(account)} on purpose, to confirm it; then record it: ${rememberHint(key, resolved.deviceId)}`
  }
  if (resolved.status === "unknown-session-org") {
    return `Owner pin '${key}'${why} cannot be checked: this session's Claude org could not be read, so the account behind any connected browser is not verified. Do not select a browser for this pin. Check \`claude auth status\` in this environment first.`
  }
  if (resolved.status === "unconfirmed") {
    return `Owner pin '${key}'${why} has a connected deviceId ${resolved.deviceId} but records no Claude org, so the account it was confirmed under is unknown. Ask the user once with AskUserQuestion whether ${describe(inventory.browsers.filter(b => b.deviceId === resolved.deviceId))} is still '${key}'. After a yes, call select_browser with it and record the confirmation: ${rememberHint(key, resolved.deviceId)}`
  }
  if (resolved.status === "repaired") {
    const browser = inventory.browsers.find(b => b.deviceId === resolved.deviceId)
    const old = map.profiles[key].deviceId
    rememberPin(file, map, key, browser, account?.orgId)
    return `Owner pin '${key}'${why} pointed to deviceId ${old}, which is no longer connected (the extension re-registered). The only matching browser now is ${describe([browser])}; ${file} was updated. Call select_browser with deviceId ${browser.deviceId} without asking, then retry.`
  }
  if (resolved.status === "ambiguous") {
    return `Owner pin '${key}'${why} is stale and cannot be matched automatically. Ask the user once with AskUserQuestion which browser is '${key}' (options: ${describe(resolved.candidates)}), call select_browser with the answer, then record it so this is automatic next time: ${rememberHint(key)}`
  }
  return null
}

async function diagnose(kind, input) {
  const file = pinsPath(env)
  const map = loadPins(file)
  const account = sessionAccount(env)

  if (kind === "not-connected" || kind === "unresponsive") {
    const chrome = ensureChrome()
    if (kind === "unresponsive" && chrome !== "launched") {
      return "Claude in Chrome recovery: the extension is connected but did not answer in time. Retry once with tabs_context_mcp. If it times out again, ask the user to open the Claude side panel in Chrome and approve any pending permission prompt; do not keep retrying."
    }
    const inventory = await waitForBrowsers()
    if (inventory.status === "connected") {
      const extra =
        inventory.browsers.length > 1 && input.url
          ? await pinAdviceForUrl(input.url, inventory, account, file, map)
          : ""
      return `Claude in Chrome recovery:${chromeNote(chrome)} This account (${orgLabel(account)}) now sees ${describe(inventory.browsers)}. Retry the same browser tool call now.${extra ? ` ${extra}` : ""}`
    }
    const others = await probeOtherAccounts()
    if (others.length) {
      const where = others
        .map(o => `${orgLabel(o.account)} (CLAUDE_CONFIG_DIR=${o.dir}) sees ${describe(o.browsers)}`)
        .join("; ")
      return `Claude in Chrome recovery:${chromeNote(chrome)} this session's Claude account (${orgLabel(account)}) sees no connected browser, but another Claude account on this machine does: ${where}. The extension is signed in to that account, so retrying here will not help. Tell the user to either sign the Claude extension in that Chrome profile into ${orgLabel(account)}, or run this task from an Orca workspace that uses the other account.`
    }
    const state =
      inventory.status === "unavailable"
        ? `the inventory check failed at ${inventory.stage}`
        : "no Claude account on this machine sees a connected browser"
    return `Claude in Chrome recovery:${chromeNote(chrome)} ${state}. Retry once in a few seconds. If it still fails, ask the user to open the Claude side panel in Chrome and sign in with ${orgLabel(account)}.`
  }

  const inventory = await listBrowsers(env)
  if (inventory.status !== "connected") {
    return `Claude in Chrome recovery: this account (${orgLabel(account)}) currently sees no connected browser (${inventory.status}). Retry once; if it persists, ask the user to open the Claude side panel in Chrome.`
  }

  if (kind === "stale-device") {
    const stale = input.text.match(/deviceId "([^"]+)"/)?.[1] ?? input.deviceId
    const key = stale && pinForDevice(map, stale)
    if (key) return `Claude in Chrome recovery: ${await pinAdvice({ key, inventory, account, file, map, why: "" })}`
    const byUrl = input.url ? await pinAdviceForUrl(input.url, inventory, account, file, map) : ""
    return `Claude in Chrome recovery: deviceId ${stale} is no longer connected (extension instances get a new id when they reconnect). Connected now: ${describe(inventory.browsers)}. ${byUrl || "Ask the user which one to use, then record it for the pin with " + rememberHint("<pin>")}`
  }

  // unselected
  const advice = await pinAdviceForUrl(input.url, inventory, account, file, map)
  return `Claude in Chrome recovery: ${advice || `no owner pin covers this target. Ask the user as the tool says, then record the answer with ${rememberHint("<pin>")} and add the site to that pin's hosts in ${file}.`}`
}

async function pinAdviceForUrl(url, inventory, account, file, map) {
  const key = url ? pinForUrl(map, url) : map.default
  if (!key || !map.profiles[key]) return ""
  let host = ""
  try {
    host = url ? ` for ${new URL(url).hostname}` : " (default)"
  } catch {
    host = ""
  }
  return (await pinAdvice({ key, inventory, account, file, map, why: host })) ?? ""
}

function cachedDiagnosis(sessionId, kind) {
  const dir = env.CHROME_RECOVER_STATE_DIR || join(tmpdir(), "claude-chrome-recover")
  const file = join(dir, `${String(sessionId).replace(/[^\w-]/g, "_")}-${kind}.json`)
  return {
    read() {
      try {
        const cached = JSON.parse(readFileSync(file, "utf8"))
        return Date.now() - cached.at < CACHE_MS ? cached.context : null
      } catch {
        return null
      }
    },
    write(context) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, JSON.stringify({ at: Date.now(), context }))
    },
  }
}

async function hook() {
  const payload = JSON.parse(readFileSync(0, "utf8"))
  if (!String(payload.tool_name ?? "").startsWith(TOOL_PREFIX)) return
  const text =
    payload.hook_event_name === "PostToolUseFailure" ? flatten(payload.error) : flatten(payload.tool_response)
  const kind = classify(text)
  if (!kind) return
  const input = { text, url: payload.tool_input?.url, deviceId: payload.tool_input?.deviceId }
  // Connection probes are slow; one diagnosis per minute per session is enough while Claude retries.
  const cache = kind === "not-connected" || kind === "unresponsive" ? cachedDiagnosis(payload.session_id, kind) : null
  const context = cache?.read() ?? (await diagnose(kind, input))
  cache?.write(context)
  console.log(
    JSON.stringify({ hookSpecificOutput: { hookEventName: payload.hook_event_name, additionalContext: context } }),
  )
}

async function remember(key, deviceId) {
  const inventory = await listBrowsers(env)
  const browser = inventory.browsers?.find(b => b.deviceId === deviceId)
  if (!browser) {
    console.error(`chrome-recover: deviceId ${deviceId} is not connected to this Claude account`)
    process.exitCode = 1
    return
  }
  const file = pinsPath(env)
  rememberPin(file, loadPins(file), key, browser, sessionAccount(env)?.orgId)
  console.log(JSON.stringify({ pin: key, deviceId, file }))
}

const args = process.argv.slice(2)
const option = name => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
try {
  if (args[0] === "--hook") await hook()
  else if (args[0] === "--remember" && args[1] && args[2]) await remember(args[1], args[2])
  else if (args[0] === "--error" && args[1]) {
    const kind = classify(args[1])
    console.log(kind ? await diagnose(kind, { text: args[1], url: option("--url") }) : "Not a connection failure.")
  } else {
    console.error("usage: chrome-recover.mjs --hook | --error <text> [--url <url>] | --remember <pin> <deviceId>")
    process.exitCode = 1
  }
} catch (error) {
  // A broken diagnosis must never break the session that triggered the hook.
  console.error(`chrome-recover: ${error?.message ?? error}`)
  if (args[0] !== "--hook") process.exitCode = 1
}
