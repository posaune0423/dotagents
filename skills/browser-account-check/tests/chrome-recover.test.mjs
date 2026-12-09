import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import test from "node:test"
import { fileURLToPath, URL } from "node:url"

const cli = fileURLToPath(new URL("../scripts/chrome-recover.mjs", import.meta.url))

const OLD_VIEWER = "00000000-0000-4000-8000-000000000001"
const LIVE_CHROME = "00000000-0000-4000-8000-000000000002"
const NEW_VIEWER = "00000000-0000-4000-8000-000000000003"
const WORK_BROWSER = "00000000-0000-4000-8000-000000000004"

// A fake `claude` that answers `auth status` and the Claude in Chrome MCP inventory
// per CLAUDE_CONFIG_DIR, plus fake `pgrep` / `open` that record whether Chrome was launched.
function sandbox(t, { accounts, chromeRunning = true, pins }) {
  const dir = mkdtempSync(join(tmpdir(), "chrome-recover-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = join(dir, "bin")
  mkdirSync(bin)
  writeFileSync(
    join(bin, "claude"),
    `#!/usr/bin/env node
const accounts = JSON.parse(process.env.STUB_ACCOUNTS)
const account = accounts[process.env.CLAUDE_CONFIG_DIR || ""] || { auth: { loggedIn: false }, browsers: [] }
if (process.argv.slice(2).join(" ") === "auth status --json") {
  console.log(JSON.stringify(account.auth))
} else if (process.argv[2] === "--claude-in-chrome-mcp") {
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line)
    if (method === "notifications/initialized") return
    let result
    if (method === "initialize") result = { protocolVersion: params.protocolVersion, serverInfo: { name: "Claude in Chrome" } }
    else if (method === "tools/list") result = { tools: [{ name: "list_connected_browsers" }] }
    else if (method === "tools/call") result = { content: [{ type: "text", text: JSON.stringify(account.browsers) }] }
    else process.exit(1)
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
  })
} else process.exit(1)
`,
    { mode: 0o755 },
  )
  const launched = join(dir, "launched")
  writeFileSync(join(bin, "pgrep"), `#!/bin/sh\n[ -f "${launched}" ] && exit 0\nexit ${chromeRunning ? 0 : 1}\n`, {
    mode: 0o755,
  })
  writeFileSync(join(bin, "open"), `#!/bin/sh\necho "$@" > "${launched}"\n`, { mode: 0o755 })
  const profilesRoot = join(dir, "claude-profiles")
  for (const configDir of Object.keys(accounts)) if (configDir) mkdirSync(configDir, { recursive: true })
  const pinsFile = join(dir, "browser-profiles.json")
  if (pins) writeFileSync(pinsFile, JSON.stringify(pins, null, 2))
  const inherited = { ...process.env }
  delete inherited.CLAUDE_CONFIG_DIR
  const env = {
    ...inherited,
    PATH: `${bin}:${process.env.PATH}`,
    STUB_ACCOUNTS: JSON.stringify(accounts),
    BROWSER_PROFILES_FILE: pinsFile,
    CLAUDE_PROFILES_ROOT: profilesRoot,
    CHROME_RECOVER_STATE_DIR: join(dir, "state"),
    CHROME_RECOVER_WAIT_MS: "0",
    CHROME_RECOVER_FORCE_PLATFORM: "darwin",
  }
  return { dir, env, pinsFile, launched, profilesRoot }
}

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

const twoBrowsers = [
  { name: "Browser 1", deviceId: WORK_BROWSER },
  { name: "Browser 2", deviceId: LIVE_CHROME },
]

const personal = {
  auth: {
    loggedIn: true,
    authMethod: "claude.ai",
    email: "me@example.org",
    orgId: "org-personal",
    orgName: "Personal",
  },
}
const work = {
  auth: { loggedIn: true, authMethod: "claude.ai", email: "me@example.org", orgId: "org-work", orgName: "Work" },
}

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
