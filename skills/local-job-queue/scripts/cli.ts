#!/usr/bin/env bun
import { openSync, closeSync, realpathSync } from "node:fs"
import { parseArgs } from "node:util"
import { baseEnv, cli, fingerprint, spawnInternal } from "./process.ts"
import { runQueue, supervise } from "./runner.ts"
import { classes, maxTimeoutMs, Queue, type Job, type JobClass, type Result, type Spec, type Wake } from "./state.ts"

const help = `local-job-queue submit [options] -- command [args...]
local-job-queue run [options] -- command [args...]
local-job-queue task [options] -- command [args...]
local-job-queue wait | status | log | cancel <id>
local-job-queue status
local-job-queue configure --cpu N --memory-mib N [--launchd]
local-job-queue recover
local-job-queue launchd-plist

Options: --class light|browser|measurement, --timeout SECONDS, --priority 0..2,
  --resource NAME, --input KEY=VALUE, --env NAME (repeatable),
  --non-interruptible (requires --timeout), --legacy-exit-75 (run only),
  --reuse, --wake-dispatch ID, --wake-bot bot:ID --chat ID

A job runs for up to 2700 seconds (45 minutes). A larger --timeout is lowered to 2700.
Split longer work into several jobs, such as one per test shard or build target.`

const owner = process.env.ORCA_AGENT_SESSION_ID ?? `local:${process.getuid?.()}`
const workerSession = process.env.ORCA_TERMINAL_HANDLE?.startsWith("structworker_")
  ? process.env.ORCA_AGENT_SESSION_ID
  : undefined

function integer(value: string, min: number, max: number, name: string) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw Error(`${name} must be an integer between ${min} and ${max}`)
  }
  return number
}

function kick(queue: Queue) {
  queue.write(() => {
    if (queue.db.query("SELECT 1 FROM settings WHERE key = 'launchd'").get()) return
    const unlock = queue.lock("runner")
    if (!unlock) return
    try {
      spawnInternal(["_runner"], queue.path).unref()
    } finally {
      unlock()
    }
  })
}

