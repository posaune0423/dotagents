import assert from "node:assert/strict"
import { test } from "node:test"

import { codexAccountId, launchCommand, listedPath, parseResolution, workspacePath } from "./routing.js"

test("listedPath finds a local workspace by id and skips remote ones", () => {
  const workspaces = [
    { id: "folder:a", path: "/w/a", hostId: null },
    { id: "folder:b", path: "/w/b", hostId: "local" },
    { id: "folder:c", path: "/w/c", hostId: "ssh:box" },
  ]
  assert.equal(listedPath(workspaces, "folder:a"), "/w/a")
  assert.equal(listedPath(workspaces, "folder:b"), "/w/b")
  assert.equal(listedPath(workspaces, "folder:c"), null)
  assert.equal(listedPath(workspaces, "folder:x"), null)
})

const CLIENT = {
  account: "client",
  claude: "/Users/me/Library/Application Support/orca/claude-profiles/fixture-claude/home",
  codex: "/Users/me/Library/Application Support/orca/codex-accounts/fixture-codex/home",
}

test("parseResolution reads the resolver's key=value lines", () => {
  const out = `account=client\nclaude=${CLIENT.claude}\ncodex=${CLIENT.codex}\n`
  assert.deepEqual(parseResolution(out), CLIENT)
  assert.deepEqual(parseResolution("account=partial\ncodex=/x=y\n"), { account: "partial", codex: "/x=y" })
  assert.equal(parseResolution(""), null)
})

test("workspacePath takes the path after the repo id", () => {
  assert.equal(
    workspacePath("16c434c6::/Users/me/orca/workspaces/widget/be-2"),
    "/Users/me/orca/workspaces/widget/be-2",
  )
  assert.equal(workspacePath("identity:wt2:local:622e89bf"), null)
  assert.equal(workspacePath(null), null)
})

test("launchCommand prefixes both directories so nested agents follow", () => {
  assert.equal(
    launchCommand("claude", "claude '--chrome'", CLIENT),
    `CLAUDE_CONFIG_DIR='${CLIENT.claude}' ORCA_CLAUDE_INJECTED_CONFIG_DIR= ` +
      `CODEX_HOME='${CLIENT.codex}' ORCA_CODEX_HOME='${CLIENT.codex}' claude '--chrome'`,
  )
  assert.equal(
    launchCommand("codex", "codex '-c' 'x=1'", { account: "p", codex: "/c" }),
    "CODEX_HOME='/c' ORCA_CODEX_HOME='/c' codex '-c' 'x=1'",
  )
})

test("launchCommand leaves other agents and empty resolutions alone", () => {
  assert.equal(launchCommand("opencode", "opencode", CLIENT), null)
  assert.equal(launchCommand("claude", "claude", null), null)
  assert.equal(launchCommand("claude", "claude", { account: "empty" }), null)
})

test("launchCommand refuses a directory it cannot quote", () => {
  assert.equal(launchCommand("claude", "claude", { account: "x", claude: "/it's" }), null)
})

test("codexAccountId reads the id only from an Orca-managed Codex home", () => {
  assert.equal(codexAccountId(CLIENT), "fixture-codex")
  assert.equal(codexAccountId({ account: "own", claude: CLIENT.claude, codex: "/Users/me/.codex" }), null)
  assert.equal(codexAccountId({ account: "partial", claude: CLIENT.claude }), null)
  assert.equal(codexAccountId(null), null)
})
