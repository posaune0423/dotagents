// Runs the worker as Orca would, with stub resolver and Orca CLI scripts in place of the real ones.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, mockHost, mountWorker, test } from "orca/testing"

import * as main from "./worker.js"

const CLIENT_CLAUDE = "/x/orca/claude-profiles/client-id/home"
const CLIENT_CODEX = "/x/orca/codex-accounts/team-id/home"

function stubs() {
  const dir = mkdtempSync(join(tmpdir(), "account-router-"))
  const resolver = join(dir, "resolver.sh")
  const cli = join(dir, "orca")
  const log = join(dir, "cli.log")
  // Routes any path containing /widget/ to client, everything else to nothing.
  writeFileSync(
    resolver,
    `#!/bin/sh
case "$2" in */widget/*) printf 'account=client\\nclaude=${CLIENT_CLAUDE}\\ncodex=${CLIENT_CODEX}\\n' ;; esac
`,
  )
  const failFlag = join(dir, "fail")
  // Fails while the flag file exists, so a test can simulate `orca account select` erroring.
  writeFileSync(cli, `#!/bin/sh\n[ -e "${failFlag}" ] && exit 1\necho "$*" >> "${log}"\n`)
  chmodSync(resolver, 0o755)
  chmodSync(cli, 0o755)
  process.env.AGENT_ACCOUNT_RESOLVER = resolver
  process.env.AGENT_ACCOUNT_ORCA_CLI = cli
  const calls = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n")
    } catch {
      return []
    }
  }
  const failCli = on => (on ? writeFileSync(failFlag, "") : rmSync(failFlag, { force: true }))
  return { calls, failCli, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const launch = (agent, workspaceId, command) => ({
  agent,
  workspaceId,
  workspaceKind: "worktree",
  command,
  env: {},
})

test("prefixes the routed account onto agent launches in a mapped workspace", async () => {
  const { cleanup } = stubs()
  const worker = await mountWorker(main, { hooks: ["agent.launch.before"] })
  const event = launch("claude", "repo::/w/widget/be-2", "claude '--chrome'")
  assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), {
    kind: "continue",
    event: {
      ...event,
      command:
        `CLAUDE_CONFIG_DIR='${CLIENT_CLAUDE}' ORCA_CLAUDE_INJECTED_CONFIG_DIR= ` +
        `CODEX_HOME='${CLIENT_CODEX}' ORCA_CODEX_HOME='${CLIENT_CODEX}' claude '--chrome'`,
    },
  })
  await worker.deactivate()
  cleanup()
})

test("passes launches it cannot route unchanged", async () => {
  const { cleanup } = stubs()
  const worker = await mountWorker(main, { hooks: ["agent.launch.before"] })
  for (const event of [
    launch("claude", "repo::/w/personal/app", "claude"),
    launch("claude", null, "claude"),
    launch("opencode", "repo::/w/widget/be-2", "opencode"),
  ]) {
    const result = await worker.hooks.fire("agent.launch.before", event)
    assert.equal(result.kind, "continue")
    assert.equal(result.event.command, event.command)
  }
  await worker.deactivate()
  cleanup()
})

// Every focus says "main" on "main", as main checkouts of different repos do: only the id tells them apart.
const focusOn =
  worker =>
  (workspaceId, terminals = []) =>
    worker.emit("workspace.changed", { context: { workspaceId, displayName: "main", branch: "main", terminals } })

test("selects the focused workspace's Codex account once per workspace", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { events: ["workspace.changed"] })
  const focus = focusOn(worker)

  await focus("repo-a::/w/widget/be")
  await focus("repo-a::/w/widget/be", [{ id: "t1" }])
  await focus("repo-b::/w/personal/app")
  assert.deepEqual(calls(), ["account select --agent codex --account team-id --json"])
  await worker.deactivate()
  cleanup()
})

test("selects again when focus returns to a workspace after another one", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { events: ["workspace.changed"] })
  const focus = focusOn(worker)

  await focus("repo-a::/w/widget/be")
  await focus("repo-c::/w/widget/web")
  await focus("repo-a::/w/widget/be")
  assert.equal(calls().length, 3)
  await worker.deactivate()
  cleanup()
})

// Folder workspaces carry `folder:<id>` ids with no path; Orca's workspace list holds the path.
const folderHost = () =>
  mockHost({
    capabilities: ["workspace:read"],
    results: {
      "workspace.list": {
        truncated: false,
        workspaces: [
          { id: "folder:f1", kind: "folder", name: "Bot", path: "/w/widget/bot", branch: null, hostId: null },
        ],
      },
    },
  })

test("selects only Codex when focus moves to a mapped folder workspace", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { host: folderHost(), events: ["workspace.changed"] })
  await focusOn(worker)("folder:f1")
  assert.deepEqual(calls(), ["account select --agent codex --account team-id --json"])
  await worker.deactivate()
  cleanup()
})

test("routes both agents' launches in a folder workspace through Orca's workspace list", async () => {
  const { cleanup } = stubs()
  const worker = await mountWorker(main, { host: folderHost(), hooks: ["agent.launch.before"] })
  for (const agent of ["claude", "codex"]) {
    const event = launch(agent, "folder:f1", agent)
    assert.deepEqual(await worker.hooks.fire("agent.launch.before", event), {
      kind: "continue",
      event: {
        ...event,
        command:
          `CLAUDE_CONFIG_DIR='${CLIENT_CLAUDE}' ORCA_CLAUDE_INJECTED_CONFIG_DIR= ` +
          `CODEX_HOME='${CLIENT_CODEX}' ORCA_CODEX_HOME='${CLIENT_CODEX}' ${agent}`,
      },
    })
  }
  await worker.deactivate()
  cleanup()
})

test("ignores focus that names no local workspace path", async () => {
  const { calls, cleanup } = stubs()
  const worker = await mountWorker(main, { host: folderHost(), events: ["workspace.changed"] })
  await worker.emit("workspace.changed", { context: null })
  await worker.emit("workspace.changed", { context: { displayName: "main", branch: "main", terminals: [] } })
  await focusOn(worker)("folder:gone")
  assert.deepEqual(calls(), [])
  await worker.deactivate()
  cleanup()
})

test("retries the selection for the same workspace after a failed select", async () => {
  const { calls, failCli, cleanup } = stubs()
  const worker = await mountWorker(main, { events: ["workspace.changed"] })
  const focus = () => focusOn(worker)("repo-a::/w/widget/be")

  failCli(true)
  await focus()
  assert.deepEqual(calls(), [])
  failCli(false)
  await focus()
  assert.deepEqual(calls(), ["account select --agent codex --account team-id --json"])
  await worker.deactivate()
  cleanup()
})
