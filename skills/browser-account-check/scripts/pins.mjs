// Owner-confirmed map from sites to Claude in Chrome extension instances (local, never committed).
//   pins.mjs resolve (--url <u> | --profile <key>) [--salt <s> --seen <json>]
//     Which connected browser a signed-in action may use; --seen answers a `probe` verdict
//   pins.mjs set-profile <pin> <Chrome profile name>   Record the Chrome profile the owner named for a pin
import { createHash, randomBytes } from "node:crypto"
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath, URL } from "node:url"
import { listBrowsers, probeOtherAccounts, sessionAccount } from "./inventory.mjs"

// Display names that the extension generates from connection order; they do not identify a profile.
const GENERATED_NAME = /^Browser \d+$/

export function pinsPath(env = process.env) {
  if (env.BROWSER_PROFILES_FILE) return env.BROWSER_PROFILES_FILE
  const xdg = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dotagents", "browser-profiles.json")
  return existsSync(xdg) ? xdg : join(homedir(), ".claude", "browser-profiles.json")
}

export function loadPins(file) {
  if (!existsSync(file)) return { default: undefined, profiles: {} }
  const map = JSON.parse(readFileSync(file, "utf8"))
  return { ...map, profiles: map.profiles ?? {} }
}

function savePins(file, map) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(map, null, 2) + "\n")
  renameSync(tmp, file)
}

// `default` is one pin key, or keys by Claude org id with an optional "*" fallback.
export function defaultPin(map, orgId) {
  const fallback = map.default
  if (typeof fallback !== "object" || fallback === null) return fallback
  return (orgId && fallback[orgId]) || fallback["*"]
}

// Longest pin host wins; "example.com" covers "app.example.com", and a path must match whole segments.
export function pinForUrl(map, url, orgId) {
  let target
  try {
    target = new URL(url)
  } catch {
    return defaultPin(map, orgId)
  }
  let best
  let bestLength = -1
  for (const [key, pin] of Object.entries(map.profiles)) {
    for (const entry of pin.hosts ?? []) {
      const [host, ...rest] = entry.split("/")
      const path = rest.length ? `/${rest.join("/")}` : ""
      const hostMatches = target.hostname === host || target.hostname.endsWith(`.${host}`)
      const pathMatches = !path || target.pathname === path || target.pathname.startsWith(`${path}/`)
      if (hostMatches && pathMatches && entry.length > bestLength) {
        best = key
        bestLength = entry.length
      }
    }
  }
  return best ?? defaultPin(map, orgId)
}

export function pinForDevice(map, deviceId) {
  return Object.keys(map.profiles).find(key => {
    const pin = map.profiles[key]
    return pin.deviceId === deviceId || (pin.previousDeviceIds ?? []).includes(deviceId)
  })
}

// Resolve one pin against the browsers this account can see. A connected device id is the owner's
// confirmed choice only while the Claude org recorded with it is this session's org; a pin without a
// recorded org needs the owner's confirmation first, and a session whose org is unknown resolves nothing.
// A stale device id is moved only when
// the answer is unambiguous: an owner-assigned name matches exactly one browser, or this is the only
// stale pin for the account and exactly one visible browser is claimed by no other pin.
// `elsewhere` maps device ids that other Claude accounts on this machine can see; such a pin is not
// stale, it belongs to another account, and must never be moved onto this account's browser.
export function resolvePin(map, key, browsers, orgId, elsewhere = new Map()) {
  const pin = map.profiles[key]
  if (!pin) return { status: "unknown-pin" }
  const live = new Map(browsers.map(browser => [browser.deviceId, browser]))
  if (pin.deviceId && live.has(pin.deviceId)) {
    if (pin.orgId && orgId && pin.orgId !== orgId) return { status: "org-mismatch", deviceId: pin.deviceId }
    if (!orgId) return { status: "unknown-session-org" }
    if (!pin.orgId) return { status: "unconfirmed", deviceId: pin.deviceId }
    return { status: "live", deviceId: pin.deviceId }
  }
  if (elsewhere.has(pin.deviceId)) return { status: "other-account", where: elsewhere.get(pin.deviceId) }
  if (pin.orgId && orgId && pin.orgId !== orgId) return { status: "other-account", where: { orgId: pin.orgId } }
  if (!orgId) return { status: "unknown-session-org" }
  if (pin.browser && !GENERATED_NAME.test(pin.browser)) {
    const named = browsers.filter(browser => browser.name === pin.browser)
    if (named.length === 1) return { status: "repaired", deviceId: named[0].deviceId, reason: "name" }
  }
  const claimed = new Set(Object.values(map.profiles).map(other => other.deviceId))
  const unclaimed = browsers.filter(browser => !claimed.has(browser.deviceId))
  const stale = Object.values(map.profiles).filter(
    other =>
      !live.has(other.deviceId) && !elsewhere.has(other.deviceId) && (!other.orgId || !orgId || other.orgId === orgId),
  )
  if (stale.length === 1 && unclaimed.length === 1) {
    return { status: "repaired", deviceId: unclaimed[0].deviceId, reason: "only-candidate" }
  }
  return { status: "ambiguous", candidates: unclaimed }
}

