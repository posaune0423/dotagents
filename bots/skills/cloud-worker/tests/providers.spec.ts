import { expect, test } from "bun:test"
import { CodexEvents, claudeReceipt, failureStatus, providerArgs } from "../scripts/providers"

const commit = "a".repeat(40)
const repo = "owner/public-repo"
const thread = "12345678-1234-4234-9123-123456789abc"

function runCodex(exitCode: number, ...events: object[]) {
  const transport = new CodexEvents(repo, commit, () => {})
  for (const event of [{ type: "thread.started", thread_id: thread }, { type: "turn.started" }, ...events]) {
    transport.read(JSON.stringify(event))
  }
  return transport.finish(exitCode, "")
}

const final = {
  type: "item.completed",
  item: {
    type: "agent_message",
    phase: "final_answer",
    text: JSON.stringify({ repo, commit, taskStatus: "succeeded", result: "Found it." }),
  },
}

test("Codex requires an answer for the pinned checkout, a completed turn, and exit zero", () => {
  expect(runCodex(0, final, { type: "turn.completed" })).toEqual({
    status: "succeeded",
    taskStatus: "succeeded",
    collection: "verified",
    response: "Found it.",
  })
  expect(runCodex(1, final, { type: "turn.completed" }).status).toBe("interrupted")
  expect(runCodex(0, final).status).toBe("interrupted")
  expect(runCodex(0, { type: "turn.completed" }).status).toBe("unverified_result")
  expect(
    runCodex(
      0,
      { ...final, item: { ...final.item, text: final.item.text.replace(commit, "b".repeat(40)) } },
      { type: "turn.completed" },
    ),
  ).toEqual({ status: "unverified_result", detail: "commit_mismatch", observedCommit: "b".repeat(40) })
  expect(
    runCodex(
      0,
      { ...final, item: { ...final.item, text: JSON.stringify({ repo, commit, result: "I succeeded." }) } },
      { type: "turn.completed" },
    ),
  ).toEqual({
    status: "unverified_result",
    detail: "task_status_unverified",
    collection: "verified",
    response: "I succeeded.",
  })
})

test("failures distinguish usage limits, approval and execution failure", () => {
  for (const [message, status] of [
    ["You've hit your usage limit", "quota_exceeded"],
    ["The Cloud turn requires human approval", "approval_required"],
    ["Command failed", "failed"],
  ] as const) {
    expect(runCodex(1, { type: "turn.failed", error: { message } }).status).toBe(status)
  }
  const beforeReceipt = new CodexEvents(repo, commit, () => {})
  beforeReceipt.read(JSON.stringify({ type: "error", message: "The Cloud turn requires human approval" }))
  expect(beforeReceipt.finish(1, "")).toEqual({ status: "approval_required" })
})

test("Claude creation exposes a validated receipt but never a completed result", () => {
  const url = "https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ"
  expect(claudeReceipt(`View: ${url}?from=cli\n`)).toEqual({ id: "session_01HJKLMNOPQRSTUVWXYZ", url })
  expect(claudeReceipt(`View: ${String.fromCharCode(27)}[2G${url}\n`)?.url).toBe(url)
  const esc = String.fromCharCode(27)
  const bell = String.fromCharCode(7)
  expect(claudeReceipt(`${esc}]8;;${url}${bell}Open on the web${esc}]8;;${bell}\n`)?.url).toBe(url)
  expect(claudeReceipt(`View: ${url}\nSession ID: session_01Different12345\n`)).toBeNull()
  expect(failureStatus(`You've hit the weekly${String.fromCharCode(27)}[31m limit`)).toBe("quota_exceeded")
  expect(claudeReceipt(`View: https://untrusted.invalid/?x=${url}`)).toBeNull()
  expect(claudeReceipt("session_01HJKLMNOPQRSTUVWXYZ")).toBeNull()
})

test("provider commands select managed environments and treat the prompt as text", () => {
  const prompt = "$(touch /tmp/should-not-run)"
  for (const id of ["asenvcfg_example", "workspace~asenvcfg_example"]) {
    expect(providerArgs("codex", id, prompt)).toEqual({
      argv: ["codex", "exec", "--cloud", "--env", id, "--skip-git-repo-check", "--json", "-"],
      stdin: prompt,
    })
  }
  const claude = providerArgs("claude", "env_test", prompt)
  expect(claude.argv.at(-1)).toBe(prompt)
  expect(claude.argv).toContain(JSON.stringify({ remote: { defaultEnvironmentId: "env_test" } }))
})
