import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import test from "node:test"
import { fileURLToPath, URL } from "node:url"

import { fields } from "../scripts/inventory.ts"
import { loadPins as pinsOf, PROBE_URL, accountHash, profileAccount } from "../scripts/pins.ts"
import {
  LIVE_CHROME,
  NEW_VIEWER,
  OLD_VIEWER,
  PRIVATE_ACCOUNT,
  WORK_ACCOUNT,
  WORK_BROWSER,
  personal,
  sandbox,
  twoBrowsers,
  twoProfiles,
  work,
} from "./sandbox.ts"

const cli = fileURLToPath(new URL("../scripts/pins.ts", import.meta.url))
const URL_LIVE = "https://app.example.com/live"

function resolve(env: NodeJS.ProcessEnv, ...args: string[]) {
  const run = spawnSync(process.execPath, [cli, "resolve", ...args], { encoding: "utf8", timeout: 20000, env })
  const verdict = fields(JSON.parse(run.stdout))
  assert.equal(run.status, verdict.status === "blocked" ? 2 : verdict.status === "probe" ? 3 : 0, run.stderr)
  return verdict
}

function readProbe(value: unknown) {
  const row = fields(value),
    probe = fields(row.probe)
  assert.ok(typeof probe.script === "string" && typeof probe.salt === "string" && typeof probe.url === "string")
  assert.ok(Array.isArray(row.candidates) && row.candidates.every((v: unknown) => typeof v === "string"))
  return {
    ...row,
    status: row.status,
    candidates: row.candidates,
    probe: { script: probe.script, salt: probe.salt, url: probe.url },
  }
}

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
  assert.match(String(verdict.detail), /app\.slack\.com/)
})

test("blocked: the pinned browser is not connected and nothing can stand in for it", t => {
  const pins = { profiles: { chrome: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] } } }
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: [] } }, pins })
  const verdict = resolve(env, "--url", URL_LIVE)
  assert.equal(verdict.status, "blocked")
  assert.equal(verdict.reason, "no-match")
  assert.equal(verdict.pin, "chrome")
})

test("blocked: elimination is not unique and the pin names no Chrome profile to probe", t => {
  const shapes = [
    // one stale pin, two unpinned browsers
    {
      pins: { chrome: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] } },
      browsers: twoBrowsers,
    },
    // two stale pins in this org, one unpinned browser
    {
      pins: {
        chrome: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] },
        other: { deviceId: "00000000-0000-4000-8000-0000000000ff", orgId: "org-personal", hosts: [] },
      },
      browsers: [{ name: "Browser 1", deviceId: NEW_VIEWER }],
    },
  ]
  for (const shape of shapes) {
    const pins = { profiles: shape.pins }
    const { env, pinsFile } = sandbox(t, {
      accounts: { "": { ...personal, browsers: shape.browsers } },
      pins,
      localState: twoProfiles,
    })
    const verdict = resolve(env, "--url", URL_LIVE)
    assert.equal(verdict.status, "blocked")
    assert.equal(verdict.reason, "ambiguous")
    assert.equal(verdict.candidates, undefined, "device ids are never offered as choices")
    assert.match(String(verdict.ask), /Which Chrome profile is pin 'chrome' for \('Private' \/ 'Work'\)/)
    assert.deepEqual(pinsOf(pinsFile), pins)
  }
})

test("elimination ignores and never moves a stale pin confirmed under another Claude org", t => {
  const pins = {
    profiles: {
      viewer: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] },
      chrome: { deviceId: LIVE_CHROME, orgId: "org-personal", hosts: [] },
      office: { deviceId: "00000000-0000-4000-8000-0000000000ff", orgId: "org-work", hosts: ["example.net"] },
    },
  }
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
    pins,
  })
  const office = resolve(env, "--profile", "office")
  assert.equal(office.status, "blocked")
  assert.equal(office.reason, "account-mismatch")
  assert.deepEqual(pinsOf(pinsFile), pins)
  const viewer = resolve(env, "--profile", "viewer")
  assert.deepEqual(
    { status: viewer.status, deviceId: viewer.deviceId, reason: viewer.reason },
    { status: "repaired", deviceId: NEW_VIEWER, reason: "only-candidate" },
  )
  const after = pinsOf(pinsFile)
  assert.deepEqual(after.profiles.viewer.previousDeviceIds, [OLD_VIEWER])
  assert.deepEqual(after.profiles.office, pins.profiles.office)
})

const runProbeScript = (script: string, text: string) =>
  new Function("document", `return (async () => ${script})()`)({ body: { innerText: text } })
// Roughly what the probe page shows: a JSON list of signed-in accounts, the primary one first.
const accountsPage = (...accounts: string[]) =>
  JSON.stringify(["gaia.l.a.r", accounts.map((a, i) => ["gaia.l.a", 1, `Name ${i}`, a, "https://example.com/p.png"])])

