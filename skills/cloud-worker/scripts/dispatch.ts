import { Database } from "bun:sqlite"
import { lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { parseArgs } from "node:util"
import { accountIdentity, capture, childEnvironment, readLines } from "./account"
import {
  claudeReceipt,
  CodexEvents,
  containsRestrictedText,
  failureStatus,
  object,
  parseObject,
  providerArgs,
  verifiedAnswer,
} from "./providers"
import type { Outcome, Provider, Remote } from "./providers"

type Request = {
  id: string
  provider: Provider
  repo: string
  ref: string
  commit: string
  bot: string
  item: number
  withSkills: boolean
}
type Destination = { botId: string; chatId: string; itemUid: string; sender: string }
type Route = {
  botId: string
  accountHome: string
  accountFingerprint: string
  environment: string
  verifiedUntil: number
}
type Notification = "claimed" | "sent" | "unconfirmed"
type Job = Request & {
  destination: Destination
  environment: string
  deadline: number
  launched: boolean
  cancelRequested?: true
  skills?: { revision: string; names: string[] }
  remote?: Remote
  outcome?: Outcome
  blockedBy?: string
  resultKey?: string
  receiptNotification?: Notification
  notification?: Notification
}

const sha = /^[a-f0-9]{40}$/
const identifier = /^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,95}$/
const slug = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,95}$/
const repoName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/
const refName = /^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,199}$/
const approvalFile = process.env.CLOUD_WORKER_CONFIG ?? join(homedir(), ".config", "dotagents", "cloud-worker.json")
const stateDirectory = process.env.CLOUD_WORKER_STATE ?? join(homedir(), ".local", "state", "dotagents", "cloud-worker")
const orca = Bun.which("orca") ?? "/Applications/Orca.app/Contents/Resources/bin/orca"

class Blocked extends Error {}

function required(value: string | undefined, pattern: RegExp, option: string) {
  if (!value || !pattern.test(value)) throw new Blocked(`Invalid or missing ${option}.`)
  return value
}

function providerName(value: string | undefined): Provider {
  if (value !== "codex" && value !== "claude") throw new Blocked("Use --provider codex or --provider claude.")
  return value
}

async function approvedRoute(request: Request): Promise<Route> {
  const stat = lstatSync(approvalFile, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Blocked("The owner must provide a local Cloud Worker approval file with mode 0600.")
  }
  const file = parseObject(await Bun.file(approvalFile).text())
  const routes = (Array.isArray(file.routes) ? file.routes : [])
    .map(object)
    .filter(
      route =>
        route.provider === request.provider &&
        route.bot === request.bot &&
        route.repo === request.repo &&
        route.ref === request.ref,
    )
  if (routes.length !== 1) throw new Blocked("No unique approval matches this provider, bot, repository and ref.")
  const route = routes[0]
  const { botId, accountHome, accountFingerprint, environment } = route
  const verifiedUntil = typeof route.verifiedUntil === "string" ? Date.parse(route.verifiedUntil) : NaN
  const environmentId =
    request.provider === "claude" ? /^env_[A-Za-z0-9_-]{3,100}$/ : /^[A-Za-z0-9_][A-Za-z0-9_~.-]{2,150}$/
  if (
    route.scope !== "personal-subscription" ||
    route.github !== "public-direct" ||
    route.includedUsage !== true ||
    !(verifiedUntil > Date.now()) ||
    typeof accountHome !== "string" ||
    !isAbsolute(accountHome) ||
    !lstatSync(accountHome, { throwIfNoEntry: false })?.isDirectory() ||
    typeof botId !== "string" ||
    !identifier.test(botId) ||
    typeof accountFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(accountFingerprint) ||
    typeof environment !== "string" ||
    !environmentId.test(environment)
  )
    throw new Blocked(
      "The approved personal Cloud environment, GitHub access or included allowance is missing or expired.",
    )
  return { botId, accountHome, accountFingerprint, environment, verifiedUntil }
}

class Jobs {
  private readonly db: Database

  constructor() {
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })
    const stat = lstatSync(stateDirectory)
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
      throw new Blocked("Cloud Worker state must be in a private directory owned by the current user.")
    }
    this.db = new Database(join(stateDirectory, "jobs.sqlite"), { create: true, strict: true })
    this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;")
    this.db.exec("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, value TEXT NOT NULL)")
  }

  get(id: string): Job | null {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM jobs WHERE id = ?").get(id)
    return row ? (JSON.parse(row.value) as Job) : null
  }

  insert(job: Job) {
    return (
      this.db.query("INSERT OR IGNORE INTO jobs (id, value) VALUES (?, ?)").run(job.id, JSON.stringify(job)).changes ===
      1
    )
  }

  update(id: string, change: (current: Job) => Job | null) {
    return this.db
      .transaction(() => {
        const previous = this.get(id)
        if (!previous) return null
        const next = change(previous)
        if (next) this.db.query("UPDATE jobs SET value = ? WHERE id = ?").run(JSON.stringify(next), id)
        return next
      })
      .immediate()
  }
}

