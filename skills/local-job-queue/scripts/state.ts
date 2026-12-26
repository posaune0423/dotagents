import { Database } from "bun:sqlite"
import { dlopen, FFIType } from "bun:ffi"
import { closeSync, constants, lstatSync, mkdirSync, openSync, rmSync, watch, writeSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import type { BatteryStage } from "./battery.ts"

export const classes = {
  light: { cpu: 2, memory: 1024, exclusive: false },
  browser: { cpu: 2, memory: 2048, exclusive: false },
  measurement: { cpu: 1, memory: 0, exclusive: true },
} as const
/** The longest time a job may run. It bounds how long a measurement waits for running jobs. */
export const maxTimeoutMs = 45 * 60_000
export type JobClass = keyof typeof classes
export type Budget = { cpu: number; memory: number }
export type Wake = { to: string; from: string; chat?: string; executable: string }

/** Critical memory pressure reported by macOS, too much system memory allocated by the GPU driver, or a low battery. */
export type HeldFor = "memory" | "gpu-memory" | "battery"

export type Spec = {
  argv: string[]
  cwd: string
  env: Record<string, string>
  content: string
  class: JobClass
  resources: string[]
  timeoutMs: number
  nonInterruptible?: boolean
}
export type Result = {
  kind: "exited" | "timed-out" | "cancelled" | "interrupted" | "changed" | "failed"
  exitCode: number
  durationMs: number
  detail?: string
}
export type Job = {
  id: string
  key: string
  spec: string
  priority: number
  submitted: number
  phase: "queued" | "starting" | "running" | "done"
  starts: number
  token: string | null
  started: number | null
  pgid: number | null
  birth: string | null
  boot: string | null
  cancelled: 0 | 1
  result: string | null
}
export type Delivery = {
  job: string
  owner: string
  wake: string
  attempts: number
  next: number
  receipt: string | null
}

const library = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
})
const lockExclusiveNonblocking = 2 | 4

function owned(path: string, mode: number) {
  const stat = lstatSync(path)
  if (stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== mode || stat.isSymbolicLink()) {
    throw Error(`Expected an owner-only path (${mode.toString(8)}): ${path}`)
  }
}

export class Queue {
  readonly path: string
  readonly db: Database
  readonly pulse: string
  readonly trigger: string

  constructor() {
    const path = process.env.LOCAL_JOB_QUEUE_STATE ?? join(homedir(), ".local/state/local-job-queue")
    if (!isAbsolute(path)) throw Error("LOCAL_JOB_QUEUE_STATE must be an absolute path")
    process.umask(0o077)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    owned(path, 0o700)
    this.path = path
    for (const dir of ["logs", "pending", "leases"]) {
      const child = join(path, dir)
      mkdirSync(child, { recursive: true, mode: 0o700 })
      owned(child, 0o700)
    }
    this.pulse = join(path, "change")
    this.trigger = join(path, "pending", "work")
    closeSync(openSync(this.pulse, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600))
    const dbPath = join(path, "queue.sqlite")
    closeSync(openSync(dbPath, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600))
    owned(dbPath, 0o600)
    this.db = new Database(dbPath, { strict: true })
    this.db.exec(`
      PRAGMA busy_timeout = 10000;
      PRAGMA synchronous = EXTRA;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, key TEXT NOT NULL, spec TEXT NOT NULL, priority INTEGER NOT NULL,
        submitted INTEGER NOT NULL, phase TEXT NOT NULL DEFAULT 'queued',
        token TEXT, starts INTEGER NOT NULL DEFAULT 0, started INTEGER, pgid INTEGER, birth TEXT, boot TEXT,
        cancelled INTEGER NOT NULL DEFAULT 0, result TEXT
      );
      CREATE INDEX IF NOT EXISTS jobs_lookup ON jobs(key, phase);
      CREATE TABLE IF NOT EXISTS requests (
        job TEXT NOT NULL REFERENCES jobs(id), owner TEXT NOT NULL, wake TEXT, cancelled INTEGER NOT NULL DEFAULT 0,
        delivery TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
        next INTEGER NOT NULL DEFAULT 0, receipt TEXT, error TEXT, PRIMARY KEY (job, owner)
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
  }

  write<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

  notify() {
    // Signal while holding the write transaction. Observers acquire the same transaction,
    // so a submitter crash after commit cannot strand work behind a missed notification.
    const fd = openSync(this.pulse, "r+")
    try {
      writeSync(fd, "1", 0, "utf8")
    } finally {
      closeSync(fd)
    }
  }

  markPending() {
    closeSync(openSync(this.trigger, constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600))
  }

  markIdle() {
    rmSync(this.trigger, { force: true })
  }

  listen(next: () => void) {
    return watch(this.pulse, next)
  }

  lock(name: string): (() => void) | undefined {
    const fd = openSync(
      join(this.path, "leases", name),
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    )
    if (library.symbols.flock(fd, lockExclusiveNonblocking) !== 0) {
      closeSync(fd)
      return
    }
    return () => closeSync(fd)
  }

  log(id: string) {
    return join(this.path, "logs", `${id}.log`)
  }

  job(id: string) {
    return this.db.query<Job, [string]>("SELECT * FROM jobs WHERE id = ?").get(id)
  }

  budget(): Budget {
    const row = this.db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'budget'").get()
    return row ? (JSON.parse(row.value) as Budget) : { cpu: 4, memory: 4096 }
  }

  measurementBatch(): string[] {
    const row = this.db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'measurements'").get()
    return row ? (JSON.parse(row.value) as string[]) : []
  }

  setMeasurementBatch(ids: string[]) {
    this.db.run("INSERT OR REPLACE INTO settings VALUES ('measurements', ?)", [JSON.stringify(ids)])
  }

  /** Why the live runner holds jobs back. A runner that was killed leaves its reason behind, so check the lease. */
  heldFor() {
    const unlock = this.lock("runner")
    if (unlock) {
      unlock()
      return null
    }
    return this.db.query<{ value: HeldFor }, []>("SELECT value FROM settings WHERE key = 'held'").get()?.value ?? null
  }

  /** Kept in the database because a runner exits whenever the queue empties, and the next one must continue. */
  gpuGateClosed() {
    return this.db.query("SELECT 1 FROM settings WHERE key = 'gpu-gate'").get() !== null
  }

  setGpuGateClosed(closed: boolean) {
    if (closed) this.db.run("INSERT OR REPLACE INTO settings VALUES ('gpu-gate', 'closed')")
    else this.db.run("DELETE FROM settings WHERE key = 'gpu-gate'")
  }

  /**
   * `battery-gate` is the stage of the last successful read and `battery-notified` the last stage the owner was told.
   * They are kept in the database so that the next runner neither opens the gate nor repeats a notification.
   */
  batteryStage(key: "battery-gate" | "battery-notified") {
    return this.db.query<{ value: BatteryStage }, [string]>("SELECT value FROM settings WHERE key = ?").get(key)?.value
  }

  setBatteryStage(key: "battery-gate" | "battery-notified", stage: BatteryStage | undefined) {
    if (stage === this.batteryStage(key)) return
    if (stage) this.db.run("INSERT OR REPLACE INTO settings VALUES (?, ?)", [key, stage])
    else this.db.run("DELETE FROM settings WHERE key = ?", [key])
  }

  finish(id: string, result: Result) {
    this.db.run("UPDATE jobs SET phase = 'done', result = ?, token = NULL WHERE id = ?", [JSON.stringify(result), id])
    this.notify()
  }

  close() {
    this.db.close()
  }
}
