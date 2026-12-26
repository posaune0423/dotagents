import { closeSync, openSync, readSync } from "node:fs"
import { batteryStage, hasCharged, notifyBattery, readPower, stageWithoutReading, type Power } from "./battery.ts"
import { startOrder } from "./order.ts"
import {
  birthOf,
  bootId,
  commandEnv,
  describeSurvivors,
  fingerprint,
  gpuAllocation,
  killTree,
  memoryIsCritical,
  spawnInternal,
} from "./process.ts"
import {
  classes,
  maxTimeoutMs,
  Queue,
  type Delivery,
  type HeldFor,
  type Job,
  type Result,
  type Spec,
  type Wake,
} from "./state.ts"

const maxAttempts = 3
const inheritedLeaseCheckMs = 1000
const heldCheckMs = 2000
// Finds a low battery while a long job runs and nothing else wakes the runner.
const batteryCheckMs = 60_000
// Measured on a 48GB Mac in 2026-12. Single browser runs left at most 0.2GB allocated, and the driver held 7.8GB after
// quiet hours. Under parallel browser jobs it grew from 75GB to 157GB in 30 minutes, and at about 400GB macOS killed
// WindowServer. Closing at 60GB is above the physical memory and below every value seen while it grew.
const gpuCloseBytes = 60e9
// Half of that, so a small dip does not reopen the gate, and well above the quiet level, so a real release does.
const gpuReopenBytes = 30e9

/** Whether too much GPU memory is allocated to start jobs side by side. */
function gpuMemoryIsHigh(queue: Queue) {
  const bytes = gpuAllocation()
  const closed = queue.gpuGateClosed()
  // The read can time out on an overloaded host, which is when the gate matters most, so a failure must not open it.
  if (bytes === undefined) return closed
  const high = closed ? bytes >= gpuReopenBytes : bytes > gpuCloseBytes
  queue.setGpuGateClosed(high)
  return high
}

/** Saves the stage of this reading. Returns the charge when the owner must be told about a new stage. */
function updateBattery(queue: Queue, power: Power) {
  const stage = batteryStage(power)
  queue.setBatteryStage("battery-gate", stage)
  const notified = hasCharged(power) ? undefined : queue.batteryStage("battery-notified")
  const entered = stage !== undefined && stage !== notified && notified !== "critical"
  queue.setBatteryStage("battery-notified", entered ? stage : notified)
  return entered && power.onBattery ? power.percent : undefined
}

/** `endBy` is the latest allowed end of a job admitted ahead of a waiting measurement. */
export async function supervise(queue: Queue, id: string, token: string, endBy = Infinity) {
  const unlock = queue.lock(id)
  if (!unlock) return
  try {
    const job = queue.job(id)
    if (!job || job.phase !== "starting" || job.token !== token) return
    let started = Date.now()
    const finish = (kind: Result["kind"], exitCode: number, detail?: string) =>
      queue.write(() => queue.finish(id, { kind, exitCode, durationMs: Date.now() - started, detail }))
    const spec = JSON.parse(job.spec) as Spec
    if (job.cancelled) {
      finish("cancelled", 130)
      return
    }
    try {
      if (fingerprint(spec.cwd) !== spec.content) {
        finish("changed", 125, "The checkout changed before start. Submit again after confirming the inputs.")
        return
      }
      const boot = await bootId()
      const fd = openSync(queue.log(id), "a", 0o600)
      const slots = classes[spec.class].exclusive ? queue.budget().cpu : classes[spec.class].cpu
      let child
      try {
        // The launcher cannot execute the command until its process group is durably recorded.
        child = Bun.spawn(
          [
            "/bin/sh",
            "-c",
            'IFS= read -r gate && [ "$gate" = go ] && exec "$@" </dev/null',
            "local-job-queue",
            ...spec.argv,
          ],
          {
            cwd: spec.cwd,
            env: commandEnv(spec, slots),
            detached: true,
            stdin: "pipe",
            stdout: fd,
            stderr: fd,
          },
        )
      } finally {
        closeSync(fd)
      }
      let birth
      let admitted
      try {
        birth = birthOf(child.pid)
        admitted = queue.write(() => {
          started = Date.now()
          if (started + spec.timeoutMs > endBy) {
            // The launch took too long to keep the bound. The command has not run, so the job can wait again.
            queue.db.run("UPDATE jobs SET phase = 'queued', started = NULL, token = NULL WHERE id = ?", [id])
            queue.notify()
            return false
          }
          queue.db.run("UPDATE jobs SET phase = 'running', started = ?, pgid = ?, birth = ?, boot = ? WHERE id = ?", [
            started,
            child.pid,
            birth!,
            boot,
            id,
          ])
          queue.notify()
          return true
        })
      } catch (error) {
        child.stdin.end()
        await child.exited
        throw error
      }
      if (!admitted) {
        child.stdin.end()
        await child.exited
        return
      }

      let forced: "cancelled" | "timed-out" | undefined
      const refused: ReturnType<typeof killTree> = []
      const abandoned = Promise.withResolvers<number>()
      const stop = (kind: typeof forced) => {
        if (forced) return
        forced = kind
        refused.push(...killTree(child.pid, birth))
        // A command that refuses the kill never reports its exit in time. Finish and name it in the result.
        if (refused.some(row => row.pid === child.pid)) {
          child.unref()
          abandoned.resolve(125)
        }
      }
      const checkCancel = () => {
        if (queue.write(() => queue.job(id)?.cancelled)) stop("cancelled")
      }
      const watch = queue.listen(checkCancel)
      const timer = setTimeout(() => stop("timed-out"), spec.timeoutMs)
      try {
        // Establish the watcher before opening the start gate or inspecting cancellation.
        checkCancel()
        if (!forced) child.stdin.write("go\n")
        child.stdin.end()
        const exit = await Promise.race([child.exited, abandoned.promise])
        refused.push(...killTree(child.pid, birth))
        const survivors = describeSurvivors(refused)
        if (forced === "timed-out") finish(forced, 124, survivors)
        else if (forced === "cancelled") finish(forced, 130, survivors)
        else finish("exited", exit, survivors)
      } finally {
        clearTimeout(timer)
        watch.close()
      }
    } catch (error) {
      finish("failed", 125, String(error))
    }
  } finally {
    unlock()
  }
}