function submit(queue: Queue, args: string[], asynchronous: boolean) {
  const separator = args.indexOf("--")
  if (separator < 0 || !args[separator + 1]) throw Error(help)
  const { values } = parseArgs({
    args: args.slice(0, separator),
    options: {
      class: { type: "string", default: "light" },
      timeout: { type: "string" },
      priority: { type: "string", default: "0" },
      resource: { type: "string", multiple: true, default: [] },
      input: { type: "string", multiple: true, default: [] },
      env: { type: "string", multiple: true, default: [] },
      reuse: { type: "boolean" },
      "non-interruptible": { type: "boolean" },
      "legacy-exit-75": { type: "boolean" },
      "wake-dispatch": { type: "string" },
      "wake-bot": { type: "string" },
      chat: { type: "string" },
    },
  })
  if (!Object.hasOwn(classes, values.class)) throw Error("Use --class light, browser, or measurement")
  if (values["non-interruptible"] && values.timeout === undefined) {
    throw Error("--non-interruptible requires an explicit --timeout")
  }
  if (asynchronous && values["legacy-exit-75"]) throw Error("--legacy-exit-75 is for synchronous run")
  const env = { ...baseEnv }
  for (const name of values.env) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw Error(`Invalid environment variable name: ${name}`)
    if (Object.hasOwn(process.env, name))
      Object.defineProperty(env, name, { value: process.env[name], enumerable: true, configurable: true })
  }
  const resources = [...new Set(values.resource)].sort()
  if (resources.some(name => !/^[A-Za-z0-9][A-Za-z0-9:._/-]{0,127}$/.test(name))) throw Error("Invalid resource name")
  if (values.input.some(input => !/^[^=]+=/s.test(input))) throw Error("Declare inputs as --input KEY=VALUE")

  const dispatch =
    values["wake-dispatch"] ??
    (asynchronous && !values["wake-bot"] ? process.env.LOCAL_JOB_QUEUE_WAKE_DISPATCH : undefined)
  const bot = values["wake-bot"]
  if ((dispatch && bot) || Boolean(bot) !== Boolean(values.chat))
    throw Error("Choose one wake route and specify the existing chat for --wake-bot")
  if (!asynchronous && (dispatch || bot)) throw Error("Use submit for result mail")
  const to =
    bot ?? (dispatch ? `dispatch:${dispatch.replace(/^dispatch:/, "")}` : asynchronous ? workerSession : undefined)
  let wake: Wake | undefined
  if (to) {
    const from = process.env.ORCA_AGENT_SESSION_ID
    const executable = Bun.which("orca")
    if (!from || !executable) throw Error("Result mail requires a current Orca session and orca on PATH")
    if (dispatch && !/^(dispatch:)?[A-Za-z0-9_-]+$/.test(dispatch)) throw Error("Invalid Orca Dispatch ID")
    if (bot && !/^bot:[A-Za-z0-9_-]+$/.test(bot)) throw Error("Use an Orca bot ID such as bot:my-bot")
    wake = { to, from, executable, chat: values.chat }
  }

  const timeoutMs = integer(values.timeout ?? "1200", 1, 86400, "--timeout") * 1000
  if (timeoutMs > maxTimeoutMs) {
    console.error(
      `--timeout ${values.timeout} was lowered to ${maxTimeoutMs / 1000} seconds. Split longer work into several jobs, such as one per test shard or build target.`,
    )
  }
  const cwd = realpathSync(process.cwd())
  const spec: Spec = {
    argv: args.slice(separator + 1),
    cwd,
    content: fingerprint(cwd),
    class: values.class as JobClass,
    resources,
    env: Object.fromEntries(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))),
    timeoutMs: Math.min(timeoutMs, maxTimeoutMs),
    nonInterruptible: values["non-interruptible"] || undefined,
  }
  const priority = integer(values.priority, 0, 2, "--priority")
  const key = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([spec, [...new Set(values.input)].sort()]))
    .digest("hex")

  const receipt = queue.write(() => {
    const match = queue.db
      .query<
        Job,
        [string]
      >("SELECT * FROM jobs WHERE key = ? AND phase != 'done' AND cancelled = 0 ORDER BY rowid LIMIT 1")
      .get(key)
    const cached =
      values.reuse && !match
        ? queue.db
            .query<
              Job,
              [string]
            >("SELECT * FROM jobs WHERE key = ? AND phase = 'done' AND json_extract(result, '$.kind') = 'exited' ORDER BY rowid DESC LIMIT 1")
            .get(key)
        : null
    const id = match?.id ?? cached?.id ?? crypto.randomUUID()
    queue.markPending()
    if (!match && !cached) {
      closeSync(openSync(queue.log(id), "wx", 0o600))
      queue.db.run("INSERT INTO jobs (id, key, spec, priority, submitted) VALUES (?, ?, ?, ?, ?)", [
        id,
        key,
        JSON.stringify(spec),
        priority,
        Date.now(),
      ])
    } else if (match?.phase === "queued" && priority > match.priority) {
      queue.db.run("UPDATE jobs SET priority = ? WHERE id = ?", [priority, id])
    }
    queue.db.run(
      `
      INSERT INTO requests (job, owner, wake, delivery) VALUES (?, ?, ?, ?)
      ON CONFLICT (job, owner) DO UPDATE SET cancelled = 0, wake = COALESCE(excluded.wake, requests.wake)
    `,
      [id, owner, wake ? JSON.stringify(wake) : null, cached ? "reused" : "pending"],
    )
    queue.notify()
    return { id, disposition: cached ? "reused" : match ? "joined" : "queued" }
  })
  kick(queue)
  return {
    legacyExit75: values["legacy-exit-75"],
    output: {
      ...receipt,
      next:
        receipt.disposition === "reused"
          ? `Read the saved result with local-job-queue status ${receipt.id}.`
          : wake
            ? "End your turn. The result will arrive in the selected Orca conversation."
            : `Collect the result with local-job-queue wait ${receipt.id}.`,
    },
  }
}

