import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import test from "node:test"
import { fileURLToPath, URL } from "node:url"

import { fields } from "../scripts/inventory.ts"
import { accountHash, loadPins } from "../scripts/pins.ts"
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

const cli = fileURLToPath(new URL("../scripts/chrome-recover.ts", import.meta.url))

function hookOutput(env: NodeJS.ProcessEnv, payload: Record<string, unknown>) {
  const run = spawnSync(process.execPath, [cli, "--hook"], {
    input: JSON.stringify({ session_id: "s1", ...payload }),
    encoding: "utf8",
    timeout: 20000,
    env,
  })
  assert.equal(run.status, 0, run.stderr)
  if (!run.stdout.trim()) return null
  const out = fields(fields(JSON.parse(run.stdout)).hookSpecificOutput)
  assert.equal(out.hookEventName, payload.hook_event_name)
  assert.equal(typeof out.additionalContext, "string")
  return String(out.additionalContext)
}

function runHook(env: NodeJS.ProcessEnv, payload: Record<string, unknown>) {
  const context = hookOutput(env, payload)
  assert.ok(context)
  return context
}
function capture(context: string, pattern: RegExp) {
  const result = context.match(pattern)
  assert.ok(result)
  return result
}
const failure = (tool: string, error: string, input = {}) => ({
  hook_event_name: "PostToolUseFailure",
  tool_name: `mcp__claude-in-chrome__${tool}`,
  tool_input: input,
  error,
})

const unselected = (url?: string) =>
  failure(
    "navigate",
    "Multiple Chrome browsers are connected to this account and none has been selected for this session.",
    { url },
  )

test("ignores browser errors that are not about the connection", t => {
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: [] } } })
  assert.equal(hookOutput(env, failure("get_page_text", "No text content found. Page may contain only images.")), null)
  assert.equal(
    hookOutput(env, {
      hook_event_name: "PostToolUse",
      tool_name: "mcp__claude-in-chrome__tabs_context_mcp",
      tool_input: {},
      tool_response: [{ type: "text", text: '{"tabs":[]}' }],
    }),
    null,
  )
})

test("moves a single stale pin to the single unclaimed browser and records the old id", t => {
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
        chrome: { deviceId: LIVE_CHROME, hosts: ["example.com"] },
        "chrome-viewer": { deviceId: OLD_VIEWER, hosts: [] },
      },
    },
  })
  const context = runHook(
    env,
    failure("select_browser", `No connected browser has deviceId "${OLD_VIEWER}". Call list_connected_browsers.`, {
      deviceId: OLD_VIEWER,
    }),
  )
  assert.match(context, new RegExp(`select_browser.*${NEW_VIEWER}`))
  const pin = loadPins(pinsFile).profiles["chrome-viewer"]
  assert.equal(pin.deviceId, NEW_VIEWER)
  assert.deepEqual(pin.previousDeviceIds, [OLD_VIEWER])
  assert.equal(pin.orgId, "org-personal")
})

test("leaves pins alone and asks for a Chrome profile, never a browser, when the stale pin cannot be matched", t => {
  const pins = {
    profiles: {
      chrome: { deviceId: LIVE_CHROME, hosts: ["example.com"] },
      "chrome-viewer": { deviceId: OLD_VIEWER, hosts: [] },
      aside: { deviceId: "00000000-0000-4000-8000-0000000000ff", hosts: [] },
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
    localState: twoProfiles,
  })
  const context = runHook(env, failure("select_browser", `No connected browser has deviceId "${OLD_VIEWER}".`))
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)
  assert.match(context, /do not follow the tool's hint to use AskUserQuestion/)
  assert.match(context, /'Private' \/ 'Work'/)
  assert.doesNotMatch(context, /Browser \d/)
  assert.doesNotMatch(context, new RegExp(NEW_VIEWER))
})

