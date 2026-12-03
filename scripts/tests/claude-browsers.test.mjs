import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import test from "node:test"
import { fileURLToPath, URL } from "node:url"

const cli = fileURLToPath(new URL("../../skills/browser-account-check/scripts/claude-browsers.mjs", import.meta.url))

test("only a successful browser list establishes an inventory", t => {
  const bin = mkdtempSync(join(tmpdir(), "claude-inventory-"))
  t.after(() => rmSync(bin, { recursive: true, force: true }))
  writeFileSync(
    join(bin, "claude"),
    `#!/usr/bin/env node
if (process.argv.slice(2).join(" ") === "auth status --json") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "test@example.org" }))
} else if (process.argv[2] === "--claude-in-chrome-mcp") {
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line)
    if (method === "notifications/initialized") return
    let result
    if (method === "initialize") result = { protocolVersion: params.protocolVersion, serverInfo: { name: "Claude in Chrome" } }
    else if (method === "tools/list") result = { tools: [{ name: "list_connected_browsers" }] }
    else if (method === "tools/call" && params.name === "list_connected_browsers") result = JSON.parse(process.env.REPLY)
    else process.exit(1)
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
  })
} else process.exit(1)
`,
    { mode: 0o755 },
  )
  const content = list => [{ type: "text", text: JSON.stringify(list) }]
  const browser = { name: "Browser 1", deviceId: "abc", inUse: true }
  const other = { name: "Work", deviceId: "def", onThisComputer: true }
  for (const [reply, expected, browsers] of [
    [{ content: content([browser]) }, "connected", [browser]],
    [
      { content: [...content([browser, other]), { type: "text", text: "Choose a browser" }] },
      "connected",
      [browser, other],
    ],
    [{ content: content([]) }, "none", []],
    [{ isError: true, content: content([]) }, "unavailable", null],
    [{ content: content([{}]) }, "unavailable", null],
  ]) {
    const run = spawnSync(process.execPath, [cli], {
      encoding: "utf8",
      timeout: 5000,
      env: { ...process.env, PATH: bin + ":" + process.env.PATH, REPLY: JSON.stringify(reply) },
    })
    assert.equal(run.status, expected === "unavailable" ? 1 : 0, run.stderr)
    const inventory = JSON.parse(run.stdout)
    assert.equal(inventory.status, expected)
    assert.deepEqual(inventory.browsers, browsers)
    assert.equal(inventory.sessionAccount.email, "test@example.org")
  }
})