export function rememberPin(file, map, key, browser, orgId) {
  const pin = { ...(map.profiles[key] ?? { hosts: [] }) }
  if (pin.deviceId && pin.deviceId !== browser.deviceId) {
    pin.previousDeviceIds = [...new Set([...(pin.previousDeviceIds ?? []), pin.deviceId])].slice(-5)
  }
  pin.deviceId = browser.deviceId
  if (!GENERATED_NAME.test(browser.name)) pin.browser = browser.name
  if (orgId) pin.orgId = orgId
  const next = { ...map, profiles: { ...map.profiles, [key]: pin } }
  savePins(file, next)
  return next
}

// Record which Chrome profile a pin is for, so the probe can identify its browser. The name must be one
// Chrome's Local State knows.
export function rememberProfile(file, map, key, chromeProfile, profiles) {
  if (!map.profiles[key]) throw new Error(`no pin '${key}' in ${file}`)
  if (profiles.filter(p => p.name === chromeProfile || p.dir === chromeProfile).length !== 1) {
    throw new Error(`Chrome's Local State has no single profile '${chromeProfile}' (known: ${profileNames(profiles)})`)
  }
  savePins(file, { ...map, profiles: { ...map.profiles, [key]: { ...map.profiles[key], chromeProfile } } })
}

// Device ids that other Claude accounts on this machine can see, probed only when a pin is not live here.
export async function browsersElsewhere(map, key, browsers, env = process.env) {
  const deviceId = map.profiles[key]?.deviceId
  if (!deviceId || browsers.some(b => b.deviceId === deviceId)) return new Map()
  const elsewhere = new Map()
  for (const other of await probeOtherAccounts(env)) {
    for (const browser of other.browsers) elsewhere.set(browser.deviceId, other)
  }
  return elsewhere
}

const orgLabel = account => account?.orgName || account?.orgId || "unknown"
const SELF = fileURLToPath(import.meta.url)
const RECOVER = fileURLToPath(new URL("./chrome-recover.mjs", import.meta.url))

// A neutral page whose text lists the Google accounts signed in to this Chrome profile, the primary one first.
export const PROBE_URL = "https://accounts.google.com/ListAccounts?json=standard&source=ChromiumBrowser"

// Chrome profiles from Chrome's Local State: directory, display name, and signed-in Google account.
// The account stays in memory; it is only ever compared as a salted hash.
export function chromeProfiles(env = process.env) {
  const file =
    env.CHROME_LOCAL_STATE ||
    (process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "Google", "Chrome", "Local State")
      : join(homedir(), ".config", "google-chrome", "Local State"))
  try {
    const cache = JSON.parse(readFileSync(file, "utf8")).profile?.info_cache ?? {}
    return Object.entries(cache).map(([dir, info]) => ({
      dir,
      name: typeof info.name === "string" ? info.name : dir,
      account: typeof info.user_name === "string" && info.user_name.trim() ? info.user_name.trim().toLowerCase() : null,
    }))
  } catch {
    return []
  }
}

const profileNames = profiles => profiles.map(p => `'${p.name}'`).join(" / ") || "its Chrome profile names"

// The Google account that identifies a pin's Chrome profile, or why there is none.
export function profileAccount(profiles, chromeProfile) {
  if (!chromeProfile) return { why: "the pin records no chromeProfile" }
  const named = profiles.filter(p => p.name === chromeProfile || p.dir === chromeProfile)
  if (named.length !== 1) {
    return {
      why: `Chrome's Local State has ${named.length || "no"} profile${named.length > 1 ? "s" : ""} named '${chromeProfile}'`,
    }
  }
  const { account } = named[0]
  if (!account) return { why: `Chrome profile '${chromeProfile}' is not signed in to a Google account` }
  if (profiles.filter(p => p.account === account).length > 1) {
    return { why: `another Chrome profile is signed in to the same Google account as '${chromeProfile}'` }
  }
  return { account }
}

