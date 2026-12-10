import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import test from "node:test"
import { fileURLToPath, URL } from "node:url"

import { LIVE_CHROME, NEW_VIEWER, OLD_VIEWER, WORK_BROWSER, personal, sandbox, twoBrowsers, work } from "./sandbox.mjs"

const cli = fileURLToPath(new URL("../scripts/pins.mjs", import.meta.url))
const URL_LIVE = "https://app.example.com/live"

function resolve(env, ...args) {
  const run = spawnSync(process.execPath, [cli, "resolve", ...args], { encoding: "utf8", timeout: 20000, env })
  const verdict = JSON.parse(run.stdout)
  assert.equal(run.status, verdict.status === "blocked" ? 2 : 0, run.stderr)
  return verdict
}

const pinsOf = file => JSON.parse(readFileSync(file, "utf8"))

test("a pin with only deviceId and orgId resolves live, whatever the browser is called", t => {
  const pins = {
    profiles: {
      chrome: { deviceId: LIVE_CHROME, orgId: "org-personal", chromeProfile: "Private", hosts: ["example.com"] },
    },
  }
  const { env, pinsFile } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } }, pins })
  const verdict = resolve(env, "--url", URL_LIVE)
  assert.deepEqual(
    { status: verdict.status, deviceId: verdict.deviceId, pin: verdict.pin, reason: verdict.reason },
    { status: "live", deviceId: LIVE_CHROME, pin: "chrome", reason: "device-id" },
  )
  assert.deepEqual(pinsOf(pinsFile), pins)
})

test("--profile picks the pin without a URL", t => {
  const pins = { profiles: { chrome: { deviceId: LIVE_CHROME, orgId: "org-personal", hosts: [] } } }
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } }, pins })
  assert.equal(resolve(env, "--profile", "chrome").status, "live")
})

test("a stale pin with one possible browser is repaired, recorded, and live on the next run", t => {
  const { env, pinsFile } = sandbox(t, {
    accounts: {
      "": {
        ...personal,
        browsers: [
          { name: "Browser 1", deviceId: NEW_VIEWER },
          { name: "Browser 2", deviceId: LIVE_CHROME },
        ],
      },
    },
    pins: {
      profiles: {
        viewer: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] },
        chrome: { deviceId: LIVE_CHROME, orgId: "org-personal", hosts: [] },
      },
    },
  })
  const first = resolve(env, "--url", URL_LIVE)
  assert.deepEqual(
    { status: first.status, deviceId: first.deviceId, pin: first.pin, reason: first.reason },
    { status: "repaired", deviceId: NEW_VIEWER, pin: "viewer", reason: "only-candidate" },
  )
  assert.equal(pinsOf(pinsFile).profiles.viewer.deviceId, NEW_VIEWER)
  assert.equal(resolve(env, "--url", URL_LIVE).status, "live")
})

test("blocked: no pin covers the target", t => {
  const pins = { profiles: { chrome: { deviceId: LIVE_CHROME, orgId: "org-personal", hosts: ["example.com"] } } }
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } }, pins })
  const verdict = resolve(env, "--url", "https://app.slack.com/client")
  assert.equal(verdict.status, "blocked")
  assert.equal(verdict.reason, "no-match")
  assert.equal(verdict.deviceId, null)
  assert.match(verdict.detail, /app\.slack\.com/)
})

test("blocked: the pinned browser is not connected and nothing can stand in for it", t => {
  const pins = { profiles: { chrome: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] } } }
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: [] } }, pins })
  const verdict = resolve(env, "--url", URL_LIVE)
  assert.equal(verdict.status, "blocked")
  assert.equal(verdict.reason, "no-match")
  assert.equal(verdict.pin, "chrome")
})

test("blocked: more than one browser could be the stale pin", t => {
  const pins = { profiles: { chrome: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] } } }
  const { env, pinsFile } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } }, pins })
  const verdict = resolve(env, "--url", URL_LIVE)
  assert.equal(verdict.status, "blocked")
  assert.equal(verdict.reason, "ambiguous")
  assert.deepEqual(verdict.candidates.map(c => c.deviceId).sort(), [WORK_BROWSER, LIVE_CHROME].sort())
  assert.deepEqual(pinsOf(pinsFile), pins)
})