test("a stale pin with several candidates gets probe steps, and the probe answer repairs it", t => {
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
  const context = runHook(env, failure("select_browser", `No connected browser has deviceId "${OLD_VIEWER}".`))
  assert.match(context, /Do not ask the owner to choose between browsers/)
  assert.match(context, /javascript_tool/)
  assert.match(context, new RegExp(`${WORK_BROWSER}, ${LIVE_CHROME}|${LIVE_CHROME}, ${WORK_BROWSER}`))
  assert.doesNotMatch(context, /Browser \d/)
  assert.doesNotMatch(context, /@example\.com/)
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)

  const salt = capture(context, /--salt ([0-9a-f]+)/)[1]
  const seen = {
    [WORK_BROWSER]: [accountHash(salt, WORK_ACCOUNT)],
    [LIVE_CHROME]: [accountHash(salt, PRIVATE_ACCOUNT)],
  }
  const command = capture(context, /run: bun "([^"]+)" resolve/)[1]
  const run = spawnSync(
    process.execPath,
    [command, "resolve", "--profile", "work", "--salt", salt, "--seen", JSON.stringify(seen)],
    { encoding: "utf8", timeout: 20000, env },
  )
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout), { status: "repaired", deviceId: WORK_BROWSER, pin: "work", reason: "probe" })
  const pin = loadPins(pinsFile).profiles.work
  assert.equal(pin.deviceId, WORK_BROWSER)
  assert.deepEqual(pin.previousDeviceIds, [OLD_VIEWER])
})

test("selects the owner pin for the target host when several browsers are connected", t => {
  const { env } = sandbox(t, {
    accounts: {
      "": {
        ...personal,
        browsers: [
          { name: "Browser 1", deviceId: WORK_BROWSER },
          { name: "Browser 2", deviceId: LIVE_CHROME },
        ],
      },
    },
    pins: { profiles: { chrome: { deviceId: LIVE_CHROME, orgId: "org-personal", hosts: ["example.com"] } } },
  })
  const context = runHook(env, unselected("https://app.example.com/live"))
  assert.match(context, new RegExp(`select_browser.*${LIVE_CHROME}`))
  assert.match(context, /chrome/)
})

test("without a target URL, selects the default pin for this session's Claude org", t => {
  const pins = {
    default: { "org-work": "work", "*": "private" },
    profiles: {
      private: { deviceId: LIVE_CHROME, orgId: "org-personal", hosts: ["example.com"] },
      work: { deviceId: WORK_BROWSER, orgId: "org-work", hosts: [] },
    },
  }
  const { env } = sandbox(t, { accounts: { "": { ...work, browsers: twoBrowsers } }, pins })
  const context = runHook(env, unselected(undefined))
  assert.match(context, new RegExp(`select_browser.*${WORK_BROWSER}`))
})

test("does not select a live pin that was confirmed under another Claude org", t => {
  const pins = { profiles: { chrome: { deviceId: LIVE_CHROME, orgId: "org-work", hosts: ["example.com"] } } }
  const { env, pinsFile } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } }, pins })
  const context = runHook(env, unselected("https://app.example.com/live"))
  assert.doesNotMatch(context, /call select_browser with deviceId/i)
  assert.match(context, /org-work/)
  assert.match(context, /Personal/)
  assert.match(context, new RegExp(`--remember chrome ${LIVE_CHROME}`))
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)
})

test("does not use a live pin that records no Claude org, and asks for its Chrome profile", t => {
  const pins = { profiles: { chrome: { deviceId: LIVE_CHROME, hosts: ["example.com"] } } }
  const { env, pinsFile } = sandbox(t, {
    accounts: { "": { ...personal, browsers: twoBrowsers } },
    pins,
    localState: twoProfiles,
  })
  const context = runHook(env, unselected("https://app.example.com/live"))
  assert.doesNotMatch(context, /instead of asking|without asking/)
  assert.match(context, /Which Chrome profile is pin 'chrome' for \('Private' \/ 'Work'\)/)
  assert.doesNotMatch(context, /Browser \d/)
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)

  // The owner's answer is recorded by the command the advice names, and the next resolve probes.
  const [, pinsCli, pin] = capture(context, /bun "([^"]+)" set-profile (\S+) /)
  const set = spawnSync(process.execPath, [pinsCli, "set-profile", pin, "Work"], { encoding: "utf8", env })
  assert.equal(set.status, 0, set.stderr)
  const next = spawnSync(process.execPath, [pinsCli, "resolve", "--profile", pin], { encoding: "utf8", env })
  assert.equal(next.status, 3, next.stderr)
  assert.deepEqual(JSON.parse(next.stdout).candidates, [LIVE_CHROME])
})

