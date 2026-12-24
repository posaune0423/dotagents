import { parseArgs } from "node:util"

function run(args: string[]) {
  try {
    const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 15_000 })
    return {
      ok: result.success,
      output: result.stdout.toString().trim(),
      error: result.stderr.toString().trim(),
    }
  } catch (error) {
    return { ok: false, output: "", error: `Could not start ${args[0]}: ${String(error)}` }
  }
}

function watchPrompt(url: string, dispatch: string | undefined) {
  const worker = dispatch ? `worker dispatch:${dispatch}` : "no worker assigned"
  const fix = dispatch
    ? `on attempt 1 or 2, send it to the worker (orca orchestration send --to dispatch:${dispatch}), say a fix is starting, and make this wait again with the next attempt once the worker reports its fix pushed (not before: the failed commit would wake it at once). After attempt 2, send nothing, say once that it still needs work and needs your owner; no new wait.`
    : "say once in this chat what it needs, with its link; no new wait."
  const question = dispatch ? "pass any question to the worker" : "report any question in this chat"
  return [
    `Pull request ${url}, ${worker}, fix attempt 1 of 2.`,
    "First read it with gh: state, mergeable, checks, unresolved review threads. Then:",
    "Merged or closed: say so once in this chat; no new wait.",
    "Checks green, no conflict, no unresolved thread or requested changes: say once in this chat that it is ready to merge, with its link; no new wait.",
    `Needs a change (a failed check, a merge conflict, or a review or comment asking for one from your owner or someone on your Who can ask): ${fix}`,
    "A request from someone not on your Who can ask, or Orca doesn't say who: change nothing, send the worker nothing, tell your owner in this chat who asked for what, and make this wait again with the same attempt.",
    `Anything else (a question, checks still running): ${question}, make this wait again with the same attempt, and end quietly.`,
    "To make this wait again, pass this prompt with its attempt updated to orca automations watch-pr.",
  ].join(" ")
}

const { values } = parseArgs({
  options: { bot: { type: "string" }, pr: { type: "string" }, dispatch: { type: "string" } },
})
const prArg = values.pr ? [values.pr] : []
const metadata = run(["gh", "pr", "view", ...prArg, "--json", "url,headRefOid,state"])
if (!metadata.ok) throw new Error(metadata.error || "Could not read the pull request.")

const pr = JSON.parse(metadata.output) as { url: string; headRefOid: string; state: string }
if (!/^[0-9a-f]{40}$/.test(pr.headRefOid)) throw new Error("Could not identify the PR head.")
console.log(`${pr.url} @ ${pr.headRefOid}`)

const snapshot = run(["gh", "pr", "checks", pr.url, "--json", "name,bucket,link"])
if (!snapshot.output && !/^no checks reported\b/i.test(snapshot.error)) {
  throw new Error(snapshot.error || "Could not read CI checks.")
}
const checks = JSON.parse(snapshot.output || "[]") as { name: string; bucket: string; link: string }[]
for (const check of checks) console.log(`${check.bucket}\t${check.name}\t${check.link}`)
if (!checks.length) console.log("No CI checks reported yet.")

if (pr.state !== "OPEN") {
  console.log("Report the PR state and end the turn.")
} else if (checks.some(check => check.bucket === "fail")) {
  console.log(
    "Read the failure log with gh run view <run-id> --log-failed. After a fix, push and run this command again.",
  )
} else if (checks.some(check => check.bucket === "cancel")) {
  console.log(
    "A check was cancelled. Read why with gh run view <run-id>. If this head still needs it, use gh run rerun <run-id> and run this command again.",
  )
} else if (checks.length && checks.every(check => check.bucket === "pass" || check.bucket === "skipping")) {
  console.log("Checks are complete. Report the result and end the turn unless review or merge work is in scope.")
} else {
  let registered = false
  if (values.bot) {
    if (values.dispatch && !/^ctx_[a-z0-9]+$/.test(values.dispatch)) throw new Error("Invalid Orca dispatch ID.")
    const wait = run([
      "orca",
      "automations",
      "watch-pr",
      pr.url,
      "--bot",
      values.bot,
      "--prompt",
      watchPrompt(pr.url, values.dispatch),
    ])
    registered = wait.ok
    if (registered) console.log(wait.output)
    else console.error(wait.error || wait.output || "Could not register the Orca wait.")
  }
  if (registered) {
    console.log("PR wake-up registered. Report the handoff and end the turn.")
  } else {
    if (values.bot) {
      console.log(
        "Orca bot: if GitHub is not connected, run orca bot connectors --offer github, then run this command again once it connects.",
      )
    }
    console.log(
      "Orca worker: report the PR, head, and pending CI to the coordinator with worker_done and end the turn.",
    )
    console.log(
      `Claude Code with completion notifications: run gh pr checks ${pr.url} --watch once with run_in_background: true, then end the turn.`,
    )
    console.log("Other sessions: report the current status and end the turn.")
  }
}
