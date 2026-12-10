#!/usr/bin/env node
// Recover from Claude in Chrome connection failures.
//   --hook                      Claude Code PostToolUse / PostToolUseFailure hook (JSON on stdin)
//   --error <text> [--url <u>] [--session <id>]  Same diagnosis from a terminal or another harness
//   --remember <pin> <deviceId> Record the browser the owner confirmed for a pin
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { listBrowsers, probeOtherAccounts, sessionAccount } from "./inventory.mjs"
import {
  browsersElsewhere,
  defaultPin,
  loadPins,
  pinForDevice,
  pinForUrl,
  pinsPath,
  rememberPin,
  resolvePin,
} from "./pins.mjs"

const SELF = fileURLToPath(import.meta.url)
const TOOL_PREFIX = "mcp__claude-in-chrome__"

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

function chromeNote(chrome) {
  return chrome === "launched" ? " Chrome was not running, so it was started in the background." : ""
}

// Pick the owner's pin for this call, repairing a stale device id when that is unambiguous.
async function pinAdvice({ key, inventory, account, file, map, why }) {
  const elsewhere = await browsersElsewhere(map, key, inventory.browsers, env)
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
    return `Owner pin '${key}'${why} is stale and cannot be matched automatically. Ask the user once with AskUserQuestion which browser is '${key}' (options: ${describe(resolved.candidates.length ? resolved.candidates : inventory.browsers)}), call select_browser with the answer, then record it so this is automatic next time: ${rememberHint(key)}`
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
    const others = await probeOtherAccounts(env)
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
  const key = url ? pinForUrl(map, url, account?.orgId) : defaultPin(map, account?.orgId)
  if (!key || !map.profiles[key]) return ""
  let host = ""
  try {
    host = url ? ` for ${new URL(url).hostname}` : " (default)"
  } catch {
    host = ""
  }
  return (await pinAdvice({ key, inventory, account, file, map, why: host })) ?? ""
}

// What the owner has to do before each kind of failure can stop; shown from the second identical failure.
const ASK_OWNER = {
  "not-connected":
    "Open Chrome in the profile for this task, open the Claude side panel, and check it is signed in to this session's Claude account.",
  unresponsive: "Open the Claude side panel in Chrome and approve any pending permission prompt.",
  unselected: `Which connected browser should this task use? Record the answer with ${rememberHint("<pin>")}.`,
  "stale-device": `Which connected browser replaces the one that disconnected? Record the answer with ${rememberHint("<pin>")}.`,
}
// Calls that only look at or pick a connection; their success says nothing about the page call that failed.
const CONNECTION_TOOLS = new Set(["list_connected_browsers", "select_browser", "switch_browser"])
const FAILURE_TTL_MS = 30 * 60_000

const stateDir = () => env.CHROME_RECOVER_STATE_DIR || join(tmpdir(), "claude-chrome-recover")
const sessionPrefix = sessionId => `${String(sessionId).replace(/[^\w-]/g, "_")}--`

// Count this failure for the session and kind; a count older than the TTL starts over.
function countFailure(sessionId, kind) {
  const file = join(stateDir(), `${sessionPrefix(sessionId)}${kind}.json`)
  let count = 0
  try {
    const seen = JSON.parse(readFileSync(file, "utf8"))
    if (Date.now() - seen.at < FAILURE_TTL_MS) count = seen.count
  } catch {
    count = 0
  }
  mkdirSync(stateDir(), { recursive: true })
  writeFileSync(file, JSON.stringify({ at: Date.now(), count: count + 1 }))
  return count + 1
}

function clearFailures(keep) {
  if (!existsSync(stateDir())) return
  for (const name of readdirSync(stateDir())) if (!keep(name)) rmSync(join(stateDir(), name), { force: true })
}

// The first failure of a kind gets a diagnosis and one recovery step; a repeat means that step did not work.
async function advise(sessionId, kind, input) {
  const count = sessionId ? countFailure(sessionId, kind) : 1
  if (count === 1) return diagnose(kind, input)
  const error = input.text.replace(/\s+/g, " ").trim().slice(0, 200)
  return `Claude in Chrome BLOCKED (${kind}, failure ${count} in this session): the recovery step did not help, so stop calling browser tools for this task. Ask the owner: ${ASK_OWNER[kind]} Error: ${error}`
}

async function hook() {
  const payload = JSON.parse(readFileSync(0, "utf8"))
  const tool = String(payload.tool_name ?? "")
  if (!tool.startsWith(TOOL_PREFIX)) return
  const failed = payload.hook_event_name === "PostToolUseFailure"
  const text = failed ? flatten(payload.error) : flatten(payload.tool_response)
  const kind = classify(text)
  if (!kind) {
    if (!failed && !CONNECTION_TOOLS.has(tool.slice(TOOL_PREFIX.length))) {
      clearFailures(name => !name.startsWith(sessionPrefix(payload.session_id)))
    }
    return
  }
  const input = { text, url: payload.tool_input?.url, deviceId: payload.tool_input?.deviceId }
  const context = await advise(payload.session_id, kind, input)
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
  // The owner answered, so a browser-choice failure may be diagnosed again in any session.
  clearFailures(name => !/--(unselected|stale-device)\.json$/.test(name))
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
    const input = { text: args[1], url: option("--url") }
    console.log(kind ? await advise(option("--session"), kind, input) : "Not a connection failure.")
  } else {
    console.error(
      "usage: chrome-recover.mjs --hook | --error <text> [--url <url>] [--session <id>] | --remember <pin> <deviceId>",
    )
    process.exitCode = 1
  }
} catch (error) {
  // A broken diagnosis must never break the session that triggered the hook.
  console.error(`chrome-recover: ${error?.message ?? error}`)
  if (args[0] !== "--hook") process.exitCode = 1
}