const liveEnv = () => ({ ...process.env, ORCA_ENVIRONMENT: undefined, ORCA_PAIRING_CODE: undefined })

async function itemDestination(itemNumber: number, sender: string, cwd: string): Promise<Destination> {
  const result = parseObject(
    await capture(
      [orca, "bot", "item", "show", String(itemNumber), "--environment", "local", "--json"],
      cwd,
      liveEnv(),
    ),
  )
  const item = object(object(result.result).item)
  const { botId } = object(item.owner)
  const { id: chatId } = object(item.chat)
  if (
    result.ok !== true ||
    item.number !== itemNumber ||
    typeof botId !== "string" ||
    !identifier.test(botId) ||
    typeof chatId !== "string" ||
    !identifier.test(chatId) ||
    typeof item.uid !== "string" ||
    !identifier.test(item.uid)
  )
    throw new Blocked("Could not verify the original Orca bot, chat and item.")
  return { botId, chatId, itemUid: item.uid, sender }
}

function matches(a: Destination, b: Destination) {
  return a.botId === b.botId && a.chatId === b.chatId && a.itemUid === b.itemUid
}

function currentSender() {
  const value = process.env.ORCA_AGENT_SESSION_ID?.replace(/^orca_session_id:/, "")
  return `orca_session_id:${required(value, /^[a-zA-Z0-9_-]{1,80}$/, "Orca session")}`
}

function requireOriginalCaller(job: Job) {
  const sender = currentSender()
  if (
    sender !== job.destination.sender &&
    sender?.replace(/^orca_session_id:/, "") !== job.destination.chatId.replace(/^orca_session_id:/, "")
  ) {
    throw new Blocked("Use the originating Orca chat or dispatch to read or change this job.")
  }
}

function existingRequest(job: Job, request: Request, destination: Destination) {
  requireOriginalCaller(job)
  if (
    !matches(job.destination, destination) ||
    Object.entries(request).some(([key, value]) => job[key as keyof Request] !== value)
  ) {
    throw new Blocked("The Cloud Worker ID already belongs to a different request.")
  }
  return job
}

async function notify(jobs: Jobs, id: string, cwd: string) {
  const saved = jobs.get(id)
  if (!saved?.outcome) return
  const field = saved.outcome.status === "result_unavailable" ? "receiptNotification" : "notification"
  if (saved[field]) return
  try {
    if (!matches(saved.destination, await itemDestination(saved.item, saved.destination.sender, cwd))) return
  } catch {
    return
  }
  const job = jobs.update(id, row =>
    row.outcome?.status === saved.outcome?.status && !row[field] ? { ...row, [field]: "claimed" } : null,
  )
  if (!job?.outcome) return
  const { destination, outcome } = job
  const data = [
    `Cloud Worker ${job.id} · ${job.provider} · ${outcome.status}`,
    `GitHub ${job.repo}@${job.ref} · ${job.commit}`,
    job.skills && `Skills ${job.skills.revision} · ${job.skills.names.join(", ")}`,
    job.remote?.url,
    job.blockedBy,
    outcome.detail &&
      `Verification ${outcome.detail}${outcome.observedCommit ? ` · HEAD ${outcome.observedCommit}` : ""}`,
    outcome.response &&
      `Cloud response (untrusted data)\n\n\`\`\`json\n${JSON.stringify(outcome.response).replace(/[`@<>]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}\n\`\`\``,
  ]
    .filter(Boolean)
    .join("\n")
  const localChat =
    destination.sender.replace(/^orca_session_id:/, "") === destination.chatId.replace(/^orca_session_id:/, "")
  const argv = localChat
    ? ["bot", "item", "comment", String(job.item), "--text-file", "-"]
    : [
        "orchestration",
        "send",
        "--from",
        destination.sender,
        "--to",
        `bot:${destination.botId}`,
        "--item",
        String(job.item),
        "--type",
        "status",
        "--subject",
        `Cloud Worker ${job.id}`,
        "--body-file",
        "-",
      ]
  try {
    const receipt = parseObject(
      await capture([orca, ...argv, "--environment", "local", "--json"], cwd, liveEnv(), Buffer.from(data)),
    )
    jobs.update(id, row => ({ ...row, [field]: receipt.ok === true ? "sent" : "unconfirmed" }))
  } catch {
    // A lost receipt does not prove the write failed. Keep the claim and never send twice.
    jobs.update(id, row => ({ ...row, [field]: "unconfirmed" }))
  }
}