test("with no pin for the target, asks for a Chrome profile and not for one of the listed browsers", t => {
  const { env } = sandbox(t, {
    accounts: { "": { ...personal, browsers: twoBrowsers } },
    pins: { profiles: {} },
    localState: twoProfiles,
  })
  const first = runHook(env, unselected("https://app.example.com/live"))
  assert.match(first, /do not follow the tool's hint to use AskUserQuestion/)
  assert.match(first, /'Private' \/ 'Work'/)
  assert.doesNotMatch(first, /Browser \d/)
  const again = runHook(env, unselected("https://app.example.com/live"))
  assert.match(again, /BLOCKED/)
  assert.match(again, /Name the Chrome profile, not a 'Browser N' entry/)
})

test("resolves no pin, connected or stale, while this session's Claude org is unknown", t => {
  const noOrg = { auth: { ...personal.auth, orgId: undefined }, browsers: [{ name: "Laptop", deviceId: LIVE_CHROME }] }
  for (const deviceId of [LIVE_CHROME, OLD_VIEWER]) {
    const pins = { profiles: { chrome: { deviceId, browser: "Laptop", orgId: "org-work", hosts: ["example.com"] } } }
    const { env, pinsFile } = sandbox(t, { accounts: { "": noOrg }, pins })
    const context = runHook(env, unselected("https://app.example.com/live"))
    assert.doesNotMatch(context, /call select_browser with/i)
    assert.match(context, /claude auth status/)
    assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)
  }
})

test("a pin recorded with --remember for a generated browser name is selected on the next run", t => {
  const { env, pinsFile } = sandbox(t, {
    accounts: { "": { ...personal, browsers: twoBrowsers } },
    pins: { profiles: { chrome: { hosts: ["example.com"] } } },
  })
  const run = spawnSync(process.execPath, [cli, "--remember", "chrome", LIVE_CHROME], {
    encoding: "utf8",
    timeout: 20000,
    env,
  })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(loadPins(pinsFile).profiles.chrome.browser, undefined)
  const context = runHook(env, unselected("https://app.example.com/live"))
  assert.match(context, new RegExp(`call select_browser with deviceId ${LIVE_CHROME}`))
})

test("launches Chrome in the background when it is not running and asks for a retry", t => {
  const { env, launched } = sandbox(t, {
    accounts: { "": { ...personal, browsers: [{ name: "Browser 1", deviceId: LIVE_CHROME }] } },
    chromeRunning: false,
  })
  const context = runHook(env, {
    hook_event_name: "PostToolUse",
    tool_name: "mcp__claude-in-chrome__tabs_context_mcp",
    tool_input: {},
    tool_response: [
      {
        type: "text",
        text: "⚠️ **Claude in Chrome is not connected**\n\nThe Chrome extension isn't reachable right now.",
      },
    ],
  })
  assert.ok(existsSync(launched), "Chrome was not launched")
  assert.match(readFileSync(launched, "utf8"), /-g -a Google Chrome/)
  assert.match(context, /[Rr]etry/)
})

test("names the other Orca account that can see a browser when this one sees none", t => {
  const dir = mkdtempSync(join(tmpdir(), "chrome-recover-profiles-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const current = join(dir, "claude-profiles", "p-work", "home")
  const other = join(dir, "claude-profiles", "p-personal", "home")
  const { env } = sandbox(t, {
    accounts: {
      [current]: { ...work, browsers: [] },
      [other]: { ...personal, browsers: [{ name: "Browser 2", deviceId: LIVE_CHROME }] },
    },
  })
  const context = runHook(
    { ...env, CLAUDE_CONFIG_DIR: current, CLAUDE_PROFILES_ROOT: join(dir, "claude-profiles") },
    failure(
      "tabs_context_mcp",
      "Browser extension is not connected. Please ensure the Claude browser extension is installed and running.",
    ),
  )
  assert.match(context, /Work/)
  assert.match(context, /Personal/)
  assert.match(context, new RegExp(other.replaceAll("/", "\\/")))
})

test("never moves a pin whose browser is connected to another Claude account", t => {
  const dir = mkdtempSync(join(tmpdir(), "chrome-recover-profiles-"))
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
  const context = runHook(
    { ...env, CLAUDE_CONFIG_DIR: current, CLAUDE_PROFILES_ROOT: join(dir, "claude-profiles") },
    failure("select_browser", `No connected browser has deviceId "${LIVE_CHROME}".`),
  )
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)
  assert.doesNotMatch(context, new RegExp(`select_browser with deviceId ${WORK_BROWSER}`))
  assert.match(context, /another Claude account/)
  assert.match(context, /Personal/)
})

const unresponsive = failure("navigate", "The Chrome extension did not respond in time. It may be offline or asleep.", {
  url: "https://app.example.com/live",
})
const pageRead = {
  hook_event_name: "PostToolUse",
  tool_name: "mcp__claude-in-chrome__get_page_text",
  tool_input: {},
  tool_response: [{ type: "text", text: "page text" }],
}
const inventoryRead = {
  hook_event_name: "PostToolUse",
  tool_name: "mcp__claude-in-chrome__list_connected_browsers",
  tool_input: {},
  tool_response: [{ type: "text", text: "[]" }],
}

test("the second identical failure in a session is BLOCKED with one line to ask the owner", t => {
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } } })
  const first = runHook(env, unresponsive)
  assert.match(first, /Retry once/)
  assert.doesNotMatch(first, /BLOCKED/)
  for (const again of [runHook(env, unresponsive), runHook(env, unresponsive)]) {
    assert.match(again, /^Claude in Chrome BLOCKED \(unresponsive/)
    assert.match(again, /Ask the owner: .*side panel/)
    assert.match(again, /did not respond in time/)
    assert.doesNotMatch(again, /[Rr]etry (once|now|the same)/)
  }
})

