import { parseArgs } from "node:util"

function run(args: string[]) {
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 15_000 })
  return {
    ok: result.success,
    output: result.stdout.toString().trim(),
    error: result.stderr.toString().trim(),
  }
}

const { values } = parseArgs({
  options: { bot: { type: "string" }, pr: { type: "string" }, dispatch: { type: "string" } },
})
const prArg = values.pr ? [values.pr] : []
const metadata = run(["gh", "pr", "view", ...prArg, "--json", "url,headRefOid,state"])
if (!metadata.ok) throw new Error(metadata.error || "Could not read the pull request.")

const pr = JSON.parse(metadata.output) as { url: string; headRefOid: string; state: string }
const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)$/.exec(pr.url)
if (!match || !/^[0-9a-f]{40}$/.test(pr.headRefOid)) throw new Error("Could not identify the GitHub PR and head.")
const subject = `${match[1]}#${match[2]}`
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
} else if (checks.some(check => check.bucket === "fail" || check.bucket === "cancel")) {
  console.log(
    "Read the failure log with gh run view <run-id> --log-failed. After a fix, push and run this command again.",
  )
} else if (checks.length && checks.every(check => check.bucket === "pass" || check.bucket === "skipping")) {
  console.log("Checks are complete. Report the result and end the turn unless review or merge work is in scope.")
} else {
  let registered = false
  if (values.bot) {
    if (values.dispatch && !/^ctx_[a-z0-9]+$/.test(values.dispatch)) throw new Error("Invalid Orca dispatch ID.")
    const prompt = [
      `Read the current CI checks for ${pr.url} once. This wait was registered for ${pr.headRefOid}.`,
      "Report the result in this chat. If the head has moved, report the current head and its status.",
      values.dispatch &&
        `If checks failed on the registered head, mail the worker with orca orchestration send --to dispatch:${values.dispatch} --type handoff --subject "CI failed" --body "<PR URL, head, and failure details>".`,
    ]
      .filter(Boolean)
      .join(" ")
    const wait = run([
      "orca",
      "automations",
      "create",
      "--name",
      `CI ${subject} ${pr.headRefOid.slice(0, 8)}`,
      "--bot",
      values.bot,
      "--once",
      "--on",
      `github.ci_finished subject=${subject}`,
      "--results-to",
      "chat",
      "--prompt",
      prompt,
    ])
    registered = wait.ok
    if (registered) console.log(wait.output)
    else console.error(wait.error || wait.output || "Could not register the Orca wait.")
  }
  if (registered) {
    console.log("CI wake-up registered. Report the handoff and end the turn.")
  } else {
    console.log(
      "Orca worker: report the PR, head, and pending CI to the coordinator with worker_done and end the turn.",
    )
    console.log(
      `Claude Code with completion notifications: run gh pr checks ${pr.url} --watch once with run_in_background: true, then end the turn.`,
    )
    console.log("Other sessions: report the current status and end the turn.")
  }
}