function tail(queue: Queue, id: string) {
  const log = Bun.file(queue.log(id))
  if (!log.size) return ""
  const fd = openSync(log.name!, "r")
  try {
    const buffer = Buffer.alloc(Math.min(4096, log.size))
    const count = readSync(fd, buffer, 0, buffer.length, log.size - buffer.length)
    const lines = Array.from(buffer.subarray(0, count).toString()).filter(char => {
      const code = char.charCodeAt(0)
      return code === 9 || code === 10 || (code >= 32 && code !== 127)
    })
    return lines.join("").trimEnd().split("\n").slice(-12).join("\n")
  } finally {
    closeSync(fd)
  }
}

async function send(queue: Queue, delivery: Delivery) {
  const target = JSON.parse(delivery.wake) as Wake
  const job = queue.job(delivery.job)!
  const result = JSON.parse(job.result!) as Result
  const body = [
    `Job ${job.id}: ${result.kind}, exit ${result.exitCode}, ${result.durationMs} ms`,
    `Log: ${queue.log(job.id)}`,
    result.detail ?? "",
    "Last lines from the job log:",
    tail(queue, job.id),
  ].join("\n")
  const args = [
    "orchestration",
    "send",
    "--environment",
    "local",
    "--from",
    target.from,
    "--to",
    target.to,
    "--type",
    "handoff",
    "--subject",
    `Job ${job.id} finished`,
    "--body-file",
    "-",
    "--json",
  ]
  if (target.chat) args.push("--chat", target.chat)
  if (delivery.receipt) args.push("--retry-request", delivery.receipt)
  let state: "delivered" | "pending" | "failed" | "unknown"
  let error = ""
  let receipt = delivery.receipt
  try {
    const child = Bun.spawn([target.executable, ...args], {
      stdin: Buffer.from(body),
      stdout: "pipe",
      stderr: "ignore",
      timeout: 15_000,
      killSignal: "SIGKILL",
    })
    const [stdout, exit] = await Promise.all([new Response(child.stdout).text(), child.exited])
    const response = JSON.parse(stdout) as {
      ok: boolean
      error?: { code?: string; message?: string; data?: { orchestrationRequestId?: string } }
    }
    if (exit === 0 && response.ok) {
      state = "delivered"
    } else if (response.ok === false) {
      error = response.error?.message?.slice(0, 512) ?? "Orca refused delivery"
      receipt = response.error?.data?.orchestrationRequestId ?? receipt
      state = delivery.attempts >= maxAttempts ? "failed" : "pending"
    } else {
      state = "unknown"
      error = "Orca did not confirm whether it delivered the result"
    }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT")
      state = delivery.attempts >= maxAttempts ? "failed" : "pending"
    else state = "unknown"
    error = String(cause).slice(0, 512)
  }
  queue.write(() => {
    queue.db.run("UPDATE requests SET delivery = ?, receipt = ?, error = ?, next = ? WHERE job = ? AND owner = ?", [
      state,
      receipt,
      error,
      Date.now() + 500 * 2 ** delivery.attempts,
      delivery.job,
      delivery.owner,
    ])
    queue.notify()
  })
}