test("failures are counted per session and per kind", t => {
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } } })
  runHook(env, unresponsive)
  assert.doesNotMatch(runHook(env, { ...unresponsive, session_id: "s2" }), /BLOCKED/)
  assert.doesNotMatch(runHook(env, unselected("https://app.example.com/live")), /BLOCKED/)
  assert.match(runHook(env, unresponsive), /BLOCKED/)
})

test("a page call that works clears the count, a connection listing does not", t => {
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } } })
  runHook(env, unresponsive)
  hookOutput(env, inventoryRead)
  assert.match(runHook(env, unresponsive), /BLOCKED/)
  hookOutput(env, pageRead)
  assert.doesNotMatch(runHook(env, unresponsive), /BLOCKED/)
})

test("--error counts failures only when the caller names its session", t => {
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } } })
  const run = (...extra: string[]) =>
    spawnSync(process.execPath, [cli, "--error", unresponsive.error, ...extra], {
      encoding: "utf8",
      timeout: 20000,
      env,
    }).stdout
  assert.doesNotMatch(run(), /BLOCKED/)
  assert.doesNotMatch(run(), /BLOCKED/)
  assert.doesNotMatch(run("--session", "codex-1"), /BLOCKED/)
  assert.match(run("--session", "codex-1"), /BLOCKED/)
})

test("an owner answer recorded with --remember lets the same failure be diagnosed again", t => {
  const { env } = sandbox(t, {
    accounts: { "": { ...personal, browsers: twoBrowsers } },
    pins: { profiles: { chrome: { hosts: ["example.com"] } } },
  })
  runHook(env, unselected("https://app.example.com/live"))
  const run = spawnSync(process.execPath, [cli, "--remember", "chrome", LIVE_CHROME], { encoding: "utf8", env })
  assert.equal(run.status, 0, run.stderr)
  const context = runHook(env, unselected("https://app.example.com/live"))
  assert.doesNotMatch(context, /BLOCKED/)
  assert.match(context, new RegExp(`call select_browser with deviceId ${LIVE_CHROME}`))
})

test("--remember records a confirmed browser for a pin", t => {
  const { env, pinsFile } = sandbox(t, {
    accounts: { "": { ...personal, browsers: [{ name: "Browser 1", deviceId: NEW_VIEWER }] } },
    pins: { profiles: { "chrome-viewer": { deviceId: OLD_VIEWER, hosts: [] } } },
  })
  const run = spawnSync(process.execPath, [cli, "--remember", "chrome-viewer", NEW_VIEWER], {
    encoding: "utf8",
    timeout: 20000,
    env,
  })
  assert.equal(run.status, 0, run.stderr)
  const pin = loadPins(pinsFile).profiles["chrome-viewer"]
  assert.equal(pin.deviceId, NEW_VIEWER)
  assert.deepEqual(pin.previousDeviceIds, [OLD_VIEWER])
  assert.equal(pin.orgId, "org-personal")
  const missing = spawnSync(process.execPath, [cli, "--remember", "chrome-viewer", WORK_BROWSER], {
    encoding: "utf8",
    timeout: 20000,
    env,
  })
  assert.notEqual(missing.status, 0, "a device this account cannot see must not be recorded")
})
