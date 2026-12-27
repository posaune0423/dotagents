import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import {
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { birthOf, bootId, limitRate } from "../scripts/process.ts"

const cli = join(import.meta.dir, "../scripts/cli.ts")

function startControlledRunner(state: string, setup: string, ...args: string[]) {
  return startControlled(state, `${setup}\n    await runQueue(queue)`, ...args)
}

function startControlled(state: string, body: string, ...args: string[]) {
  const script = `
    import { writeFileSync } from "node:fs"
    import { Queue } from ${JSON.stringify(join(import.meta.dir, "../scripts/state.ts"))}
    import { runQueue, supervise } from ${JSON.stringify(join(import.meta.dir, "../scripts/runner.ts"))}
    const queue = new Queue()
    ${body}
    queue.close()
  `
  return Bun.spawn([process.execPath, "-e", script, ...args], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LOCAL_JOB_QUEUE_STATE: state,
      LOCAL_JOB_QUEUE_PRESSURE_FILE: join(state, "../pressure"),
      LOCAL_JOB_QUEUE_GPU_FILE: join(state, "../gpu"),
      LOCAL_JOB_QUEUE_BATTERY_FILE: join(state, "../battery"),
      LOCAL_JOB_QUEUE_OSASCRIPT: join(state, "../osascript"),
    },
    stdout: "ignore",
    stderr: "inherit",
  })
}

/** Waits for the runner's writes like the queue itself does, instead of failing at once with SQLITE_BUSY. */
function openDatabase(state: string) {
  const db = new Database(join(state, "queue.sqlite"))
  db.run("PRAGMA busy_timeout = 10000")
  return db
}

type Status = {
  id: string
  phase: string
  started: number | null
  result: { kind: string; exitCode: number; durationMs: number; detail?: string } | null
  delivery: { delivery: string; attempts: number } | null
}
type Receipt = { id: string; disposition: string }

async function fixture() {
  const tmp = mkdtempSync(join(tmpdir(), "local-job-queue-test-"))
  const cwd = join(tmp, "repo")
  const state = join(tmp, "state")
  // Tests set the memory pressure, the GPU allocation and the battery themselves, so the host cannot change their result.
  const pressure = join(tmp, "pressure")
  writeFileSync(pressure, "1")
  const gpu = join(tmp, "gpu")
  /** Writes what ioreg would print for this allocation. */
  const setGpu = (gb: number) =>
    writeFileSync(gpu, `"PerformanceStatistics" = {"Alloc system memory"=${gb * 1e9},"In use system memory"=1}`)
  setGpu(1)
  const battery = join(tmp, "battery")
  /** Writes what pmset would print for this charge. */
  const setBattery = (percent: number, source: "Battery" | "AC" = "Battery") =>
    writeFileSync(
      battery,
      `Now drawing from '${source} Power'\n -InternalBattery-0 (id=1)\t${percent}%; discharging; 1:15 remaining present: true\n`,
    )
  setBattery(80, "AC")
  const osascript = join(tmp, "osascript")
  writeFileSync(osascript, `#!/bin/sh\necho "$*" >> '${join(tmp, "notices")}'\n`, { mode: 0o700 })
  /** The charge named in each notification so far. */
  const notices = async () => {
    const file = Bun.file(join(tmp, "notices"))
    return (await file.exists())
      ? [...(await file.text()).matchAll(/(\d+)%です。電源をつないでください/g)].map(match => match[1])
      : []
  }
  await Bun.write(join(cwd, "tracked"), "fixture")
  expect(Bun.spawnSync(["git", "init", "-q", cwd]).exitCode).toBe(0)
  expect(Bun.spawnSync(["git", "-C", cwd, "add", "tracked"]).exitCode).toBe(0)

  async function command(args: string[], extra: Record<string, string> = {}, workdir = cwd) {
    const child = Bun.spawn([process.execPath, cli, ...args], {
      cwd: workdir,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LOCAL_JOB_QUEUE_STATE: state,
        LOCAL_JOB_QUEUE_PRESSURE_FILE: pressure,
        LOCAL_JOB_QUEUE_GPU_FILE: gpu,
        LOCAL_JOB_QUEUE_BATTERY_FILE: battery,
        LOCAL_JOB_QUEUE_OSASCRIPT: osascript,
        ...extra,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { stdout, stderr, code, pid: child.pid }
  }
  async function output(args: string[], extra?: Record<string, string>) {
    const child = await command(args, extra)
    if (child.code !== 0) throw Error(child.stderr || `CLI exited ${child.code}`)
    return child.stdout
  }
  async function submit(args: string[], extra?: Record<string, string>, workdir?: string) {
    const child = await command(["submit", ...args], extra, workdir)
    if (child.code !== 0) throw Error(child.stderr)
    return { ...(JSON.parse(child.stdout) as Receipt), pid: child.pid }
  }
  async function status(id: string) {
    return JSON.parse(await output(["status", id])) as Status
  }
  async function snapshot() {
    return JSON.parse(await output(["status"])) as { runner: number | null; heldFor: string | null; jobs: Status[] }
  }
  async function wait(id: string) {
    return JSON.parse(await output(["wait", id])) as Status
  }
  async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean) {
    // The test samples an observable condition; the CLI itself watches the change file.
    for (let attempt = 0; attempt < 200; attempt++) {
      const value = await read()
      if (ok(value)) return value
      await Bun.sleep(25)
    }
    throw Error("Observable condition was not reached")
  }
  function gate(name: string, options: string[] = []) {
    const fifo = join(tmp, name)
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
    const args = [
      ...options,
      "--",
      "/bin/sh",
      "-c",
      'echo "$CARGO_BUILD_JOBS:$RUST_TEST_THREADS"; read -r gate < "$1"; echo "$gate"',
      "job",
      fifo,
    ]
    return {
      args,
      release: async (line = name) => {
        const fd = await until(
          () => {
            try {
              return openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK)
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ENXIO") return -1
              throw error
            }
          },
          fd => fd >= 0,
        )
        try {
          writeFileSync(fd, line + "\n")
        } finally {
          closeSync(fd)
        }
      },
    }
  }
  async function cleanup() {
    if (await Bun.file(join(state, "queue.sqlite")).exists()) {
      await until(snapshot, value => value.runner === null).catch(() => {})
    }
    rmSync(tmp, { recursive: true, force: true })
  }
  return {
    tmp,
    cwd,
    state,
    pressure,
    gpu,
    setGpu,
    battery,
    setBattery,
    osascript,
    notices,
    command,
    output,
    submit,
    status,
    snapshot,
    wait,
    until,
    cleanup,
    gate,
  }
}

function isLive(pid: number) {
  const status = Bun.spawnSync(["/bin/ps", "-p", String(pid), "-o", "stat="])
    .stdout.toString()
    .trim()
  return status !== "" && !status.startsWith("Z")
}

const runningIds = (value: { jobs: Status[] }) => value.jobs.filter(job => job.phase === "running").map(job => job.id)