function status(queue: Queue, job: Job) {
  const spec = JSON.parse(job.spec) as Spec
  return {
    id: job.id,
    phase: job.phase,
    class: spec.class,
    nonInterruptible: Boolean(spec.nonInterruptible),
    priority: job.priority,
    submitted: job.submitted,
    started: job.started,
    cancelRequested: Boolean(job.cancelled),
    result: job.result ? (JSON.parse(job.result) as Result) : null,
    log: queue.log(job.id),
    delivery: queue.db
      .query("SELECT delivery, attempts, error FROM requests WHERE job = ? AND owner = ? AND wake IS NOT NULL")
      .get(job.id, owner),
  }
}

async function wait(queue: Queue, id: string) {
  if (queue.job(id)?.phase !== "done") kick(queue)
  return new Promise<ReturnType<typeof status>>((resolve, reject) => {
    const watcher = queue.listen(check)
    function check() {
      try {
        const job = queue.write(() => queue.job(id))
        if (!job) throw Error(`Unknown job: ${id}`)
        if (job.phase === "done") {
          watcher.close()
          resolve(status(queue, job))
        }
      } catch (error) {
        watcher.close()
        reject(error)
      }
    }
    check()
  })
}

function print(value: unknown) {
  console.log(JSON.stringify(value))
}