test("probe: a stale pin is matched to the browser whose primary Google account is its Chrome profile's", async t => {
  const pins = {
    profiles: {
      work: { deviceId: OLD_VIEWER, orgId: "org-personal", chromeProfile: "Work", hosts: ["example.com"] },
    },
  }
  const { env, pinsFile } = sandbox(t, {
    accounts: { "": { ...personal, browsers: twoBrowsers } },
    pins,
    localState: twoProfiles,
  })
  const run = spawnSync(process.execPath, [cli, "resolve", "--url", URL_LIVE], {
    encoding: "utf8",
    timeout: 20000,
    env,
  })
  assert.equal(run.status, 3, run.stderr)
  assert.doesNotMatch(run.stdout, /@example\.com/)
  const plan = readProbe(JSON.parse(run.stdout))
  assert.equal(plan.status, "probe")
  assert.deepEqual([...plan.candidates].sort(), [WORK_BROWSER, LIVE_CHROME].sort())
  assert.equal(plan.probe.url, PROBE_URL)
  assert.deepEqual(pinsOf(pinsFile), pins)

  // The work account is also signed in to the private profile, but only as a secondary account.
  const seen = {
    [LIVE_CHROME]: await runProbeScript(plan.probe.script, accountsPage(PRIVATE_ACCOUNT, WORK_ACCOUNT)),
    [WORK_BROWSER]: await runProbeScript(plan.probe.script, accountsPage(WORK_ACCOUNT.toUpperCase())),
  }
  assert.deepEqual(seen[WORK_BROWSER], [accountHash(plan.probe.salt, WORK_ACCOUNT)])
  const verdict = resolve(env, "--url", URL_LIVE, "--salt", readProbe(plan).probe.salt, "--seen", JSON.stringify(seen))
  assert.deepEqual(verdict, { status: "repaired", deviceId: WORK_BROWSER, pin: "work", reason: "probe" })
  assert.deepEqual(pinsOf(pinsFile).profiles.work.previousDeviceIds, [OLD_VIEWER])
  assert.equal(resolve(env, "--url", URL_LIVE).status, "live")
})

test("probe: no unique match stops with a question that names Chrome profiles", t => {
  const pins = {
    profiles: { work: { deviceId: OLD_VIEWER, orgId: "org-personal", chromeProfile: "Work", hosts: ["example.com"] } },
  }
  const { env, pinsFile } = sandbox(t, {
    accounts: { "": { ...personal, browsers: twoBrowsers } },
    pins,
    localState: twoProfiles,
  })
  const salt = "0123456789abcdef"
  const hash = accountHash(salt, WORK_ACCOUNT)
  for (const seen of [{}, { [WORK_BROWSER]: [hash], [LIVE_CHROME]: [hash] }]) {
    const verdict = resolve(env, "--url", URL_LIVE, "--salt", salt, "--seen", JSON.stringify(seen))
    assert.equal(verdict.status, "blocked")
    assert.equal(verdict.reason, "ambiguous")
    assert.match(String(verdict.ask), /Chrome profile 'Work'/)
    assert.doesNotMatch(JSON.stringify(verdict), /Browser \d|@example\.com/)
  }
  assert.deepEqual(pinsOf(pinsFile), pins)
})

test("probe: a connected pin with no recorded org is confirmed by its profile's account", t => {
  const pins = { profiles: { work: { deviceId: WORK_BROWSER, chromeProfile: "Work", hosts: ["example.com"] } } }
  const { env, pinsFile } = sandbox(t, {
    accounts: { "": { ...personal, browsers: twoBrowsers } },
    pins,
    localState: twoProfiles,
  })
  const plan = resolve(env, "--url", URL_LIVE)
  assert.equal(plan.status, "probe")
  assert.deepEqual(plan.candidates, [WORK_BROWSER])
  const seen = { [WORK_BROWSER]: [accountHash(readProbe(plan).probe.salt, WORK_ACCOUNT)] }
  const verdict = resolve(env, "--url", URL_LIVE, "--salt", readProbe(plan).probe.salt, "--seen", JSON.stringify(seen))
  assert.equal(verdict.status, "repaired")
  assert.equal(pinsOf(pinsFile).profiles.work.orgId, "org-personal")
})

test("set-profile records only a Chrome profile that Local State knows", t => {
  const pins = { profiles: { chrome: { deviceId: OLD_VIEWER, orgId: "org-personal", hosts: ["example.com"] } } }
  const { env, pinsFile } = sandbox(t, {
    accounts: { "": { ...personal, browsers: [] } },
    pins,
    localState: twoProfiles,
  })
  const set = (name: string) =>
    spawnSync(process.execPath, [cli, "set-profile", "chrome", name], { encoding: "utf8", env })
  const unknown = set("Missing")
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /'Private' \/ 'Work'/)
  assert.deepEqual(pinsOf(pinsFile), pins)
  assert.equal(set("Profile 1").status, 0)
  assert.equal(pinsOf(pinsFile).profiles.chrome.chromeProfile, "Profile 1")
})

test("profileAccount names why a Chrome profile cannot identify its browser", () => {
  const profiles = [
    { dir: "Default", name: "Private", account: "a@example.com" },
    { dir: "Profile 1", name: "Work", account: "b@example.com" },
    { dir: "Profile 2", name: "Shared", account: "b@example.com" },
    { dir: "Profile 3", name: "Guest", account: null },
  ]
  assert.deepEqual(profileAccount(profiles, "Private"), { account: "a@example.com" })
  assert.deepEqual(profileAccount(profiles, "Default"), { account: "a@example.com" })
  assert.match(profileAccount(profiles, undefined).why ?? "", /no chromeProfile/)
  assert.match(profileAccount(profiles, "Missing").why ?? "", /no profile named 'Missing'/)
  assert.match(profileAccount(profiles, "Guest").why ?? "", /not signed in/)
  assert.match(profileAccount(profiles, "Work").why ?? "", /same Google account/)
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
  assert.match(String(verdict.detail), /Personal/)
  assert.deepEqual(pinsOf(pinsFile), pins)
})

const UNMAPPED = "https://unmapped.example.net/page"
const twoOrgPins = (defaultPin: string | Record<string, string>) => ({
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
const verdictFor = (
  t: import("node:test").TestContext,
  session: keyof typeof sessions,
  defaultPin: string | Record<string, string>,
) => {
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