export const accountHash = (salt, account) =>
  createHash("sha256")
    .update(salt + account.trim().toLowerCase())
    .digest("hex")
    .slice(0, 16)

// One expression for javascript_tool: the salted hashes of the accounts the page lists, in page order.
export const probeScript = salt =>
  `await (async salt => { const found = [...new Set((document.body?.innerText.match(/[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+/g) ?? []).map(e => e.toLowerCase()))]; return Promise.all(found.map(async e => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + e)))].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 16))) })(${JSON.stringify(salt)})`

// The candidate whose primary Google account is the pin profile's account, when exactly one is.
export function matchProbe({ account, salt, seen, candidates }) {
  const want = accountHash(salt, account)
  const hits = candidates.filter(deviceId => seen[deviceId]?.[0] === want)
  return hits.length === 1 ? hits[0] : null
}

export function probeSteps({ pin, candidates, probe }, command = `node "${fileURLToPath(import.meta.url)}" resolve`) {
  const seen = JSON.stringify(Object.fromEntries(candidates.map(id => [id, ["<hashes>"]])))
  return `Identify it by the Google account its Chrome profile is signed in to. For each deviceId in ${candidates.join(", ")}: select_browser with it, tabs_create_mcp, navigate that tab to ${probe.url}, run javascript_tool on it with exactly this text and keep only the returned list: ${probe.script} Then tabs_close_mcp. Never read, screenshot, or report that page. Finally run: ${command} --profile ${pin} --salt ${probe.salt} --seen '${seen}' (each deviceId's returned list in place of ["<hashes>"]) and call select_browser with the deviceId it prints.`
}

// The verdict for one pin, given what this session can see. Blocked verdicts carry `ask`: the one fact
// to ask the owner, always in terms of Chrome profile names, never "Browser N" names or device ids.
//   no-match          no pin covers the target, or no connected browser can be the pin's
//   ambiguous         the browser cannot be told apart from the others
//   account-mismatch  the pin's Claude org is not, or cannot be shown to be, this session's
export function decide({ file, map, key, account, inventory, elsewhere = new Map(), seen, salt }, env = process.env) {
  const browsers = inventory.browsers ?? []
  const pin = map.profiles[key]
  const blocked = (reason, detail, ask) => ({ status: "blocked", deviceId: null, pin: key, reason, detail, ask })
  const repair = (deviceId, reason) => {
    rememberPin(
      file,
      map,
      key,
      browsers.find(b => b.deviceId === deviceId),
      account?.orgId,
    )
    return { status: "repaired", deviceId, pin: key, reason }
  }
  // Tell a stale or unconfirmed pin's browser apart by the Google account of its Chrome profile.
  const identify = (candidates, reason, detail) => {
    const profiles = chromeProfiles(env)
    const known = profileAccount(profiles, pin.chromeProfile)
    let why = known.why
    if (known.account) {
      if (!seen || !salt) {
        const fresh = randomBytes(8).toString("hex")
        return {
          status: "probe",
          deviceId: null,
          pin: key,
          reason: "identify-profile",
          candidates,
          probe: { url: PROBE_URL, salt: fresh, script: probeScript(fresh) },
        }
      }
      const deviceId = matchProbe({ account: known.account, salt, seen, candidates })
      if (deviceId) return repair(deviceId, "probe")
      why = `no probed browser lists the Google account of Chrome profile '${pin.chromeProfile}' first`
    }
    const ask = pin.chromeProfile
      ? `Chrome profile '${pin.chromeProfile}' could not be identified among the connected browsers. Open Chrome in profile '${pin.chromeProfile}', make sure it is signed in to its Google account and its Claude extension is connected, then retry.`
      : `Which Chrome profile is pin '${key}' for (${profileNames(profiles)})? Record the answer with: node "${SELF}" set-profile ${key} "<Chrome profile name>", then resolve again.`
    return blocked(reason, `${detail}; ${why}`, ask)
  }
  const resolved = resolvePin(map, key, browsers, account?.orgId, elsewhere)
  switch (resolved.status) {
    case "live":
      return { status: "live", deviceId: resolved.deviceId, pin: key, reason: "device-id" }
    case "repaired":
      return repair(resolved.deviceId, resolved.reason)
    case "org-mismatch":
      return blocked(
        "account-mismatch",
        `pin '${key}' was confirmed under Claude org ${pin.orgId}; this session is ${orgLabel(account)}`,
        `Run this task from a workspace signed in to Claude org ${pin.orgId}, or confirm that Chrome profile '${pin.chromeProfile ?? key}' now uses ${orgLabel(account)}. After a yes, record it with: node "${RECOVER}" --remember ${key} ${resolved.deviceId}`,
      )
    case "other-account": {
      const owner = resolved.where.account ? orgLabel(resolved.where.account) : resolved.where.orgId
      const dir = resolved.where.dir ? ` (CLAUDE_CONFIG_DIR=${resolved.where.dir})` : ""
      return blocked(
        "account-mismatch",
        `pin '${key}' is connected to another Claude account (${owner}); this session is ${orgLabel(account)}`,
        `Run this task from a workspace that uses ${owner}${dir}, or sign the Claude extension in Chrome profile '${pin.chromeProfile ?? key}' in to ${orgLabel(account)}.`,
      )
    }
    case "unknown-session-org":
      return blocked(
        "account-mismatch",
        "this session's Claude org could not be read (check `claude auth status`)",
        "Check `claude auth status` in this environment.",
      )
    case "unconfirmed":
      return identify(
        [resolved.deviceId],
        "account-mismatch",
        `pin '${key}' records no Claude org for its connected browser`,
      )
    default:
      if (!resolved.candidates.length) {
        return blocked(
          "no-match",
          browsers.length
            ? `pin '${key}' is not connected and every connected browser belongs to another pin`
            : `pin '${key}' is not connected; this account (${orgLabel(account)}) sees no browser (${inventory.status})`,
          `Open Chrome in profile '${pin.chromeProfile ?? key}' and check its Claude extension is connected and signed in to ${orgLabel(account)}.`,
        )
      }
      return identify(
        resolved.candidates.map(b => b.deviceId),
        "ambiguous",
        `pin '${key}' is not connected and more than one browser could be it`,
      )
  }
}