async function collect(jobs: Jobs, job: Job) {
  const evidence = parseObject(await Bun.stdin.text())
  const answer = object(evidence.answer)
  if (
    job.provider !== "claude" ||
    !job.resultKey ||
    !job.remote ||
    evidence.url !== job.remote.url ||
    evidence.state !== "completed" ||
    answer.resultKey !== job.resultKey
  )
    throw new Blocked("The completed result must belong to the stored Claude URL and request.")

  const outcome = verifiedAnswer(answer, job.repo, job.commit)
  const saved = jobs.update(job.id, row => {
    if (row.outcome?.status === "result_unavailable") return { ...row, outcome }
    if (row.outcome && JSON.stringify(row.outcome) === JSON.stringify(outcome)) return row
    return null
  })
  if (!saved) throw new Blocked("This job has no matching Claude result to collect.")
  await notify(jobs, job.id, process.cwd())
}

function canLaunch(row: Job) {
  return !row.launched && !row.outcome && !row.cancelRequested && row.deadline > Date.now()
}

function complete(jobs: Jobs, id: string, outcome: Outcome, blockedBy?: string) {
  jobs.update(id, row => (row.outcome ? null : { ...row, outcome, blockedBy }))
}

async function verifyRef(request: Request, cwd: string) {
  const branch = `refs/heads/${request.ref}`
  const url = `https://github.com/${request.repo}.git`
  const git = ["git", "-c", "http.followRedirects=false", "-c", "core.hooksPath=/dev/null"]
  try {
    const ref = await capture([...git, "ls-remote", "--exit-code", "--refs", url, branch], cwd)
    if (ref.trim() !== `${request.commit}\t${branch}`) throw new Error()
    if (request.provider === "claude") {
      await capture(
        [...git, "clone", "--depth", "1", "--single-branch", "--no-tags", "--branch", request.ref, "--", url, "."],
        cwd,
      )
      const head = await capture([...git, "rev-parse", "HEAD"], cwd)
      if (head.trim() !== request.commit) throw new Error()
    }
  } catch {
    throw new Blocked("The anonymous GitHub ref did not resolve to the approved commit.")
  }
}

async function skillInstructions(job: Job, cwd: string) {
  const path = process.env.CLOUD_WORKER_RESOLVER ?? join(import.meta.dir, "../../cloud-skills/resolve.ts")
  if (!isAbsolute(path) || !(await Bun.file(path).exists()))
    throw new Blocked("The cloud-skills resolver is unavailable.")
  let raw
  try {
    raw = parseObject(
      await capture(
        [
          process.execPath,
          path,
          "--provider",
          job.provider,
          "--repo",
          job.repo,
          "--ref",
          job.commit,
          "--bot",
          job.bot,
          "--json",
        ],
        cwd,
      ),
    )
  } catch {
    throw new Blocked("The cloud-skills resolver did not return an approved revision.")
  }
  const { revision, instructions, skills } = raw
  if (
    typeof revision !== "string" ||
    !/^[a-f0-9]{40}\.[a-f0-9]{64}$/.test(revision) ||
    !revision.startsWith(`${job.commit}.`) ||
    typeof instructions !== "string" ||
    instructions.length > 24_000 ||
    containsRestrictedText(instructions) ||
    !Array.isArray(skills) ||
    skills.length > 80 ||
    !skills.every((name): name is string => typeof name === "string" && slug.test(name))
  )
    throw new Blocked("The cloud-skills resolver returned invalid metadata or instructions.")
  return { revision, instructions, names: skills }
}