test("blocked: the pin was confirmed under another Claude org, or under none", t => {
  for (const orgId of ["org-work", undefined]) {
    const pins = { profiles: { chrome: { deviceId: LIVE_CHROME, orgId, hosts: ["example.com"] } } }
    const { env, pinsFile } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } }, pins })
    const verdict = resolve(env, "--url", URL_LIVE)
    assert.equal(verdict.status, "blocked")
    assert.equal(verdict.reason, "account-mismatch")
    assert.equal(verdict.deviceId, null)
    assert.deepEqual(pinsOf(pinsFile), JSON.parse(JSON.stringify(pins)))
  }
})

test("blocked: the pinned browser is connected to another Claude account on this machine", t => {
  const dir = mkdtempSync(join(tmpdir(), "pins-resolve-profiles-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const current = join(dir, "claude-profiles", "p-work", "home")
  const other = join(dir, "claude-profiles", "p-personal", "home")
  const pins = { profiles: { chrome: { deviceId: LIVE_CHROME, hosts: ["example.com"] } } }
  const { env, pinsFile } = sandbox(t, {
    accounts: {
      [current]: { ...work, browsers: [{ name: "Browser 1", deviceId: WORK_BROWSER }] },
      [other]: { ...personal, browsers: [{ name: "Browser 2", deviceId: LIVE_CHROME }] },
    },
    pins,
  })
  const verdict = resolve(
    { ...env, CLAUDE_CONFIG_DIR: current, CLAUDE_PROFILES_ROOT: join(dir, "claude-profiles") },
    "--url",
    URL_LIVE,
  )
  assert.equal(verdict.status, "blocked")
  assert.equal(verdict.reason, "account-mismatch")
  assert.match(verdict.detail, /Personal/)
  assert.deepEqual(pinsOf(pinsFile), pins)
})

const UNMAPPED = "https://unmapped.example.net/page"
const twoOrgPins = defaultPin => ({
  default: defaultPin,
  profiles: {
    private: { deviceId: LIVE_CHROME, orgId: "org-personal", hosts: ["example.com"] },
    work: { deviceId: WORK_BROWSER, orgId: "org-work", hosts: [] },
  },
})
const sessions = {
  personal: { ...personal, browsers: twoBrowsers },
  work: { ...work, browsers: [{ name: "Browser 1", deviceId: WORK_BROWSER }] },
}
const verdictFor = (t, session, defaultPin) => {
  const { env } = sandbox(t, { accounts: { "": sessions[session] }, pins: twoOrgPins(defaultPin) })
  const { status, pin, reason } = resolve(env, "--url", UNMAPPED)
  return { status, pin, reason }
}

test("a string default sends every unmapped host to that pin, and another org's session is still blocked", t => {
  assert.deepEqual(verdictFor(t, "personal", "private"), { status: "live", pin: "private", reason: "device-id" })
  assert.deepEqual(verdictFor(t, "work", "private"), { status: "blocked", pin: "private", reason: "account-mismatch" })
})

test("a per-org default picks the session org's pin for an unmapped host", t => {
  const byOrg = { "org-work": "work", "org-personal": "private" }
  assert.deepEqual(verdictFor(t, "work", byOrg), { status: "live", pin: "work", reason: "device-id" })
  assert.deepEqual(verdictFor(t, "personal", byOrg), { status: "live", pin: "private", reason: "device-id" })
})

test("a per-org default falls back to '*' for an org it does not list, and to no-match without one", t => {
  assert.deepEqual(verdictFor(t, "work", { "org-other": "private", "*": "work" }), {
    status: "live",
    pin: "work",
    reason: "device-id",
  })
  assert.deepEqual(verdictFor(t, "work", { "org-personal": "private" }), {
    status: "blocked",
    pin: null,
    reason: "no-match",
  })
})

test("a per-org default does not weaken the org check: a pin confirmed under another org stays blocked", t => {
  const pins = twoOrgPins({ "org-work": "private" })
  const { env } = sandbox(t, { accounts: { "": { ...work, browsers: twoBrowsers } }, pins })
  const verdict = resolve(env, "--url", UNMAPPED)
  assert.deepEqual(
    { status: verdict.status, pin: verdict.pin, reason: verdict.reason },
    {
      status: "blocked",
      pin: "private",
      reason: "account-mismatch",
    },
  )
})
