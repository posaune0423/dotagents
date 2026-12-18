// Shared fixtures: a fake `claude` CLI, fake `pgrep` / `open`, and a throwaway pin map.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"

export const OLD_VIEWER = "00000000-0000-4000-8000-000000000001"
export const LIVE_CHROME = "00000000-0000-4000-8000-000000000002"
export const NEW_VIEWER = "00000000-0000-4000-8000-000000000003"
export const WORK_BROWSER = "00000000-0000-4000-8000-000000000004"

// A fake `claude` that answers `auth status` and the Claude in Chrome MCP inventory
// per CLAUDE_CONFIG_DIR, plus fake `pgrep` / `open` that record whether Chrome was launched.
// `localState` is written as Chrome's Local State; without it the file is absent, so tests never read real profiles.
export function sandbox(
  t: import("node:test").TestContext,
  {
    accounts,
    chromeRunning = true,
    pins,
    localState,
  }: { accounts: Record<string, object>; chromeRunning?: boolean; pins?: object; localState?: object },
) {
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
  const localStateFile = join(dir, "Local State")
  if (localState) writeFileSync(localStateFile, JSON.stringify(localState))
  const inherited = { ...process.env }
  delete inherited.CLAUDE_CONFIG_DIR
  const env = {
    ...inherited,
    PATH: `${bin}:${process.env.PATH}`,
    STUB_ACCOUNTS: JSON.stringify(accounts),
    BROWSER_PROFILES_FILE: pinsFile,
    CHROME_LOCAL_STATE: localStateFile,
    CLAUDE_PROFILES_ROOT: profilesRoot,
    CHROME_RECOVER_STATE_DIR: join(dir, "state"),
    CHROME_RECOVER_WAIT_MS: "0",
    CHROME_RECOVER_FORCE_PLATFORM: "darwin",
  }
  return { dir, env, pinsFile, launched, profilesRoot }
}

export const personal = {
  auth: {
    loggedIn: true,
    authMethod: "claude.ai",
    email: "me@example.org",
    orgId: "org-personal",
    orgName: "Personal",
  },
}
export const work = {
  auth: { loggedIn: true, authMethod: "claude.ai", email: "me@example.org", orgId: "org-work", orgName: "Work" },
}

export const twoBrowsers = [
  { name: "Browser 1", deviceId: WORK_BROWSER },
  { name: "Browser 2", deviceId: LIVE_CHROME },
]

// Two Chrome profiles, each signed in to its own (dummy) Google account.
export const PRIVATE_ACCOUNT = "private.owner@example.com"
export const WORK_ACCOUNT = "work.owner@example.com"
export const twoProfiles = {
  profile: {
    info_cache: {
      Default: { name: "Private", user_name: PRIVATE_ACCOUNT },
      "Profile 1": { name: "Work", user_name: WORK_ACCOUNT },
    },
  },
}