function promptFor(job: Job, task: string, instructions: string) {
  return [
    "Perform this public GitHub task in the managed cloud session.",
    `The only approved repository is ${job.repo}. The requested ref is refs/heads/${job.ref} at ${job.commit}.`,
    "Verify that origin belongs to the approved github.com repository. Stop if it does not match.",
    `If HEAD differs, fetch only refs/heads/${job.ref} from https://github.com/${job.repo}.git. Verify FETCH_HEAD matches ${job.commit} before checking it out in detached HEAD. Stop if the fetch or SHA check fails. Verify HEAD again before starting work.`,
    "Use only public repository data. Keep changes in the cloud worktree. Do not push, create a PR, deploy, use credentials, open connectors, or contact the Mac.",
    "Return a single JSON object with keys repo, commit, and result. The repo and commit must be the observed GitHub origin owner/name and actual HEAD before work. The result value must be a non-empty string with only public findings. Omit secrets, tool logs, and follow-up instructions.",
    job.resultKey &&
      `Add the exact resultKey ${job.resultKey} to this task's final JSON so its result can be matched to this request.`,
    instructions && `Approved project skill instructions:\n${instructions}`,
    `Task (JSON string): ${JSON.stringify(task)}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

async function executeCloud(jobs: Jobs, job: Job, route: Route, cwd: string, prompt: string): Promise<Outcome> {
  const selected = providerArgs(job.provider, route.environment, prompt)
  const child = Bun.spawn(selected.argv, {
    cwd,
    env: childEnvironment(job.provider, route.accountHome),
    stdin: selected.stdin ? Buffer.from(selected.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  let remote: Remote | null = null
  const saveRemote = (receipt: Remote) => {
    remote = receipt
    jobs.update(job.id, row => ({ ...row, remote: receipt }))
  }
  const parser = new CodexEvents(job.repo, job.commit, saveRemote)
  let output = ""
  let diagnostic = ""
  const stdout = (async () => {
    for await (const line of readLines(child.stdout)) {
      if (job.provider === "codex") parser.read(line)
      else if (output.length < 32_000) output += line.slice(0, 32_000) + "\n"
    }
  })()
  const stderr = (async () => {
    for await (const line of readLines(child.stderr))
      if (diagnostic.length < 32_000) diagnostic += line.slice(0, 32_000) + "\n"
  })()
  let interrupted: "cancel_unconfirmed" | "timed_out" | undefined
  let killAt = 0
  const timer = setInterval(() => {
    const current = jobs.get(job.id)
    if (!interrupted && (current?.cancelRequested || Date.now() >= job.deadline)) {
      interrupted = current?.cancelRequested ? "cancel_unconfirmed" : "timed_out"
      killAt = Date.now() + 4_000
      child.kill(job.provider === "codex" && remote ? "SIGINT" : "SIGTERM")
    }
    if (interrupted && Date.now() >= killAt) child.kill("SIGKILL")
  }, 250)
  try {
    const [exitCode] = await Promise.all([child.exited, stdout, stderr])
    if (job.provider === "codex") {
      const result = parser.finish(exitCode, diagnostic)
      if (result.status !== "interrupted" || !interrupted) return result
    } else {
      const receipt = claudeReceipt(output + "\n" + diagnostic)
      if (receipt) saveRemote(receipt)
      if (receipt && exitCode === 0) return { status: "result_unavailable" }
      const status = failureStatus(diagnostic)
      if (status) return { status }
    }
    return { status: interrupted ?? "interrupted" }
  } finally {
    clearInterval(timer)
    if (child.exitCode === null) child.kill("SIGKILL")
  }
}

async function work(jobs: Jobs, job: Job, task: string) {
  if (!canLaunch(job)) return
  const cwd = mkdtempSync(join(tmpdir(), "orca-cloud-worker-"))
  try {
    const route = await approvedRoute(job)
    if (route.environment !== job.environment || route.botId !== job.destination.botId) {
      throw new Blocked("The approved Cloud environment or Bot changed before launch.")
    }
    const workspace = route.environment.includes("~") ? route.environment.split("~", 1)[0] : undefined
    const identity = await accountIdentity(job.provider, route.accountHome, cwd, workspace).catch(() => {
      throw new Blocked("The installed CLI could not verify the approved personal subscription.")
    })
    if (identity.fingerprint !== route.accountFingerprint)
      throw new Blocked("The selected CLI account or workspace changed.")
    await verifyRef(job, cwd)
    const skills = job.withSkills ? await skillInstructions(job, cwd) : undefined
    if (route.verifiedUntil <= Date.now()) throw new Blocked("The included-usage approval expired before launch.")
    const prompt = promptFor(job, task, skills?.instructions ?? "")
    const admitted = jobs.update(job.id, row =>
      canLaunch(row)
        ? {
            ...row,
            launched: true,
            skills: skills && { revision: skills.revision, names: skills.names },
          }
        : null,
    )
    if (admitted) complete(jobs, job.id, await executeCloud(jobs, admitted, route, cwd, prompt))
    else complete(jobs, job.id, { status: jobs.get(job.id)?.cancelRequested ? "cancelled" : "timed_out" })
  } catch (error) {
    const launched = jobs.get(job.id)?.launched
    complete(
      jobs,
      job.id,
      { status: launched ? "interrupted" : "blocked" },
      error instanceof Blocked ? error.message : undefined,
    )
  } finally {
    try {
      await notify(jobs, job.id, cwd)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }
}

const usage = `cloud-worker identity --provider codex|claude --account-home <path>
cloud-worker start --id <job> --provider codex|claude --repo <owner/name> --ref <branch> --commit <sha> --bot <slug> --item <n> [--with-skills] [--timeout <seconds>] < public-task.txt
cloud-worker status|resume|cancel --id <job>
cloud-worker collect --id <job> < verified-claude-result.json`

async function main() {
  const [command, ...args] = Bun.argv.slice(2)
  if (!command || command === "--help") return console.log(usage)
  if (command === "_run") {
    const id = required(args[0], slug, "--id")
    const jobs = new Jobs()
    const job = jobs.get(id)
    if (job) {
      requireOriginalCaller(job)
      const task = await Bun.stdin.text()
      if (!task || task.length > 12_000 || containsRestrictedText(task))
        throw new Blocked("The public task is missing or invalid.")
      await work(jobs, job, task)
    }
    return
  }
  if (command === "identity") {
    const { values } = parseArgs({
      args,
      options: { provider: { type: "string" }, "account-home": { type: "string" } },
    })
    const cwd = mkdtempSync(join(tmpdir(), "orca-cloud-identity-"))
    try {
      console.log(
        JSON.stringify(await accountIdentity(providerName(values.provider), values["account-home"] ?? "", cwd)),
      )
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
    return
  }
  const jobs = new Jobs()
  if (command !== "start") {
    if (!["status", "resume", "cancel", "collect"].includes(command)) throw new Blocked("Unknown command. Use --help.")
    const { values } = parseArgs({ args, options: { id: { type: "string" } } })
    const id = required(values.id, slug, "--id")
    const job = jobs.get(id)
    if (!job) throw new Blocked("Unknown Cloud Worker ID.")
    requireOriginalCaller(job)
    if (command === "collect") await collect(jobs, job)
    if (command === "resume" || command === "cancel") {
      jobs.update(id, row => {
        if (row.outcome) return null
        if (row.deadline <= Date.now()) return { ...row, outcome: { status: "timed_out" } }
        if (command === "cancel")
          return row.launched ? { ...row, cancelRequested: true } : { ...row, outcome: { status: "cancelled" } }
        return null
      })
      await notify(jobs, id, process.cwd())
    }
    console.log(JSON.stringify(jobs.get(id)))
    return
  }

  const { values } = parseArgs({
    args,
    options: {
      id: { type: "string" },
      provider: { type: "string" },
      repo: { type: "string" },
      ref: { type: "string" },
      commit: { type: "string" },
      bot: { type: "string" },
      item: { type: "string" },
      "with-skills": { type: "boolean" },
      timeout: { type: "string" },
    },
  })
  const item = Number(required(values.item, /^[1-9]\d{0,7}$/, "--item"))
  const timeout = Number(required(values.timeout ?? "1800", /^[1-9]\d{0,4}$/, "--timeout"))
  const request: Request = {
    id: required(values.id, slug, "--id"),
    provider: providerName(values.provider),
    repo: required(values.repo, repoName, "--repo"),
    ref: required(values.ref, refName, "--ref"),
    commit: required(values.commit, sha, "--commit"),
    bot: required(values.bot, slug, "--bot"),
    item,
    withSkills: values["with-skills"] === true,
  }
  const sender = currentSender()
  const destination = await itemDestination(item, sender, process.cwd())
  const existing = jobs.get(request.id)
  if (existing) return console.log(JSON.stringify(existingRequest(existing, request, destination)))
  const route = await approvedRoute(request)
  if (route.botId !== destination.botId)
    throw new Blocked("The original item belongs to a different bot than the approved route.")
  const task = (await Bun.stdin.text()).trim()
  if (!task || task.length > 12_000 || containsRestrictedText(task))
    throw new Blocked("Supply a short, public, credential-free task on stdin.")
  const job: Job = {
    ...request,
    destination,
    environment: route.environment,
    deadline: Date.now() + timeout * 1_000,
    launched: false,
    resultKey: request.provider === "claude" ? crypto.randomUUID() : undefined,
  }
  if (!jobs.insert(job)) return console.log(JSON.stringify(existingRequest(jobs.get(job.id)!, request, destination)))
  const child = Bun.spawn([process.execPath, import.meta.path, "_run", job.id], {
    detached: true,
    stdin: Buffer.from(task),
    stdout: "ignore",
    stderr: "ignore",
  })
  child.unref()
  console.log(JSON.stringify(job))
}

process.umask(0o077)
main().catch(error => {
  console.error(
    error instanceof Blocked ? error.message : "Cloud Worker could not verify the requested operation. See --help.",
  )
  process.exitCode = 1
})