test("12 independent submissions leave no waiting processes; memory, CPU and exclusivity are enforced", async () => {
  const f = await fixture()
  try {
    await f.output(["configure", "--cpu", "4", "--memory-mib", "2048"])
    const otherRepo = join(f.tmp, "other-repo")
    expect(Bun.spawnSync(["git", "init", "-q", otherRepo]).exitCode).toBe(0)
    const browser = f.gate("browser", ["--class", "browser", "--resource", "port:8080", "--timeout", "10"])
    const active = await f.submit(browser.args)
    await f.until(
      () => f.status(active.id),
      value => value.phase === "running",
    )
    const jobs = await Promise.all(
      Array.from({ length: 10 }, (_, index) => f.submit(["--", "/bin/echo", String(index)], {}, otherRepo)),
    )
    expect((await f.snapshot()).jobs.filter(job => job.phase === "queued").length).toBe(10)
    const sole = f.gate("sole", ["--class", "measurement", "--priority", "2", "--timeout", "10"])
    const barrier = await f.submit(sole.args)
    const receipts = [active, barrier, ...jobs]
    expect(new Set(receipts.map(job => job.pid)).size).toBe(12)
    expect(receipts.every(job => !isLive(job.pid))).toBe(true)
    const busy = await f.snapshot()
    expect(busy.jobs.filter(job => job.phase === "running").map(job => job.id)).toEqual([active.id])
    const ps = Bun.spawnSync(["/bin/ps", "-axo", "command="]).stdout.toString()
    expect(busy.jobs.filter(job => job.phase === "queued").length).toBe(11)
    expect(busy.jobs.filter(job => job.phase === "queued").every(job => !ps.includes(`_job ${job.id}`))).toBe(true)

    await browser.release()
    await f.until(
      () => f.status(barrier.id),
      value => value.phase === "running",
    )
    expect((await f.snapshot()).jobs.filter(job => job.phase === "running").map(job => job.id)).toEqual([barrier.id])
    await sole.release()
    await Promise.all(jobs.map(job => f.wait(job.id)))
    expect(await f.output(["log", active.id])).toBe("2:2\nbrowser\n")
    expect(await f.output(["log", barrier.id])).toBe("4:4\nsole\n")
    for (const [index, job] of jobs.entries()) {
      expect(await f.output(["log", job.id])).toBe(String(index) + "\n")
    }
    await f.until(f.snapshot, value => value.runner === null)
    await f.until(
      () => isLive(busy.runner!),
      live => !live,
    )
    expect(statSync(f.state).mode & 0o777).toBe(0o700)
    expect(statSync(join(f.state, "queue.sqlite")).mode & 0o777).toBe(0o600)
    expect(statSync(join(f.state, "logs", `${active.id}.log`)).mode & 0o777).toBe(0o600)

    await f.output(["configure", "--cpu", "4", "--memory-mib", "4096"])
    const first = f.gate("first-port", ["--resource", "port:8080", "--timeout", "10"])
    const second = f.gate("second-port", ["--resource", "port:8080", "--timeout", "10"])
    const third = f.gate("third-port", ["--resource", "port:8081", "--timeout", "10"])
    await f.submit(first.args)
    const thirdJob = await f.submit(third.args)
    await f.until(f.snapshot, value => value.jobs.filter(job => job.phase === "running").length === 2)
    const cpuBound = await f.submit(["--", "/bin/echo", "queued at CPU limit"])
    expect((await f.status(cpuBound.id)).phase).toBe("queued")
    const secondJob = await f.submit(second.args)
    expect((await f.status(secondJob.id)).phase).toBe("queued")
    await third.release()
    await f.wait(thirdJob.id)
    expect((await f.wait(cpuBound.id)).result?.exitCode).toBe(0)
    expect((await f.status(secondJob.id)).phase).toBe("queued")
    await first.release()
    await f.until(
      () => f.status(secondJob.id),
      value => value.phase === "running",
    )
    await second.release()
    await f.wait(secondJob.id)
    console.log(
      "observed: 12 submitters exited, 11 queued jobs had zero supervisors, grants 2:2/4:4, one measurement alone, port conflict serialized",
    )
  } finally {
    await f.cleanup()
  }
})

test("critical memory pressure lets one job run at a time until the level drops", async () => {
  const f = await fixture()
  try {
    const gates = ["a", "b", "c"].map(name => f.gate(name, ["--timeout", "60"]))
    writeFileSync(f.pressure, "4")
    const [a, b, c] = [await f.submit(gates[0].args), await f.submit(gates[1].args), await f.submit(gates[2].args)]
    // With nothing running, one job still starts.
    await f.until(
      () => f.status(a.id),
      value => value.phase === "running",
    )
    const held = await f.until(f.snapshot, value => value.heldFor === "memory")
    expect(runningIds(held)).toEqual([a.id])
    await gates[0].release()
    await f.until(
      () => f.status(b.id),
      value => value.phase === "running",
    )
    expect(runningIds(await f.snapshot())).toEqual([b.id])

    // Nothing else changes in the queue here, so only the runner's own check can notice the drop.
    writeFileSync(f.pressure, "2")
    await f.until(
      () => f.status(c.id),
      value => value.phase === "running",
    )
    expect((await f.snapshot()).heldFor).toBe(null)

    // An unreadable level counts as normal.
    rmSync(f.pressure)
    await gates[1].release()
    await f.wait(b.id)
    const last = await f.submit(["--", "/bin/echo", "beside c"])
    expect((await f.wait(last.id)).result?.exitCode).toBe(0)
    expect(runningIds(await f.snapshot())).toEqual([c.id])
    await gates[2].release()
    await f.wait(c.id)
  } finally {
    await f.cleanup()
  }
})