function launchdPlist(queue: Queue) {
  if (process.platform !== "darwin") throw Error("launchd-plist is available on macOS")
  const xml = (value: string) =>
    "<string>" + value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</string>"
  const log = `${queue.path}/runner-errors.log`
  closeSync(openSync(log, "a", 0o600))
  const env = { ...baseEnv, LOCAL_JOB_QUEUE_STATE: queue.path }
  console.log(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.dotagents.local-job-queue</string>
  <key>ProgramArguments</key><array>${[process.execPath, cli, "_runner"].map(xml).join("")}</array>
  <key>QueueDirectories</key><array>${xml(`${queue.path}/pending`)}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env)
    .map(([name, value]) => `<key>${name}</key>${xml(value)}`)
    .join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>ThrottleInterval</key><integer>3</integer>
  <key>StandardErrorPath</key>${xml(log)}
</dict>
</plist>`)
}

async function main([action, ...args]: string[]) {
  if (!action || action === "--help") {
    console.log(help)
    return
  }
  if (action === "task") {
    if (process.env.CI === "true" || process.env.CI === "1" || process.env.LOCAL_JOB_QUEUE_ACTIVE === "1") {
      const separator = args.indexOf("--")
      if (separator < 0 || !args[separator + 1]) throw Error(help)
      const child = Bun.spawn(args.slice(separator + 1), { stdin: "inherit", stdout: "inherit", stderr: "inherit" })
      process.exitCode = await child.exited
      return
    }
    action = workerSession || process.env.LOCAL_JOB_QUEUE_WAKE_DISPATCH ? "submit" : "run"
  }
  const queue = new Queue()
  try {
    switch (action) {
      case "_runner":
        await runQueue(queue)
        return
      case "_job":
        await supervise(queue, args[0], args[1], args[2] ? Number(args[2]) : undefined)
        return
      case "recover":
        queue.write(() => queue.markPending())
        kick(queue)
        return
      case "launchd-plist":
        launchdPlist(queue)
        return
      case "configure": {
        const { values } = parseArgs({
          args,
          options: { cpu: { type: "string" }, "memory-mib": { type: "string" }, launchd: { type: "boolean" } },
        })
        if (values.launchd && process.platform !== "darwin") throw Error("--launchd requires macOS")
        // Every class fits any budget accepted here, so a change cannot strand a waiting job.
        const grants = Object.values(classes)
        const budget = {
          cpu: integer(values.cpu ?? "", Math.max(...grants.map(grant => grant.cpu)), 1024, "--cpu"),
          memory: integer(
            values["memory-mib"] ?? "",
            Math.max(...grants.map(grant => grant.memory)),
            1048576,
            "--memory-mib",
          ),
        }
        queue.write(() => {
          // Switching who starts the runner could leave waiting jobs without a starter.
          const launchd = Boolean(queue.db.query("SELECT 1 FROM settings WHERE key = 'launchd'").get())
          if (
            launchd !== Boolean(values.launchd) &&
            queue.db.query("SELECT 1 FROM jobs WHERE phase != 'done' LIMIT 1").get()
          ) {
            throw Error(`The queue has jobs. ${launchd ? "Add" : "Omit"} --launchd to change only the budget`)
          }
          queue.db.run("INSERT OR REPLACE INTO settings VALUES ('budget', ?)", [JSON.stringify(budget)])
          if (values.launchd) queue.db.run("INSERT OR REPLACE INTO settings VALUES ('launchd', '1')")
          else queue.db.run("DELETE FROM settings WHERE key = 'launchd'")
          queue.notify()
        })
        print(budget)
        return
      }
      case "submit":
        print(submit(queue, args, true).output)
        return
      case "run": {
        const { output, legacyExit75 } = submit(queue, args, false)
        const done = await wait(queue, output.id)
        const file = Bun.file(done.log)
        if (await file.exists()) {
          for await (const chunk of file.stream()) {
            if (!process.stdout.write(chunk)) await new Promise<void>(resolve => process.stdout.once("drain", resolve))
          }
        }
        if (done.result?.detail) console.error(done.result.detail)
        const result = done.result!
        process.exitCode = legacyExit75 && result.kind === "exited" && result.exitCode === 75 ? 1 : result.exitCode
        return
      }
      case "status":
        if (args.length === 0) {
          print(
            queue.write(() => ({
              budget: queue.budget(),
              runner:
                Number(
                  queue.db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'runner'").get()?.value,
                ) || null,
              heldFor: queue.heldFor(),
              jobs: queue.db
                .query<Job, []>("SELECT * FROM jobs ORDER BY phase = 'done', rowid DESC LIMIT 100")
                .all()
                .map(job => status(queue, job)),
            })),
          )
          return
        }
        break
      case "wait":
      case "log":
      case "cancel":
        break
      default:
        throw Error(help)
    }

    if (args.length !== 1 || !/^[0-9a-f-]{36}$/.test(args[0])) throw Error("Specify one job ID")
    const [id] = args
    const job = queue.job(id)
    if (!job) throw Error(`Unknown job: ${id}`)
    if (action === "status") print(status(queue, job))
    if (action === "wait") print(await wait(queue, id))
    if (action === "log") {
      for await (const chunk of Bun.file(queue.log(id)).stream()) {
        if (!process.stdout.write(chunk)) await new Promise<void>(resolve => process.stdout.once("drain", resolve))
      }
    }
    if (action === "cancel") {
      const requested = queue.write(() => {
        const request = queue.db.query("SELECT 1 FROM requests WHERE job = ? AND owner = ?").get(id, owner)
        if (!request) throw Error("Only a submitter can cancel its own request")
        const current = queue.job(id)!
        if (current.phase === "done") return false
        if (current.phase === "running" && (JSON.parse(current.spec) as Spec).nonInterruptible) {
          throw Error("This non-interruptible job is already running")
        }
        queue.db.run("UPDATE requests SET cancelled = 1 WHERE job = ? AND owner = ?", [id, owner])
        const remaining = queue.db.query("SELECT 1 FROM requests WHERE job = ? AND cancelled = 0 LIMIT 1").get(id)
        if (!remaining) queue.db.run("UPDATE jobs SET cancelled = 1 WHERE id = ?", [id])
        queue.notify()
        return !remaining
      })
      kick(queue)
      print({ id, cancelRequested: requested })
    }
  } finally {
    queue.close()
  }
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
