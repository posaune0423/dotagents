import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import test from "node:test"
import { fileURLToPath, URL } from "node:url"

import { LIVE_CHROME, NEW_VIEWER, OLD_VIEWER, WORK_BROWSER, personal, sandbox, twoBrowsers, work } from "./sandbox.mjs"

const cli = fileURLToPath(new URL("../scripts/chrome-recover.mjs", import.meta.url))

function runHook(env, payload) {
  const run = spawnSync(process.execPath, [cli, "--hook"], {
    input: JSON.stringify({ session_id: "s1", ...payload }),
    encoding: "utf8",
    timeout: 20000,
    env,
  })
  assert.equal(run.status, 0, run.stderr)
  if (!run.stdout.trim()) return null
  const out = JSON.parse(run.stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, payload.hook_event_name)
  return out.hookSpecificOutput.additionalContext
}

const failure = (tool, error, input = {}) => ({
  hook_event_name: "PostToolUseFailure",
  tool_name: `mcp__claude-in-chrome__${tool}`,
  tool_input: input,
  error,
})

const unselected = url =>
  failure(
    "navigate",
    "Multiple Chrome browsers are connected to this account and none has been selected for this session.",
    { url },
  )

test("ignores browser errors that are not about the connection", t => {
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: [] } } })
  assert.equal(runHook(env, failure("get_page_text", "No text content found. Page may contain only images.")), null)
  assert.equal(
    runHook(env, {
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
  const pin = JSON.parse(readFileSync(pinsFile, "utf8")).profiles["chrome-viewer"]
  assert.equal(pin.deviceId, NEW_VIEWER)
  assert.deepEqual(pin.previousDeviceIds, [OLD_VIEWER])
  assert.equal(pin.orgId, "org-personal")
})

test("leaves pins alone and asks once when the stale pin cannot be matched uniquely", t => {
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
  })
  const context = runHook(env, failure("select_browser", `No connected browser has deviceId "${OLD_VIEWER}".`))
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)
  assert.match(context, /AskUserQuestion/)
  assert.match(context, new RegExp(NEW_VIEWER))
  assert.match(context, /--remember chrome-viewer <deviceId>/)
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
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)
})

test("asks for confirmation before using a live pin that records no Claude org", t => {
  const pins = { profiles: { chrome: { deviceId: LIVE_CHROME, hosts: ["example.com"] } } }
  const { env, pinsFile } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } }, pins })
  const context = runHook(env, unselected("https://app.example.com/live"))
  assert.doesNotMatch(context, /instead of asking|without asking/)
  assert.match(context, /AskUserQuestion/)
  assert.match(context, new RegExp(`--remember chrome ${LIVE_CHROME}`))
  assert.deepEqual(JSON.parse(readFileSync(pinsFile, "utf8")), pins)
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
  assert.equal(JSON.parse(readFileSync(pinsFile, "utf8")).profiles.chrome.browser, undefined)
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
  runHook(env, inventoryRead)
  assert.match(runHook(env, unresponsive), /BLOCKED/)
  runHook(env, pageRead)
  assert.doesNotMatch(runHook(env, unresponsive), /BLOCKED/)
})

test("--error counts failures only when the caller names its session", t => {
  const { env } = sandbox(t, { accounts: { "": { ...personal, browsers: twoBrowsers } } })
  const run = (...extra) =>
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
  const pin = JSON.parse(readFileSync(pinsFile, "utf8")).profiles["chrome-viewer"]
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
