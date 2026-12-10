// Owner-confirmed map from sites to Claude in Chrome extension instances (local, never committed).
//   pins.mjs resolve (--url <u> | --profile <key>)   Which connected browser a signed-in action may use
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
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

// The one answer a signed-in action needs: use this device id, or stop for one of three reasons.
//   no-match          no pin covers the target, or no connected browser can be the pin's
//   ambiguous         more than one browser or pin could match
//   account-mismatch  the pin's Claude org is not, or cannot be shown to be, this session's
export async function resolveTarget({ url, profile }, env = process.env) {
  const file = pinsPath(env)
  const map = loadPins(file)
  const account = sessionAccount(env)
  const key = profile ?? (url ? pinForUrl(map, url, account?.orgId) : defaultPin(map, account?.orgId))
  const blocked = (reason, detail, extra = {}) => ({
    status: "blocked",
    deviceId: null,
    pin: key ?? null,
    reason,
    detail,
    ...extra,
  })
  if (!key || !map.profiles[key]) {
    return blocked("no-match", `no pin in ${file} covers ${profile ? `profile '${profile}'` : url || "the default"}`)
  }
  const inventory = await listBrowsers(env)
  const browsers = inventory.browsers ?? []
  const elsewhere = await browsersElsewhere(map, key, browsers, env)
  const resolved = resolvePin(map, key, browsers, account?.orgId, elsewhere)
  const pin = map.profiles[key]
  switch (resolved.status) {
    case "live":
      return { status: "live", deviceId: resolved.deviceId, pin: key, reason: "device-id" }
    case "repaired":
      rememberPin(
        file,
        map,
        key,
        browsers.find(b => b.deviceId === resolved.deviceId),
        account?.orgId,
      )
      return { status: "repaired", deviceId: resolved.deviceId, pin: key, reason: resolved.reason }
    case "org-mismatch":
      return blocked(
        "account-mismatch",
        `pin '${key}' was confirmed under Claude org ${pin.orgId}; this session is ${orgLabel(account)}`,
      )
    case "other-account":
      return blocked(
        "account-mismatch",
        `pin '${key}' is connected to another Claude account (${resolved.where.account ? orgLabel(resolved.where.account) : resolved.where.orgId}); this session is ${orgLabel(account)}`,
      )
    case "unknown-session-org":
      return blocked("account-mismatch", "this session's Claude org could not be read (check `claude auth status`)")
    case "unconfirmed":
      return blocked(
        "account-mismatch",
        `pin '${key}' records no Claude org for deviceId ${resolved.deviceId}; the owner confirms it once with chrome-recover.mjs --remember ${key} ${resolved.deviceId}`,
      )
    default:
      if (!resolved.candidates.length) {
        return blocked(
          "no-match",
          browsers.length
            ? `pin '${key}' is not connected and every connected browser belongs to another pin`
            : `pin '${key}' is not connected; this account (${orgLabel(account)}) sees no browser (${inventory.status})`,
        )
      }
      return blocked("ambiguous", `pin '${key}' is not connected and more than one browser or pin could match`, {
        candidates: resolved.candidates.map(({ name, deviceId }) => ({ name, deviceId })),
      })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const option = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const target = { url: option("--url"), profile: option("--profile") }
  if (args[0] !== "resolve" || (!target.url && !target.profile)) {
    console.error("usage: pins.mjs resolve (--url <url> | --profile <key>)")
    process.exitCode = 1
  } else {
    const verdict = await resolveTarget(target)
    console.log(JSON.stringify(verdict))
    if (verdict.status === "blocked") process.exitCode = 2
  }
}