test("a large GPU allocation holds jobs until it falls below the lower threshold", async () => {
  const f = await fixture()
  try {
    const gates = ["a", "b", "c", "d"].map(name => f.gate(name, ["--timeout", "60"]))
    const running = (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    f.setGpu(61)
    const [a, b, c] = [await f.submit(gates[0].args), await f.submit(gates[1].args), await f.submit(gates[2].args)]
    await running(a.id)
    expect(runningIds(await f.until(f.snapshot, value => value.heldFor === "gpu-memory"))).toEqual([a.id])

    // Between the thresholds the gate stays closed. Starting b makes the runner decide about c again.
    f.setGpu(45)
    await gates[0].release()
    await running(b.id)
    const between = await f.snapshot()
    expect(between.heldFor).toBe("gpu-memory")
    expect(runningIds(between)).toEqual([b.id])

    // The runner exits whenever the queue empties, so a new one has to keep the gate closed too.
    process.kill(between.runner!, "SIGKILL")
    await f.until(
      () => isLive(between.runner!),
      live => !live,
    )
    await f.output(["recover"])
    expect(runningIds(await f.until(f.snapshot, value => value.heldFor === "gpu-memory"))).toEqual([b.id])

    f.setGpu(29)
    await running(c.id)
    expect((await f.snapshot()).heldFor).toBe(null)

    // Once open, the same value between the thresholds does not close it.
    f.setGpu(45)
    await gates[1].release()
    await f.wait(b.id)
    const d = await f.submit(gates[3].args)
    await running(d.id)
    expect(runningIds(await f.snapshot()).sort()).toEqual([c.id, d.id].sort())
    await gates[2].release()
    await gates[3].release()
    await f.wait(c.id)
    await f.wait(d.id)
  } finally {
    await f.cleanup()
  }
})

for (const [name, spoil] of [
  ["missing field", (path: string) => writeFileSync(path, '"PerformanceStatistics" = {}')],
  ["failed read", (path: string) => rmSync(path)],
] as const) {
  test(`a ${name} keeps the GPU gate closed and jobs still run one at a time`, async () => {
    const f = await fixture()
    try {
      const gates = ["a", "b", "c", "d"].map(name => f.gate(name, ["--timeout", "60"]))
      f.setGpu(91)
      const jobs: Receipt[] = []
      for (const gate of gates) jobs.push(await f.submit(gate.args))
      await f.until(f.snapshot, value => value.heldFor === "gpu-memory")
      spoil(f.gpu)
      // Each start makes the runner decide about the next job again, now without a readable value.
      for (const index of [0, 1]) {
        await gates[index].release()
        await f.until(
          () => f.status(jobs[index + 1].id),
          value => value.phase === "running",
        )
        const held = await f.snapshot()
        expect(runningIds(held)).toEqual([jobs[index + 1].id])
        expect(held.heldFor).toBe("gpu-memory")
      }

      f.setGpu(29)
      await f.until(
        () => f.status(jobs[3].id),
        value => value.phase === "running",
      )
      expect(runningIds(await f.snapshot()).sort()).toEqual([jobs[2].id, jobs[3].id].sort())
      await gates[2].release()
      await gates[3].release()
      await f.wait(jobs[2].id)
      await f.wait(jobs[3].id)
    } finally {
      await f.cleanup()
    }
  })

  test(`a ${name} counts as normal while no GPU reading has succeeded`, async () => {
    const f = await fixture()
    try {
      spoil(f.gpu)
      const gates = ["a", "b"].map(name => f.gate(name, ["--timeout", "60"]))
      const jobs = [await f.submit(gates[0].args), await f.submit(gates[1].args)]
      await f.until(f.snapshot, value => runningIds(value).length === 2)
      expect((await f.snapshot()).heldFor).toBe(null)
      for (const gate of gates) await gate.release()
      for (const job of jobs) await f.wait(job.id)
    } finally {
      await f.cleanup()
    }
  })
}

test("a GPU allocation that never falls still lets every job run, one at a time", async () => {
  const f = await fixture()
  try {
    f.setGpu(400)
    const log = join(f.tmp, "order")
    const script = 'echo start >> "$1"; sleep 0.2; echo end >> "$1"'
    const jobs = []
    for (const index of [1, 2, 3, 4]) jobs.push(await f.submit(["--", "/bin/sh", "-c", script, `job-${index}`, log]))
    for (const job of jobs) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
    expect(readFileSync(log, "utf8")).toBe("start\nend\n".repeat(4))
  } finally {
    await f.cleanup()
  }
})

test("a rate-limited read keeps its last value, including a failed one, until the interval has passed", () => {
  let now = 5
  let reads = 0
  const read = limitRate(
    () => (++reads === 1 ? undefined : reads),
    1000,
    () => now,
  )
  expect([read(), read()]).toEqual([undefined, undefined])
  now += 999
  expect(read()).toBe(undefined)
  expect(reads).toBe(1)
  now += 1
  expect([read(), read()]).toEqual([2, 2])
})

test("below 30% on battery one job runs at a time in priority order until the power is connected", async () => {
  const f = await fixture()
  try {
    const [a, b, urgent] = ["a", "b", "urgent"].map(name => f.gate(name, ["--timeout", "60"]))
    const running = (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    // At 30% nothing is held.
    f.setBattery(30)
    const first = await f.submit(a.args)
    const beside = await f.submit(["--", "/bin/echo", "beside a"])
    expect((await f.wait(beside.id)).result?.exitCode).toBe(0)
    expect(await f.notices()).toEqual([])

    f.setBattery(29)
    const second = await f.submit(b.args)
    const third = await f.submit(["--priority", "2", ...urgent.args])
    expect(runningIds(await f.until(f.snapshot, value => value.heldFor === "battery"))).toEqual([first.id])
    await a.release()
    await running(third.id)
    const held = await f.snapshot()
    expect(held.heldFor).toBe("battery")
    expect(runningIds(held)).toEqual([third.id])

    // The charge is still low and nothing else changes in the queue, so only the runner's own check can notice this.
    f.setBattery(29, "AC")
    await running(second.id)
    expect((await f.snapshot()).heldFor).toBe(null)
    await b.release()
    await urgent.release()
    for (const job of [first, second, third]) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("below 10% on battery no job starts, a running one finishes, and the power starts the rest", async () => {
  const f = await fixture()
  try {
    f.setBattery(10)
    const gate = f.gate("active", ["--timeout", "60"])
    const active = await f.submit(gate.args)
    await f.until(
      () => f.status(active.id),
      value => value.phase === "running",
    )
    f.setBattery(9)
    const jobs = [await f.submit(["--", "/bin/echo", "1"]), await f.submit(["--priority", "2", "--", "/bin/echo", "2"])]
    await f.until(f.snapshot, value => value.heldFor === "battery")
    await gate.release()
    expect((await f.wait(active.id)).result).toMatchObject({ kind: "exited", exitCode: 0 })
    // The runner decides again after the active job ended. A cancelled job shows that it has done so.
    const probe = await f.submit(["--", "/bin/echo", "probe"])
    await f.output(["cancel", probe.id])
    await f.until(
      () => f.status(probe.id),
      value => value.phase === "done",
    )
    const held = await f.snapshot()
    expect(held.heldFor).toBe("battery")
    expect(
      held.jobs
        .filter(job => job.phase === "queued")
        .map(job => job.id)
        .sort(),
    ).toEqual(jobs.map(job => job.id).sort())
    f.setBattery(3, "AC")
    for (const job of jobs) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("each battery stage is notified once across runners until the power is connected", async () => {
  const f = await fixture()
  try {
    const runOnce = async () => {
      await f.output(["run", "--", "/bin/echo", "once"])
      await f.until(f.snapshot, value => value.runner === null)
    }
    f.setBattery(29)
    await runOnce()
    await f.until(f.notices, value => value.length > 0)
    // A small rise and another runner do not repeat it.
    for (const percent of [28, 31, 29]) {
      f.setBattery(percent)
      await runOnce()
    }
    f.setBattery(9)
    const waiting = await f.submit(["--", "/bin/echo", "waiting"])
    const held = await f.until(f.snapshot, value => value.heldFor === "battery")
    await f.until(f.notices, value => value.length > 1)
    process.kill(held.runner!, "SIGKILL")
    await f.until(
      () => isLive(held.runner!),
      live => !live,
    )
    f.setBattery(8)
    await f.output(["recover"])
    await f.until(f.snapshot, value => value.heldFor === "battery")
    expect(await f.notices()).toEqual(["29", "9"])

    f.setBattery(8, "AC")
    await f.wait(waiting.id)
    await f.until(f.snapshot, value => value.runner === null)
    f.setBattery(7)
    const again = await f.submit(["--", "/bin/echo", "again"])
    await f.until(f.notices, value => value.length > 2)
    f.setBattery(10)
    await f.wait(again.id)
    await f.until(f.snapshot, value => value.runner === null)
    // The power was connected while no runner was alive to see it. Only charging explains the higher value.
    f.setBattery(80)
    await runOnce()
    f.setBattery(29)
    await runOnce()
    await f.until(f.notices, value => value.length > 3)
    expect(await f.notices()).toEqual(["29", "9", "7", "29"])
  } finally {
    await f.cleanup()
  }
})

test("a battery hold is reported while the running jobs fill the capacity", async () => {
  const f = await fixture()
  try {
    const gates = ["a", "b"].map(name => f.gate(name, ["--timeout", "60"]))
    const jobs = [await f.submit(gates[0].args), await f.submit(gates[1].args)]
    await f.until(f.snapshot, value => runningIds(value).length === 2)
    f.setBattery(29)
    jobs.push(await f.submit(["--", "/bin/echo", "waiting"]))
    const held = await f.until(f.snapshot, value => value.heldFor === "battery")
    expect(runningIds(held)).toHaveLength(2)
    for (const gate of gates) await gate.release()
    for (const job of jobs) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("a new runner continues the 10 minutes after which an unreadable battery stops blocking the queue", async () => {
  const f = await fixture()
  try {
    f.setBattery(9)
    const jobs = [await f.submit(["--", "/bin/echo", "1"]), await f.submit(["--", "/bin/echo", "2"])]
    const held = await f.until(f.snapshot, value => value.heldFor === "battery")
    process.kill(held.runner!, "SIGKILL")
    await f.until(
      () => isLive(held.runner!),
      live => !live,
    )
    rmSync(f.battery)
    const db = openDatabase(f.state)
    db.run(
      "UPDATE settings SET value = json_set(value, '$.readAt', json_extract(value, '$.readAt') - 600000) WHERE key = 'battery'",
    )
    db.close()
    await f.output(["recover"])
    for (const job of jobs) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("a low battery is notified while a job runs and nothing else happens in the queue", async () => {
  const f = await fixture()
  let runner: ReturnType<typeof startControlledRunner> | undefined
  try {
    // Leave a queued job behind, so that the controlled runner starts it itself. An adopted job is checked every second.
    f.setBattery(9)
    const gate = f.gate("active", ["--timeout", "600"])
    const active = await f.submit(gate.args)
    const { runner: original } = await f.until(f.snapshot, value => value.heldFor === "battery")
    await f.until(f.notices, value => value.length > 0)
    process.kill(original!, "SIGKILL")
    await f.until(
      () => isLive(original!),
      live => !live,
    )
    f.setBattery(80, "AC")
    // Shorten the battery check but not the job's own limit, which is the only other timer here.
    runner = startControlledRunner(
      f.state,
      `const set = globalThis.setTimeout
       globalThis.setTimeout = (next, delay, ...rest) => set(next, delay <= 60_000 ? Math.min(delay, 200) : delay, ...rest)`,
    )
    await f.until(
      () => f.status(active.id),
      value => value.phase === "running",
    )
    f.setBattery(29)
    expect(await f.until(f.notices, value => value.length > 1)).toEqual(["9", "29"])
    await gate.release()
    await f.wait(active.id)
  } finally {
    await f.cleanup()
    runner?.kill()
  }
})

for (const [name, notifier] of [
  ["fails", "/usr/bin/false"],
  ["does not exist", "/nonexistent/osascript"],
]) {
  test(`jobs run when the notification command ${name}`, async () => {
    const f = await fixture()
    try {
      f.setBattery(29)
      const extra = { LOCAL_JOB_QUEUE_OSASCRIPT: notifier }
      for (const text of ["1", "2"]) expect(await f.output(["run", "--", "/bin/echo", text], extra)).toBe(`${text}\n`)
    } finally {
      await f.cleanup()
    }
  })
}

test("a failed battery read keeps the last stage and counts as normal before the first reading", async () => {
  const f = await fixture()
  try {
    rmSync(f.battery)
    const [a, b, c] = ["a", "b", "c"].map(name => f.gate(name, ["--timeout", "60"]))
    const first = await f.submit(a.args)
    const second = await f.submit(b.args)
    await f.until(f.snapshot, value => runningIds(value).length === 2)

    f.setBattery(29)
    const third = await f.submit(c.args)
    const fourth = await f.submit(["--", "/bin/echo", "fourth"])
    await f.until(f.notices, value => value.length > 0)
    writeFileSync(f.battery, "")
    await a.release()
    await b.release()
    await f.until(
      () => f.status(third.id),
      value => value.phase === "running",
    )
    const held = await f.snapshot()
    expect(held.heldFor).toBe("battery")
    expect(runningIds(held)).toEqual([third.id])

    f.setBattery(9)
    await f.submit(["--", "/bin/echo", "fifth"])
    await f.until(f.notices, value => value.length > 1)
    rmSync(f.battery)
    await c.release()
    await f.wait(third.id)
    await f.until(f.snapshot, value => value.heldFor === "battery")
    expect((await f.status(fourth.id)).phase).toBe("queued")
    f.setBattery(9, "AC")
    for (const job of [first, second, fourth]) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

for (const jobClass of ["light", "measurement"]) {
  test(`short jobs start ahead of a long ${jobClass} job until it has waited 20 minutes`, async () => {
    const f = await fixture()
    try {
      await f.output(["configure", "--cpu", "2", "--memory-mib", "2048"])
      const running = async (id: string) =>
        f.until(
          () => f.status(id),
          value => value.phase === "running",
        )
      const [holder, first, second] = ["holder", "first", "second"].map(name => f.gate(name, ["--timeout", "60"]))
      const long = f.gate("long", ["--class", jobClass, "--timeout", "600"])
      await running((await f.submit(holder.args)).id)
      const longJob = await f.submit(long.args)
      const firstJob = await f.submit(first.args)
      const secondJob = await f.submit(second.args)
      await holder.release()
      await running(firstJob.id)
      expect((await f.status(longJob.id)).phase).toBe("queued")

      const db = openDatabase(f.state)
      db.run("UPDATE jobs SET submitted = submitted - 1200000 WHERE id = ?", [longJob.id])
      db.close()
      await first.release()
      await running(longJob.id)
      expect((await f.status(secondJob.id)).phase).toBe("queued")
      await long.release()
      await running(secondJob.id)
      await second.release()
      await f.wait(secondJob.id)
    } finally {
      await f.cleanup()
    }
  })
}

test("an urgent long job starts before a waiting measurement but not during one", async () => {
  const f = await fixture()
  try {
    await f.output(["configure", "--cpu", "6", "--memory-mib", "6144"])
    const running = (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    const holder = f.gate("holder", ["--timeout", "60"])
    const sole = f.gate("sole", ["--class", "measurement", "--timeout", "60"])
    const urgent = f.gate("urgent", ["--class", "browser", "--priority", "2", "--timeout", "2100"])
    const late = f.gate("late", ["--priority", "2", "--timeout", "2100"])
    await running((await f.submit(holder.args)).id)
    const measurement = await f.submit(sole.args)
    // The time already waited raises the measurement's score above the urgent job's.
    const db = openDatabase(f.state)
    db.run("UPDATE jobs SET submitted = submitted - 180000 WHERE id = ?", [measurement.id])
    db.close()
    const same = await f.submit(["--timeout", "2100", "--", "/bin/echo", "same priority"])
    const urgentJob = await f.submit(urgent.args)
    await running(urgentJob.id)
    const before = await f.snapshot()
    expect(before.jobs.filter(job => job.phase === "queued").map(job => job.id)).toContain(measurement.id)
    await holder.release()
    await urgent.release()
    await running(measurement.id)

    const lateJob = await f.submit(late.args)
    // A cancelled job proves that the runner has looked at the queue since the late job arrived.
    const probe = await f.submit(["--", "/bin/echo", "probe"])
    await f.output(["cancel", probe.id])
    await f.until(
      () => f.status(probe.id),
      value => value.phase === "done",
    )
    expect(runningIds(await f.snapshot())).toEqual([measurement.id])
    await sole.release()
    await running(lateJob.id)
    await late.release()
    for (const job of [same, lateJob]) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("a timeout above 45 minutes is accepted, lowered and explained on stderr", async () => {
  const f = await fixture()
  try {
    const limit = (id: string) => {
      const db = openDatabase(f.state)
      const { spec } = db.query<{ spec: string }, [string]>("SELECT spec FROM jobs WHERE id = ?").get(id)!
      db.close()
      return (JSON.parse(spec) as { timeoutMs: number }).timeoutMs
    }
    for (const jobClass of ["light", "browser", "measurement"]) {
      const lowered = await f.command(["submit", "--class", jobClass, "--timeout", "7200", "--", "/bin/echo", "long"])
      expect(lowered.code).toBe(0)
      expect(lowered.stderr.trim().split("\n")).toHaveLength(1)
      expect(lowered.stderr).toContain("2700")
      expect(limit((JSON.parse(lowered.stdout) as Receipt).id)).toBe(2_700_000)
    }
    const unchanged = await f.command(["submit", "--timeout", "2700", "--", "/bin/echo", "at the cap"])
    expect(unchanged.stderr).toBe("")
    const run = await f.command(["run", "--timeout", "7200", "--", "/bin/sh", "-c", "echo out; exit 7"])
    expect(run).toMatchObject({ code: 7, stdout: "out\n" })
    expect(run.stderr).toContain("2700")
  } finally {
    await f.cleanup()
  }
})

test("a job queued with a larger limit is capped when it starts and a running job keeps its limit", async () => {
  const f = await fixture()
  try {
    await f.output(["configure", "--cpu", "2", "--memory-mib", "2048"])
    const running = async (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    const [holder, queued] = ["holder", "queued"].map(name => f.gate(name, ["--timeout", "90"]))
    const holderJob = await f.submit(holder.args)
    await running(holderJob.id)
    const queuedJob = await f.submit(queued.args)
    // Both jobs look as if they had been submitted before the cap existed.
    const db = openDatabase(f.state)
    db.run("UPDATE jobs SET spec = json_set(spec, '$.timeoutMs', 7200000)")
    const limit = (id: string) =>
      db
        .query<
          { limit: number },
          [string]
        >("SELECT json_extract(spec, '$.timeoutMs') AS 'limit' FROM jobs WHERE id = ?")
        .get(id)!.limit
    await holder.release()
    await running(queuedJob.id)
    expect(limit(holderJob.id)).toBe(7_200_000)
    expect(limit(queuedJob.id)).toBe(2_700_000)
    db.close()
    await queued.release()
    expect((await f.wait(queuedJob.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("status reports no memory hold after the holding runner was killed", async () => {
  const f = await fixture()
  try {
    writeFileSync(f.pressure, "4")
    const gate = f.gate("active", ["--timeout", "60"])
    const active = await f.submit(gate.args)
    const waiting = await f.submit(["--", "/bin/echo", "held"])
    const held = await f.until(f.snapshot, value => value.heldFor === "memory")
    process.kill(held.runner!, "SIGKILL")
    await f.until(
      () => isLive(held.runner!),
      live => !live,
    )
    expect((await f.snapshot()).heldFor).toBe(null)

    // A new runner sees the same pressure and holds again.
    await f.output(["recover"])
    await f.until(f.snapshot, value => value.heldFor === "memory")
    await gate.release()
    await f.wait(active.id)
    expect((await f.wait(waiting.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("a running measurement keeps its slots when the budget is lowered", async () => {
  const f = await fixture()
  try {
    const gate = f.gate("measurement")
    // The slots come from the budget, and the command reports them only after the budget has changed.
    const command = ["/bin/sh", "-c", 'read -r gate < "$1"; echo "$LOCAL_JOB_QUEUE_SLOTS"', "job", gate.args.at(-1)!]
    const options = ["--class", "measurement", "--timeout", "60", "--"]
    const before = await f.submit([...options, ...command])
    await f.until(
      () => f.status(before.id),
      value => value.phase === "running",
    )
    await f.output(["configure", "--cpu", "2", "--memory-mib", "2048"])
    await gate.release()
    await f.wait(before.id)
    expect(await f.output(["log", before.id])).toBe("4\n")
    const after = await f.submit([...options, "/bin/sh", "-c", 'echo "$LOCAL_JOB_QUEUE_SLOTS"'])
    await f.wait(after.id)
    expect(await f.output(["log", after.id])).toBe("2\n")
  } finally {
    await f.cleanup()
  }
})

test("the budget can change while jobs run; they keep their slots and new starts obey it", async () => {
  const f = await fixture()
  try {
    const running = async (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    const [a, b, c, d] = ["a", "b", "c", "d"].map(name => f.gate(name, ["--timeout", "60"]))
    const jobA = await f.submit(a.args)
    const jobB = await f.submit(b.args)
    await running(jobA.id)
    await running(jobB.id)
    const jobC = await f.submit(c.args)
    const jobD = await f.submit(d.args)
    await f.output(["configure", "--cpu", "2", "--memory-mib", "2048"])
    expect((await f.status(jobA.id)).phase).toBe("running")
    await a.release()
    await f.wait(jobA.id)
    // One light job still fills the new budget of two slots.
    expect((await f.status(jobC.id)).phase).toBe("queued")
    await b.release()
    await running(jobC.id)
    expect(await f.output(["log", jobB.id])).toBe("2:2\nb\n")
    expect((await f.status(jobD.id)).phase).toBe("queued")
    // Raising it takes effect without waiting for another queue event.
    await f.output(["configure", "--cpu", "4", "--memory-mib", "4096"])
    await running(jobD.id)

    const tooSmall = await f.command(["configure", "--cpu", "2", "--memory-mib", "1024"])
    expect(tooSmall.stderr).toContain("--memory-mib must be an integer between 2048")
    const db = openDatabase(f.state)
    db.run("INSERT INTO settings VALUES ('launchd', '1')")
    const startMode = await f.command(["configure", "--cpu", "4", "--memory-mib", "4096"])
    db.run("DELETE FROM settings WHERE key = 'launchd'")
    db.close()
    expect(startMode.code).toBe(1)
    expect(startMode.stderr).toContain("--launchd")
    await c.release()
    await d.release()
    await f.wait(jobC.id)
    await f.wait(jobD.id)
  } finally {
    await f.cleanup()
  }
})

test("the synchronous legacy bridge reserves exit 75 and keeps other command exit codes", async () => {
  const f = await fixture()
  try {
    for (const code of [0, 7, 75]) {
      const args = ["--", "/bin/sh", "-c", 'printf "%s" "$LEGACY_COMMAND_ENV"; exit "$1"', "job", String(code)]
      const env = { LEGACY_COMMAND_ENV: "legacy value" }
      const legacy = await f.command(["run", "--legacy-exit-75", "--env", "LEGACY_COMMAND_ENV", ...args], env)
      expect(legacy.stdout).toBe("legacy value")
      expect(legacy.code).toBe(code === 75 ? 1 : code)
    }
    expect((await f.command(["run", "--", "/bin/sh", "-c", "exit 75"])).code).toBe(75)
  } finally {
    await f.cleanup()
  }
})

test("non-interruptible jobs require a timeout and cannot be cancelled after start", async () => {
  const f = await fixture()
  try {
    const invalid = await f.command(["submit", "--non-interruptible", "--", "/bin/true"])
    expect(invalid.code).toBe(1)
    expect(invalid.stderr).toContain("requires an explicit --timeout")
    const gate = f.gate("protected", ["--non-interruptible", "--timeout", "10"])
    const job = await f.submit(gate.args)
    await f.until(
      () => f.status(job.id),
      status => status.phase === "running",
    )
    expect((await f.command(["cancel", job.id])).stderr).toContain("is already running")
    await gate.release()
    expect((await f.wait(job.id)).result).toMatchObject({ kind: "exited", exitCode: 0 })

    const slow = f.gate("protected-deadline", ["--non-interruptible", "--timeout", "1"])
    const deadline = await f.submit(slow.args)
    expect((await f.wait(deadline.id)).result).toMatchObject({ kind: "timed-out", exitCode: 124 })
  } finally {
    await f.cleanup()
  }
})

test("run forwards USER and LOGNAME by default only when set", async () => {
  const f = await fixture()
  try {
    const args = ["run", "--", "/bin/sh", "-c", 'echo "${USER-unset}:${LOGNAME-unset}"']
    expect(await f.output(args, { USER: "alice", LOGNAME: "bob" })).toBe("alice:bob\n")
    expect(await f.output(args)).toBe("unset:unset\n")
  } finally {
    await f.cleanup()
  }
})

test("dedupe follows staged, unstaged, untracked and declared inputs, with opt-in reuse", async () => {
  const f = await fixture()
  try {
    const gate = f.gate("dedupe", ["--resource", "dedupe-gate", "--timeout", "10"])
    const a = await f.submit(gate.args)
    await f.until(
      () => f.status(a.id),
      value => value.phase === "running",
    )
    expect((await f.submit(gate.args)).id).toBe(a.id)
    const changedInput = await f.submit(["--input", "MODE=fast", ...gate.args])
    expect(changedInput.id).not.toBe(a.id)
    writeFileSync(join(f.cwd, "unstaged"), "untracked")
    const untracked = await f.submit(gate.args)
    expect(untracked.id).not.toBe(a.id)
    writeFileSync(join(f.cwd, "tracked"), "staged")
    expect(Bun.spawnSync(["git", "-C", f.cwd, "add", "tracked"]).exitCode).toBe(0)
    writeFileSync(join(f.cwd, "tracked"), "fixture")
    const staged = await f.submit(gate.args)
    expect(staged.id).not.toBe(untracked.id)
    writeFileSync(join(f.cwd, "tracked"), "unstaged new bytes")
    const unstaged = await f.submit(gate.args)
    expect(unstaged.id).not.toBe(staged.id)
    for (const job of [untracked, staged, unstaged]) await f.output(["cancel", job.id])
    await gate.release()
    await f.wait(a.id)
    expect((await f.wait(changedInput.id)).result?.kind).toBe("changed")
    const plain = ["--", "/bin/echo", "result"]
    const done = await f.submit(plain)
    await f.wait(done.id)
    expect((await f.submit(["--reuse", ...plain])).id).toBe(done.id)
    expect((await f.submit(plain)).id).not.toBe(done.id)
    const result = await f.command(
      ["run", "--env", "NAMED_VALUE", "--", "/bin/sh", "-c", 'echo "$NAMED_VALUE:${UNLISTED-unset}"; exit 7'],
      {
        NAMED_VALUE: "passed",
        UNLISTED: "secret-placeholder",
      },
    )
    expect(result.stdout).toBe("passed:unset\n")
    expect(result.code).toBe(7)
    expect(readFileSync(join(f.state, "queue.sqlite")).includes("secret-placeholder")).toBe(false)
    console.log(
      "observed: active joins, four input changes split keys, completed reuse opt-in, exit 7 and named env round trip",
    )
  } finally {
    await f.cleanup()
  }
})

test("runner SIGKILL preserves an executing job and starts queued work once after recovery", async () => {
  const f = await fixture()
  try {
    const gate = f.gate("crash", ["--class", "measurement", "--timeout", "10"])
    const started = await f.submit(gate.args)
    await f.until(
      () => f.status(started.id),
      value => value.phase === "running",
    )
    const queued = await f.submit(["--", "/bin/echo", "queued behind crash"])
    const original = (await f.snapshot()).runner!
    process.kill(original, "SIGKILL")
    await f.until(
      () => isLive(original),
      live => !live,
    )
    await f.output(["recover"])
    await f.until(f.snapshot, value => Boolean(value.runner && value.runner !== original))
    expect((await f.status(queued.id)).phase).toBe("queued")
    await gate.release()
    expect((await f.wait(started.id)).result?.exitCode).toBe(0)
    expect(await f.output(["log", started.id])).toBe("4:4\ncrash\n")
    expect((await f.wait(queued.id)).result?.exitCode).toBe(0)
    expect(await f.output(["log", queued.id])).toBe("queued behind crash\n")
    const lost = f.gate("lost", ["--timeout", "10"])
    const lostJob = await f.submit(lost.args)
    await f.until(
      async () => f.output(["log", lostJob.id]),
      log => log === "2:2\n",
    )
    const rows = Bun.spawnSync(["/bin/ps", "-axo", "pid=,command="]).stdout.toString().split("\n")
    const supervisors = rows.filter(row => row.includes(`_job ${lostJob.id} `))
    expect(supervisors).toHaveLength(1)
    process.kill(Number(supervisors[0].trim().split(/\s+/)[0]), "SIGKILL")
    expect((await f.wait(lostJob.id)).result).toMatchObject({ kind: "interrupted", exitCode: 125 })
    expect(await f.output(["log", lostJob.id])).toBe("2:2\n")
    console.log("observed: runner SIGKILL, active supervisor survived, replacement drained both jobs once")
  } finally {
    await f.cleanup()
  }
})

test("a delayed scheduling commit does not spend supervisor attempts", async () => {
  const f = await fixture()
  try {
    await f.output(["status"])
    const db = openDatabase(f.state)
    db.run("INSERT INTO settings VALUES ('launchd', '1')")
    db.close()
    const job = await f.submit(["--timeout", "15", "--", "/bin/echo", "ran once"])
    const runner = startControlledRunner(
      f.state,
      `const id = process.argv[1]
      const write = queue.write.bind(queue)
      queue.write = task => write(() => {
        const before = queue.job(id)?.token
        const value = task()
        const job = queue.job(id)
        if (job?.phase === "starting" && job.token !== before) Bun.sleepSync(750)
        return value
      })`,
      job.id,
    )
    const done = await f.until(
      () => f.status(job.id),
      status => status.phase === "done",
    )
    expect(await runner.exited).toBe(0)
    expect(done.result).toMatchObject({ kind: "exited", exitCode: 0 })
    expect(await f.output(["log", job.id])).toBe("ran once\n")

    const pending = await f.submit(["--", "/bin/echo", "ran once after reservation was recovered"])
    for (let crash = 0; crash < 3; crash++) {
      const interrupted = startControlledRunner(
        f.state,
        `const id = process.argv[1]
        const write = queue.write.bind(queue)
        queue.write = task => {
          const before = queue.job(id)?.token
          const value = write(task)
          const job = queue.job(id)
          if (job?.phase === "starting" && job.token !== before) process.exit(42)
          return value
        }`,
        pending.id,
      )
      expect(await interrupted.exited).toBe(42)
    }
    const replacement = startControlledRunner(f.state, "")
    expect((await f.wait(pending.id)).result?.exitCode).toBe(0)
    expect(await f.output(["log", pending.id])).toBe("ran once after reservation was recovered\n")
    expect(await replacement.exited).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("a replacement runner frees the slots of a killed inherited supervisor", async () => {
  const f = await fixture()
  let queued: string | undefined
  try {
    const gate = f.gate("inherited", ["--class", "measurement", "--timeout", "45"])
    const job = await f.submit(gate.args)
    await f.until(
      () => f.output(["log", job.id]),
      log => log === "4:4\n",
    )
    queued = (await f.submit(["--", "/bin/echo", "ran after inherited supervisor exited"])).id
    const original = (await f.snapshot()).runner!
    process.kill(original, "SIGKILL")
    await f.until(
      () => isLive(original),
      live => !live,
    )

    const adopted = join(f.tmp, "adopted")
    const runner = startControlledRunner(
      f.state,
      `const [id, adopted] = process.argv.slice(1)
      const lock = queue.lock.bind(queue)
      queue.lock = name => {
        const lease = lock(name)
        if (name === id && !lease) writeFileSync(adopted, "1")
        return lease
      }`,
      job.id,
      adopted,
    )
    await f.until(() => Bun.file(adopted).exists(), Boolean)
    const rows = Bun.spawnSync(["/bin/ps", "-axo", "pid=,command="]).stdout.toString().split("\n")
    const supervisors = rows.filter(row => row.includes(`_job ${job.id} `))
    expect(supervisors).toHaveLength(1)
    process.kill(Number(supervisors[0].trim().split(/\s+/)[0]), "SIGKILL")
    expect(
      (
        await f.until(
          () => f.status(queued!),
          status => status.phase === "done",
        )
      ).result?.exitCode,
    ).toBe(0)
    expect((await f.status(job.id)).result).toMatchObject({ kind: "interrupted", exitCode: 125 })
    expect(await runner.exited).toBe(0)
  } finally {
    if (queued) await f.command(["cancel", queued])
    await f.cleanup()
  }
})

test("timeout kills a detached descendant and only the last owning request can cancel shared work", async () => {
  const f = await fixture()
  try {
    const pidPath = join(f.tmp, "descendant")
    const job = await f.submit([
      "--timeout",
      "2",
      "--",
      process.execPath,
      "-e",
      'const child = Bun.spawn(["/bin/sleep", "20"], { detached: true }); await Bun.write(process.argv[1], String(child.pid)); await child.exited',
      pidPath,
    ])
    const child = await f.until(
      async () =>
        Number(
          await Bun.file(pidPath)
            .text()
            .catch(() => "0"),
        ),
      pid => pid > 0,
    )
    expect(isLive(child)).toBe(true)
    expect((await f.wait(job.id)).result).toMatchObject({ kind: "timed-out", exitCode: 124 })
    await f.until(
      () => isLive(child),
      live => !live,
    )

    const gate = f.gate("cancel", ["--timeout", "10"])
    const a = { ORCA_AGENT_SESSION_ID: "test-a" }
    const b = { ORCA_AGENT_SESSION_ID: "test-b" }
    const active = await f.submit(gate.args, a)
    expect((await f.submit(gate.args, b)).id).toBe(active.id)
    await f.until(
      () => f.status(active.id),
      value => value.phase === "running",
    )
    expect((await f.command(["cancel", active.id], { ORCA_AGENT_SESSION_ID: "test-c" })).code).toBe(1)
    await f.output(["cancel", active.id], a)
    expect((await f.status(active.id)).phase).toBe("running")
    await f.output(["cancel", active.id], b)
    expect((await f.wait(active.id)).result).toMatchObject({ kind: "cancelled", exitCode: 130 })
    console.log(
      "observed: timed-out session and detached child stopped; cancelling one requester preserved a joined job",
    )
  } finally {
    await f.cleanup()
  }
})

// mise runs a tool when it is invoked through a link with that tool's name.
const mise = Bun.which("mise")
function miseShim(dir: string) {
  mkdirSync(dir)
  symlinkSync(mise!, join(dir, "bun"))
  return `${dir}:/usr/bin:/bin:/usr/sbin:/sbin`
}
function miseSkipReason() {
  if (!mise) return "mise is not installed"
  const tmp = mkdtempSync(join(tmpdir(), "local-job-queue-mise-"))
  try {
    const env = { HOME: process.env.HOME, PATH: miseShim(join(tmp, "shims")) }
    const probe = Bun.spawnSync(["/usr/bin/env", "bun", "--version"], { cwd: "/", env })
    return probe.exitCode === 0 ? "" : "mise does not provide bun outside a project"
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
const skipMise = miseSkipReason()

test.skipIf(Boolean(skipMise))(
  `the entry point starts in a directory with an untrusted mise.toml${skipMise && ` (skipped: ${skipMise})`}`,
  async () => {
    const f = await fixture()
    try {
      writeFileSync(join(f.cwd, "mise.toml"), '[env]\nFROM_PROJECT = "loaded"\n')
      const env = {
        HOME: process.env.HOME,
        PATH: miseShim(join(f.tmp, "shims")),
        LOCAL_JOB_QUEUE_STATE: f.state,
        // Keeps trust granted below out of the user's own mise state.
        MISE_STATE_DIR: join(f.tmp, "mise-state"),
      }
      const run = (...command: string[]) => {
        const entry = join(import.meta.dir, "../bin/local-job-queue")
        const child = Bun.spawnSync([entry, "run", "--env", "FROM_PROJECT", "--", ...command], { cwd: f.cwd, env })
        return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() }
      }
      const print = ["/bin/sh", "-c", 'echo "$PATH|${FROM_PROJECT-unset}|$1"; exit 7', "job", "two  words"]

      // The project config stays unloaded and the command receives the caller's own PATH.
      expect(run(...print)).toEqual({ code: 7, stdout: `${env.PATH}|unset|two  words\n`, stderr: "" })
      // The queued command still meets mise's own trust check.
      const queued = run("bun", "--version")
      expect(queued.code).not.toBe(0)
      expect(queued.stdout).toContain("not trusted")

      expect(Bun.spawnSync([mise!, "trust", join(f.cwd, "mise.toml")], { cwd: "/", env }).exitCode).toBe(0)
      const trusted = run(...print)
      expect(trusted.code).toBe(7)
      expect(trusted.stdout).toEndWith("|loaded|two  words\n")
    } finally {
      await f.cleanup()
    }
  },
)

test("the default task entry queues locally and runs the same command directly in CI", async () => {
  const f = await fixture()
  try {
    const recipe = ["task", "--", "/bin/sh", "-c", 'echo "${LOCAL_JOB_QUEUE_SLOTS-direct}"; exit 3']
    const direct = await f.command(recipe, { CI: "true" })
    expect(direct.stdout).toBe("direct\n")
    expect(direct.code).toBe(3)
    expect(await Bun.file(join(f.state, "queue.sqlite")).exists()).toBe(false)
    const local = await f.command(recipe)
    expect(local.stdout).toBe("2\n")
    expect(local.code).toBe(3)
  } finally {
    await f.cleanup()
  }
})

test("result mail retries structured failures and sends log metadata after completion", async () => {
  const f = await fixture()
  try {
    const mock = join(f.tmp, "orca")
    const attempts = join(f.tmp, "attempts")
    await Bun.write(
      mock,
      `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs"
const attempts = ${JSON.stringify(attempts)}
appendFileSync(attempts, "attempt\\n")
if (readFileSync(attempts, "utf8").trim().split("\\n").length < 3) {
  console.log(JSON.stringify({ ok: false, error: { message: "transient" } }))
  process.exit(1)
}
await Bun.write(attempts + ".body", await new Response(Bun.stdin.stream()).text())
await Bun.write(attempts + ".args", JSON.stringify(process.argv.slice(2)))
console.log(JSON.stringify({ ok: true }))
`,
    )
    expect(Bun.spawnSync(["chmod", "+x", mock]).exitCode).toBe(0)
    const env = {
      PATH: `${f.tmp}:${process.env.PATH}`,
      ORCA_AGENT_SESSION_ID: "orca_session_id:test",
      ORCA_TERMINAL_HANDLE: "structworker_test",
    }
    const receipt = JSON.parse(await f.output(["task", "--", "/bin/echo", "mail tail"], env)) as Receipt
    await f.wait(receipt.id)
    await f.until(
      async () => JSON.parse(await f.output(["status", receipt.id], env)) as Status,
      status => status.delivery?.delivery === "delivered",
    )
    expect(readFileSync(attempts, "utf8")).toBe("attempt\nattempt\nattempt\n")
    const args = JSON.parse(readFileSync(attempts + ".args", "utf8")) as string[]
    expect(args[args.indexOf("--subject") + 1]).toBe(`Job ${receipt.id} finished`)
    const body = readFileSync(attempts + ".body", "utf8")
    expect(body).toContain("exit 0")
    expect(body).toContain(join(f.state, "logs", `${receipt.id}.log`))
    expect(body).toContain("mail tail")
  } finally {
    await f.cleanup()
  }
})

// Another user's process cannot be created without root, so the kernel's refusal is simulated for one PID.
const refuseSignals = (pidExpression: string) => `
  const kill = process.kill.bind(process)
  process.kill = (pid, value) => {
    if (pid === ${pidExpression}) throw Object.assign(Error("kill EPERM"), { code: "EPERM" })
    return kill(pid, value)
  }`

const spawnTwo = [
  process.execPath,
  "-e",
  `const children = [1, 2].map(() => Bun.spawn(["/bin/sleep", "30"], { detached: true }))
  await Bun.write(process.argv[1], children.map(child => child.pid).join(" "))
  await Bun.sleep(30_000)`,
]

for (const target of ["descendant", "command"] as const) {
  test(`a ${target} that refuses signals is named in the result and the rest is killed`, async () => {
    const f = await fixture()
    let survivor = 0
    try {
      await f.output(["status"])
      const db = openDatabase(f.state)
      db.run("INSERT INTO settings VALUES ('launchd', '1')")
      const pidPath = join(f.tmp, "pids")
      const job = await f.submit(["--timeout", "3", "--", ...spawnTwo, pidPath])
      db.run("UPDATE jobs SET phase = 'starting', token = 'test', started = ? WHERE id = ?", [Date.now(), job.id])
      const refusedPid =
        target === "command" ? "queue.job(id).pgid" : 'Number(readFileSync(pidPath, "utf8").split(" ")[0])'
      const supervisor = startControlled(
        f.state,
        `const { readFileSync } = await import("node:fs")
        const [id, pidPath] = process.argv.slice(1)
        ${refuseSignals(refusedPid)}
        await supervise(queue, id, "test")`,
        job.id,
        pidPath,
      )
      expect(await supervisor.exited).toBe(0)
      const pids = readFileSync(pidPath, "utf8").split(" ").map(Number)
      const leader = db.query<{ pgid: number }, [string]>("SELECT pgid FROM jobs WHERE id = ?").get(job.id)!.pgid
      db.close()
      survivor = target === "command" ? leader : pids[0]
      const { result } = await f.status(job.id)
      expect(result).toMatchObject({ kind: "timed-out", exitCode: 124 })
      expect(result?.detail).toContain(`${survivor} (`)
      expect(isLive(survivor)).toBe(true)
      for (const pid of [leader, ...pids].filter(pid => pid !== survivor)) {
        expect(result?.detail).not.toContain(`${pid} (`)
        await f.until(
          () => isLive(pid),
          live => !live,
        )
      }
    } finally {
      if (survivor) process.kill(survivor, "SIGKILL")
      await f.cleanup()
    }
  })
}

test("recovery finishes a job whose descendant refuses signals", async () => {
  const f = await fixture()
  let survivor = 0
  try {
    const pidPath = join(f.tmp, "pids")
    const job = await f.submit(["--timeout", "20", "--", ...spawnTwo, pidPath])
    const pids = await f.until(
      async () =>
        (
          await Bun.file(pidPath)
            .text()
            .catch(() => "")
        )
          .split(" ")
          .map(Number),
      pids => pids.length === 2,
    )
    survivor = pids[0]
    process.kill((await f.snapshot()).runner!, "SIGKILL")
    const rows = Bun.spawnSync(["/bin/ps", "-axo", "pid=,command="]).stdout.toString().split("\n")
    const supervisor = rows.find(row => row.includes(`_job ${job.id} `))!
    process.kill(Number(supervisor.trim().split(/\s+/)[0]), "SIGKILL")
    const runner = startControlledRunner(f.state, refuseSignals(String(survivor)))
    expect(await runner.exited).toBe(0)
    const { result } = await f.status(job.id)
    expect(result).toMatchObject({ kind: "interrupted", exitCode: 125 })
    expect(result?.detail).toContain(`${survivor} (`)
    await f.until(
      () => isLive(pids[1]),
      live => !live,
    )
  } finally {
    if (survivor) process.kill(survivor, "SIGKILL")
    await f.cleanup()
  }
})

test("process and boot identities do not depend on the timezone or the wall clock", async () => {
  const utc = Bun.spawnSync(["/bin/ps", "-p", String(process.pid), "-o", "lstart="], {
    env: { LC_ALL: "C", TZ: "UTC0" },
  })
  expect(birthOf(process.pid)).toBe(utc.stdout.toString().trim().split(/\s+/).join(" "))
  // A wall-clock step cannot be made in a test. A UUID rules out the adjustable boot time.
  expect((await bootId()).trim()).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)
})

test("a job waiting only for a named resource steps aside, keeps its turn, and is not starved", async () => {
  const f = await fixture()
  try {
    await f.output(["configure", "--cpu", "4", "--memory-mib", "4096"])
    const running = async (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    const phases = async (ids: string[]) => Promise.all(ids.map(async id => (await f.status(id)).phase))
    const port = ["--resource", "port:5184", "--timeout", "90"]
    const holder = f.gate("holder", port)
    const first = f.gate("first", port)
    // The second job also needs a free resource, which the later job must not take ahead of it.
    const second = f.gate("second", [...port, "--resource", "db"])
    const third = f.gate("third", ["--resource", "db", "--timeout", "90"])
    const unrelated = f.gate("unrelated", ["--timeout", "90"])

    const holderJob = await f.submit(holder.args)
    await running(holderJob.id)
    const firstJob = await f.submit(first.args)
    const secondJob = await f.submit(second.args)
    const thirdJob = await f.submit(third.args)
    const unrelatedJob = await f.submit(unrelated.args)
    await running(unrelatedJob.id)
    const waiting = [firstJob.id, secondJob.id, thirdJob.id]
    expect(await phases(waiting)).toEqual(["queued", "queued", "queued"])

    // Small jobs that keep arriving use the free slots but do not pass the first job once its port is free.
    const small = await Promise.all(
      Array.from({ length: 4 }, (_, index) => f.submit(["--", "/bin/echo", String(index)])),
    )
    const late = f.gate("late", ["--timeout", "90"])
    const lateJob = await f.submit(late.args)
    expect(await phases(waiting)).toEqual(["queued", "queued", "queued"])
    await holder.release()
    await running(firstJob.id)
    expect(await phases([secondJob.id, thirdJob.id, lateJob.id])).toEqual(["queued", "queued", "queued"])

    await unrelated.release()
    await Promise.all(small.map(job => f.wait(job.id)))
    await running(lateJob.id)
    expect(await phases([secondJob.id, thirdJob.id])).toEqual(["queued", "queued"])
    await first.release()
    await running(secondJob.id)
    expect(await phases([thirdJob.id])).toEqual(["queued"])
    await late.release()
    await f.wait(lateJob.id)
    expect(await phases([thirdJob.id])).toEqual(["queued"])
    await second.release()
    await running(thirdJob.id)
    await third.release()
    await f.wait(thirdJob.id)
  } finally {
    await f.cleanup()
  }
})

test("a measurement behind a resource-blocked job still drains the queue", async () => {
  const f = await fixture()
  try {
    const port = ["--resource", "port:5184", "--timeout", "20"]
    const holder = f.gate("holder", port)
    const blocked = f.gate("blocked", port)
    const measurement = f.gate("measurement", ["--class", "measurement", "--timeout", "20"])
    const holderJob = await f.submit(holder.args)
    await f.until(
      () => f.status(holderJob.id),
      value => value.phase === "running",
    )
    const blockedJob = await f.submit(blocked.args)
    const measurementJob = await f.submit(measurement.args)
    const small = await f.submit(["--", "/bin/echo", "after measurement"])
    // The port job runs next, so the measurement keeps holding back the small job in both phases.
    for (const [gate, next] of [
      [holder, blockedJob],
      [blocked, measurementJob],
    ] as const) {
      await gate.release()
      await f.until(
        () => f.status(next.id),
        value => value.phase === "running",
      )
      expect((await f.status(small.id)).phase).toBe("queued")
    }
    await measurement.release()
    expect((await f.wait(small.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("jobs that must end before the running ones use the gap ahead of a waiting measurement", async () => {
  const f = await fixture()
  try {
    const running = async (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    const holder = f.gate("holder", ["--class", "browser", "--timeout", "200"])
    const measurement = f.gate("measurement", ["--class", "measurement", "--timeout", "20"])
    const long = f.gate("long", ["--resource", "port:1", "--timeout", "250"])
    const short = f.gate("short", ["--timeout", "80"])
    const holderJob = await f.submit(holder.args)
    const { started } = await running(holderJob.id)
    const measurementJob = await f.submit(measurement.args)
    const longJob = await f.submit(long.args)
    // It fits the gap but shares a resource with the earlier long job, so it keeps its place.
    const behindLong = await f.submit(["--resource", "port:1", "--timeout", "61", "--", "/bin/echo", "behind"])
    const shortJob = await f.submit(short.args)
    const gap = await running(shortJob.id)
    expect(gap.started! + 80_000).toBeLessThanOrEqual(started! + 200_000)
    for (const job of [measurementJob, longJob, behindLong]) expect((await f.status(job.id)).phase).toBe("queued")

    await holder.release()
    await f.wait(holderJob.id)
    expect((await f.status(measurementJob.id)).phase).toBe("queued")
    await short.release()
    const measured = await running(measurementJob.id)
    expect(measured.started!).toBeLessThanOrEqual(started! + 200_000)
    const late = await f.submit(["--timeout", "1", "--", "/bin/echo", "late"])
    expect((await f.snapshot()).jobs.filter(job => job.phase === "running").map(job => job.id)).toEqual([
      measurementJob.id,
    ])
    await measurement.release()
    await running(longJob.id)
    await long.release()
    for (const job of [behindLong, late]) expect((await f.wait(job.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("a job waiting for memory holds the line in the gap ahead of a measurement", async () => {
  const f = await fixture()
  try {
    await f.output(["configure", "--cpu", "6", "--memory-mib", "4096"])
    const running = async (id: string) =>
      f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
    const holder = f.gate("holder", ["--class", "browser", "--timeout", "250"])
    const light = f.gate("light", ["--timeout", "250"])
    const browser = f.gate("browser", ["--class", "browser", "--timeout", "80"])
    const small = f.gate("small", ["--timeout", "80"])
    for (const gate of [holder, light]) await running((await f.submit(gate.args)).id)
    const measurementJob = await f.submit(["--class", "measurement", "--", "/bin/echo", "measured"])
    const browserJob = await f.submit(browser.args)
    const smallJob = await f.submit(small.args)
    // The small job fits the free 1024 MiB, but starting it would keep the earlier browser job out.
    expect((await f.status(smallJob.id)).phase).toBe("queued")
    await light.release()
    await running(browserJob.id)
    expect((await f.status(smallJob.id)).phase).toBe("queued")
    await browser.release()
    await running(smallJob.id)
    await small.release()
    await holder.release()
    expect((await f.wait(measurementJob.id)).result?.exitCode).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("a gap job whose launch was too slow returns to the queue without running", async () => {
  const f = await fixture()
  try {
    await f.output(["status"])
    const db = openDatabase(f.state)
    db.run("INSERT INTO settings VALUES ('launchd', '1')")
    const job = await f.submit(["--timeout", "5", "--", "/bin/echo", "ran once"])
    db.run("UPDATE jobs SET phase = 'starting', token = 'test', started = ? WHERE id = ?", [Date.now(), job.id])
    db.close()
    const supervisor = startControlled(
      f.state,
      'await supervise(queue, process.argv[1], "test", Date.now() + 4_999)',
      job.id,
    )
    expect(await supervisor.exited).toBe(0)
    expect(await f.status(job.id)).toMatchObject({ phase: "queued", started: null, result: null })
    expect(await f.output(["log", job.id])).toBe("")
    const runner = startControlledRunner(f.state, "")
    expect((await f.wait(job.id)).result?.exitCode).toBe(0)
    expect(await f.output(["log", job.id])).toBe("ran once\n")
    expect(await runner.exited).toBe(0)
  } finally {
    await f.cleanup()
  }
})

test("one drain serves the measurements already waiting, and later ones wait their turn", async () => {
  const f = await fixture()
  try {
    const running = async (id: string) => {
      await f.until(
        () => f.status(id),
        value => value.phase === "running",
      )
      return (await f.snapshot()).jobs.filter(job => job.phase === "running").map(job => job.id)
    }
    const measure = (name: string) => f.gate(name, ["--class", "measurement", "--timeout", "90"])
    const holder = f.gate("holder", ["--timeout", "80"])
    const [first, second, later] = ["first", "second", "later"].map(measure)
    const normal = f.gate("normal", ["--timeout", "90"])
    const holderJob = await f.submit(holder.args)
    await running(holderJob.id)
    const firstJob = await f.submit(first.args)
    const normalJob = await f.submit(normal.args)
    const secondJob = await f.submit(second.args)
    await holder.release()
    expect(await running(firstJob.id)).toEqual([firstJob.id])
    const laterJob = await f.submit(later.args)

    // The set of waiting measurements must survive a runner crash.
    const original = (await f.snapshot()).runner!
    process.kill(original, "SIGKILL")
    await f.until(
      () => isLive(original),
      live => !live,
    )
    await f.output(["recover"])
    await first.release()
    expect(await running(secondJob.id)).toEqual([secondJob.id])
    await second.release()
    expect(await running(normalJob.id)).toEqual([normalJob.id])
    expect((await f.status(laterJob.id)).phase).toBe("queued")
    await normal.release()
    expect(await running(laterJob.id)).toEqual([laterJob.id])
    await later.release()
    await f.wait(laterJob.id)
  } finally {
    await f.cleanup()
  }
})

test("the documented command replaces a live runner without losing or repeating jobs", async () => {
  const f = await fixture()
  try {
    const guide = readFileSync(join(import.meta.dir, "../references/rollout.md"), "utf8")
    const replace = guide.match(/```bash\n(# runnerを交代する\n[\s\S]*?)```/)![1]
    const gates = ["a", "b"].map(name => f.gate(name, ["--timeout", "25"]))
    const jobs = await Promise.all(gates.map(gate => f.submit(gate.args)))
    for (const job of jobs)
      await f.until(
        () => f.output(["log", job.id]),
        log => log === "2:2\n",
      )
    const queued = await Promise.all([1, 2, 3].map(index => f.submit(["--", "/bin/echo", `once ${index}`])))
    const original = (await f.snapshot()).runner!
    const run = (state: string) =>
      Bun.spawnSync(["/bin/bash", "-c", replace], {
        env: {
          HOME: process.env.HOME,
          PATH: `${join(import.meta.dir, "../bin")}:${process.env.PATH}`,
          LOCAL_JOB_QUEUE_STATE: state,
          LOCAL_JOB_QUEUE_PRESSURE_FILE: f.pressure,
          LOCAL_JOB_QUEUE_GPU_FILE: f.gpu,
          LOCAL_JOB_QUEUE_BATTERY_FILE: f.battery,
          LOCAL_JOB_QUEUE_OSASCRIPT: f.osascript,
        },
      })
    const unreadable = run("not-an-absolute-path")
    expect(unreadable.exitCode).toBe(1)
    expect(unreadable.stderr.toString()).toContain("runnerの交代を中止しました")
    expect(isLive(original)).toBe(true)
    const shell = run(f.state)
    expect(shell.stderr.toString()).toBe("")
    expect(shell.exitCode).toBe(0)
    expect(isLive(original)).toBe(false)
    const { runner } = await f.until(f.snapshot, value => Boolean(value.runner && value.runner !== original))
    expect(runner).not.toBe(original)
    expect((await f.snapshot()).jobs.filter(job => job.phase === "running")).toHaveLength(2)
    for (const [index, gate] of gates.entries()) {
      await gate.release()
      expect((await f.wait(jobs[index].id)).result).toMatchObject({ kind: "exited", exitCode: 0 })
      expect(await f.output(["log", jobs[index].id])).toBe(`2:2\n${["a", "b"][index]}\n`)
    }
    for (const [index, job] of queued.entries()) {
      expect((await f.wait(job.id)).result?.exitCode).toBe(0)
      expect(await f.output(["log", job.id])).toBe(`once ${index + 1}\n`)
    }
  } finally {
    await f.cleanup()
  }
})