// The one answer a signed-in action needs: use this device id, probe the candidates, or stop.
export async function resolveTarget({ url, profile, seen, salt }, env = process.env) {
  const file = pinsPath(env)
  const map = loadPins(file)
  const account = sessionAccount(env)
  const key = profile ?? (url ? pinForUrl(map, url, account?.orgId) : defaultPin(map, account?.orgId))
  if (!key || !map.profiles[key]) {
    return {
      status: "blocked",
      deviceId: null,
      pin: key ?? null,
      reason: "no-match",
      detail: `no pin in ${file} covers ${profile ? `profile '${profile}'` : url || "the default"}`,
      ask: `Which Chrome profile is ${profile ? `'${profile}'` : url || "this task"} for (${profileNames(chromeProfiles(env))})? Add the site to that profile's pin in ${file}.`,
    }
  }
  const inventory = await listBrowsers(env)
  const elsewhere = await browsersElsewhere(map, key, inventory.browsers ?? [], env)
  return decide({ file, map, key, account, inventory, elsewhere, seen, salt }, env)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const option = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const seen = option("--seen")
  const target = {
    url: option("--url"),
    profile: option("--profile"),
    salt: option("--salt"),
    seen: seen && JSON.parse(seen),
  }
  if (args[0] === "set-profile" && args[1] && args[2]) {
    const file = pinsPath()
    try {
      rememberProfile(file, loadPins(file), args[1], args[2], chromeProfiles())
      console.log(JSON.stringify({ pin: args[1], chromeProfile: args[2], file }))
    } catch (error) {
      console.error(`pins.mjs: ${error.message}`)
      process.exitCode = 1
    }
  } else if (args[0] !== "resolve" || (!target.url && !target.profile)) {
    console.error(
      "usage: pins.mjs resolve (--url <url> | --profile <key>) [--salt <salt> --seen <json>] | set-profile <pin> <Chrome profile name>",
    )
    process.exitCode = 1
  } else {
    const verdict = await resolveTarget(target)
    console.log(JSON.stringify(verdict))
    process.exitCode = { blocked: 2, probe: 3 }[verdict.status] ?? 0
  }
}