export async function runQueue(queue: Queue) {
  // Lock acquisition and release are serialized with submit. If a submit races the
  // idle decision, its own detached runner sees the released lock or the live watcher.
  const unlock = queue.write(() => queue.lock("runner"))
  if (!unlock) return
  let locked = true
  const boot = await bootId()
  const children = new Set<string>()
  let mailing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let wake: (() => void) | undefined
  let pending = true
  let powerReadAt = performance.now()
  function changed() {
    pending = true
    wake?.()
  }
  function supervisorExited(id: string, token: string) {
    children.delete(id)
    if (!locked) return
    queue.write(() => {
      queue.db.run("UPDATE jobs SET starts = starts + 1 WHERE id = ? AND phase = 'starting' AND token = ?", [id, token])
    })
    changed()
  }
  const watcher = queue.listen(changed)
  try {
    queue.write(() => {
      queue.db.run("INSERT OR REPLACE INTO settings VALUES ('runner', ?)", [String(process.pid)])
      queue.db.run(
        "UPDATE requests SET delivery = 'unknown', error = 'Runner exited during delivery' WHERE delivery = 'sending'",
      )
    })

    for (;;) {
      if (!pending)
        await new Promise<void>(resolve => {
          wake = resolve
        })
      pending = false
      wake = undefined
      clearTimeout(timer)
      const starts: { id: string; token: string; endBy?: number }[] = []
      let lowCharge: number | undefined
      // Read before the transaction, so that a slow pmset does not hold the database.
      const power = readPower()
      if (power) powerReadAt = performance.now()
      const next = queue.write(() => {
        const now = Date.now()
        let deadline = now + batteryCheckMs
        if (power) lowCharge = updateBattery(queue, power)
        const battery = stageWithoutReading(queue.batteryStage("battery-gate"), performance.now() - powerReadAt)
        let heldFor: HeldFor | undefined
        const { cpu, memory } = queue.budget()
        let usedCpu = 0
        let usedMemory = 0
        let exclusive = false
        let latestEnd = 0
        const resources = new Set<string>()

        const active = queue.db.query<Job, []>("SELECT * FROM jobs WHERE phase IN ('starting','running')").all()
        for (const job of active) {
          const spec = JSON.parse(job.spec) as Spec
          const until = job.started! + spec.timeoutMs
          const inherited = !children.has(job.id)
          const lease = inherited ? queue.lock(job.id) : undefined
          if (lease) {
            try {
              if (job.phase === "starting") {
                if (job.starts >= 3) {
                  queue.finish(job.id, {
                    kind: "failed",
                    exitCode: 125,
                    durationMs: 0,
                    detail: "The supervisor exited three times before starting the command.",
                  })
                } else {
                  queue.db.run("UPDATE jobs SET phase = 'queued', started = NULL, token = NULL WHERE id = ?", [job.id])
                }
              } else {
                const refused = job.boot === boot && job.pgid && job.birth ? killTree(job.pgid, job.birth) : []
                queue.finish(job.id, {
                  kind: "interrupted",
                  exitCode: 125,
                  durationMs: Math.max(0, now - job.started!),
                  detail: [
                    "The supervisor stopped after the start was recorded. Check side effects before submitting again.",
                    describeSurvivors(refused),
                  ]
                    .filter(Boolean)
                    .join("\n"),
                })
              }
            } finally {
              lease()
            }
            continue
          }
          latestEnd = Math.max(latestEnd, until)
          if (until > now) deadline = Math.min(deadline, until)
          // A replacement runner gets no exit event from this supervisor. Check its
          // lease while it occupies a slot, including after its former deadline.
          if (inherited) deadline = Math.min(deadline, now + inheritedLeaseCheckMs)
          const grant = classes[spec.class]
          usedCpu += grant.cpu
          usedMemory += grant.memory
          exclusive ||= grant.exclusive
          for (const name of spec.resources) resources.add(name)
        }

        const queued = queue.db
          .query<Job, []>("SELECT * FROM jobs WHERE phase = 'queued' ORDER BY submitted, rowid")
          .all()
        const batch = queue.measurementBatch()
        for (const job of queued) {
          if (!job.cancelled) continue
          queue.finish(job.id, { kind: "cancelled", exitCode: 130, durationMs: 0 })
        }
        const waiting = startOrder(
          queued.filter(job => !job.cancelled),
          batch,
          now,
        )
        const queuedCount = waiting.length
        // Set while a measurement waits for running jobs: the latest time it could have to wait for them.
        let endBy: number | undefined
        for (const job of waiting) {
          const spec = JSON.parse(job.spec) as Spec
          // A job submitted before the cap existed gets it here. A running job keeps its recorded limit.
          spec.timeoutMs = Math.min(spec.timeoutMs, maxTimeoutMs)
          const grant = classes[spec.class]
          const noCapacity =
            exclusive ||
            (grant.exclusive && usedCpu > 0) ||
            usedCpu + grant.cpu > cpu ||
            usedMemory + grant.memory > memory
          if (noCapacity) {
            // Hold the line for capacity so younger small jobs cannot starve this job.
            if (exclusive || !grant.exclusive) break
            // Jobs that must end by then cannot make the measurement wait longer than it already might.
            endBy ??= latestEnd
          }
          const tooLong = endBy !== undefined && now + spec.timeoutMs > endBy
          if (noCapacity || tooLong || spec.resources.some(name => resources.has(name))) {
            // Step aside, but claim every declared name so later jobs that share one stay behind this job.
            for (const name of spec.resources) resources.add(name)
            continue
          }
          if (battery === "critical") heldFor = "battery"
          // In every other case one job may still run, so the queue always advances.
          else if (usedCpu > 0) {
            if (battery) heldFor = "battery"
            else if (memoryIsCritical()) heldFor = "memory"
            else if (gpuMemoryIsHigh(queue)) heldFor = "gpu-memory"
          }
          if (heldFor) {
            deadline = Math.min(deadline, now + heldCheckMs)
            break
          }
          const token = crypto.randomUUID()
          queue.db.run("UPDATE jobs SET phase = 'starting', token = ?, started = ?, spec = ? WHERE id = ?", [
            token,
            now,
            JSON.stringify(spec),
            job.id,
          ])
          starts.push({ id: job.id, token, endBy })
          if (grant.exclusive && !batch.includes(job.id)) {
            // Fix the set now, so measurements submitted later cannot keep other jobs waiting.
            queue.setMeasurementBatch(
              waiting.filter(job => classes[(JSON.parse(job.spec) as Spec).class].exclusive).map(job => job.id),
            )
          }
          latestEnd = Math.max(latestEnd, now + spec.timeoutMs)
          usedCpu += grant.cpu
          usedMemory += grant.memory
          exclusive ||= grant.exclusive
          for (const name of spec.resources) resources.add(name)
          deadline = Math.min(deadline, now + spec.timeoutMs)
        }

        if (heldFor) queue.db.run("INSERT OR REPLACE INTO settings VALUES ('held', ?)", [heldFor])
        else queue.db.run("DELETE FROM settings WHERE key = 'held'")

        const mail = queue.db
          .query<Delivery, []>(
            `
          SELECT requests.job, owner, wake, attempts, next, receipt FROM requests
          JOIN jobs ON jobs.id = requests.job
          WHERE jobs.phase = 'done' AND requests.wake IS NOT NULL
            AND requests.delivery = 'pending' AND requests.cancelled = 0
          ORDER BY next, jobs.submitted LIMIT 1`,
          )
          .get()
        if (mail && !mailing) {
          if (mail.next <= now) {
            mailing = true
            queue.db.run(
              "UPDATE requests SET attempts = attempts + 1, delivery = 'sending' WHERE job = ? AND owner = ?",
              [mail.job, mail.owner],
            )
            // Start only after the attempt is durably claimed.
            queueMicrotask(() => {
              void send(queue, { ...mail, attempts: mail.attempts + 1 }).finally(() => {
                mailing = false
                changed()
              })
            })
          } else {
            deadline = Math.min(deadline, mail.next)
          }
        }

        if (!usedCpu && !queuedCount && !mail && !mailing) {
          queue.db.run("DELETE FROM settings WHERE key = 'runner'")
          queue.markIdle()
          unlock()
          locked = false
          return null
        }
        return deadline
      })
      // The stage is saved by now, so a runner that dies here loses the notification instead of repeating it.
      if (lowCharge !== undefined) notifyBattery(lowCharge)
      if (next === null) return
      // The supervisor uses a separate connection and needs the committed token.
      // If the runner exits first, recovery can requeue this unleased reservation.
      for (const { id, token, endBy } of starts) {
        try {
          const child = spawnInternal(["_job", id, token, ...(endBy === undefined ? [] : [String(endBy)])], queue.path)
          children.add(id)
          child.unref()
          void child.exited.then(() => supervisorExited(id, token))
        } catch {
          supervisorExited(id, token)
        }
      }
      if (Number.isFinite(next)) timer = setTimeout(changed, Math.max(1, next - Date.now()))
    }
  } finally {
    clearTimeout(timer)
    watcher.close()
    if (locked) {
      locked = false
      try {
        queue.write(() => queue.db.run("DELETE FROM settings WHERE key = 'held'"))
      } finally {
        unlock()
      }
    }
  }
}
