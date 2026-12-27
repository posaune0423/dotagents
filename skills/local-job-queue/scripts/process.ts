import { closeSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { dlopen, FFIType, ptr } from "bun:ffi"
import type { Spec } from "./state.ts"

export const cli = realpathSync(join(import.meta.dir, "cli.ts"))
export const baseEnv = Object.fromEntries(
  ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME"].flatMap(key =>
    process.env[key] === undefined ? [] : [[key, process.env[key]]],
  ),
) as Record<string, string>

export function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], { env: baseEnv })
  if (result.exitCode !== 0) throw Error(result.stderr.toString().trim() || "git failed")
  return result.stdout
}

export function fingerprint(cwd: string) {
  const repo = git(cwd, "rev-parse", "--show-toplevel").toString().replace(/\n$/, "")
  const hash = new Bun.CryptoHasher("sha256")
  hash.update(git(repo, "rev-parse", "--revs-only", "HEAD"))
  const index = git(repo, "ls-files", "-z", "--stage")
  hash.update(index)
  const paths = git(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
  const decoded = paths.toString()
  if (!Buffer.from(decoded).equals(paths)) throw Error("The checkout contains a path that is not valid UTF-8")
  const entries = new Set(decoded.split("\0"))
  const buffer = Buffer.alloc(128 * 1024)
  for (const entry of [...entries].filter(Boolean).sort()) {
    const file = join(repo, entry)
    hash.update(JSON.stringify(entry))
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) {
      hash.update("missing")
    } else if (stat.isSymbolicLink()) {
      hash.update(JSON.stringify(["symlink", readlinkSync(file)]))
    } else if (stat.isFile()) {
      hash.update(JSON.stringify(["file", stat.mode & 0o111, stat.size]))
      const fd = openSync(file, "r")
      try {
        let length: number
        while ((length = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, length))
      } finally {
        closeSync(fd)
      }
    } else if (stat.isDirectory()) {
      const nested = lstatSync(join(file, ".git"), { throwIfNoEntry: false })
      hash.update(nested ? fingerprint(file) : "directory")
    } else {
      hash.update("special")
    }
  }
  return hash.digest("hex")
}

export function commandEnv(spec: Spec, slots: number) {
  const width = String(slots)
  return {
    ...spec.env,
    LOCAL_JOB_QUEUE_ACTIVE: "1",
    LOCAL_JOB_QUEUE_SLOTS: width,
    CARGO_BUILD_JOBS: width,
    RUST_TEST_THREADS: width,
    RAYON_NUM_THREADS: width,
    CMAKE_BUILD_PARALLEL_LEVEL: width,
    CTEST_PARALLEL_LEVEL: width,
    MAKEFLAGS: `-j${width}`,
    UV_THREADPOOL_SIZE: width,
    GOMAXPROCS: width,
  }
}

type Process = { pid: number; parent: number; group: number; birth: string; state: string; command: string }

function processes(): Process[] {
  // lstart is rendered in local time. A fixed zone keeps birth stable when the host timezone changes.
  const result = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid=,lstart=,stat=,comm="], {
    env: { LC_ALL: "C", TZ: "UTC0" },
  })
  if (result.exitCode !== 0) throw Error("Could not inspect job processes")
  return result.stdout
    .toString()
    .trim()
    .split("\n")
    .map(line => {
      const [pid, parent, group, ...rest] = line.trim().split(/\s+/)
      return {
        pid: Number(pid),
        parent: Number(parent),
        group: Number(group),
        birth: rest.slice(0, 5).join(" "),
        state: rest[5],
        command: rest.slice(6).join(" "),
      }
    })
}

export function bootId() {
  if (process.platform === "linux") return Bun.file("/proc/sys/kernel/random/boot_id").text()
  // kern.boottime moves when the wall clock is stepped; the boot session UUID does not.
  const result = Bun.spawnSync(["/usr/sbin/sysctl", "-n", "kern.bootsessionuuid"])
  if (result.exitCode !== 0) throw Error("Could not determine the boot identity")
  return Promise.resolve(result.stdout.toString().trim())
}

export function birthOf(pid: number) {
  const row = processes().find(row => row.pid === pid)
  if (!row) throw Error("Command launcher exited before execution")
  return row.birth
}

/** Returns false when the process belongs to another user and cannot be signalled. */
function signal(pid: number, value: NodeJS.Signals) {
  try {
    process.kill(pid, value)
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === "EPERM") return false
    if (code !== "ESRCH") throw error
  }
  return true
}

/** Kills the job's processes and returns those that refused the signal. */
export function killTree(group: number, birth: string): Process[] {
  // Stop the original group first, then find and stop descendants that changed groups.
  // Verify the original leader's birth if its PID currently exists.
  const seen = new Map<number, string>()
  const refused: Process[] = []
  for (;;) {
    const rows = processes()
    const leader = rows.find(row => row.pid === group)
    if (leader && (leader.group !== group || leader.birth !== birth)) break
    const tree = new Set(
      rows
        .filter(row => row.group === group || sessionOf(row.pid) === group || seen.get(row.pid) === row.birth)
        .map(row => row.pid),
    )
    let size: number
    do {
      size = tree.size
      for (const row of rows) if (tree.has(row.parent)) tree.add(row.pid)
    } while (tree.size !== size)
    const fresh = rows.filter(row => tree.has(row.pid) && !row.state.startsWith("Z") && seen.get(row.pid) !== row.birth)
    let stopped = false
    for (const row of fresh) {
      seen.set(row.pid, row.birth)
      if (signal(row.pid, "SIGSTOP")) stopped = true
      else refused.push(row)
    }
    // A process that refuses SIGSTOP can keep forking, so only newly stopped ones justify another scan.
    if (!stopped) break
  }
  for (const row of processes()) if (seen.get(row.pid) === row.birth) signal(row.pid, "SIGKILL")
  return refused
}

/** Describes the refused processes that are still running, for the job result. */
export function describeSurvivors(refused: Process[]) {
  if (refused.length === 0) return
  const births = new Map(refused.map(row => [row.pid, row.birth]))
  const alive = processes().filter(row => births.get(row.pid) === row.birth && !row.state.startsWith("Z"))
  if (alive.length === 0) return
  const names = alive.map(row => `${row.pid} (${row.command})`).join(", ")
  return `Could not stop these processes because permission was denied; they are still running: ${names}`
}

const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  getsid: { args: [FFIType.i32], returns: FFIType.i32 },
})
const sessionOf = libc.symbols.getsid

// Tests name a file that holds the level instead of depending on the host.
const pressureFile = process.env.LOCAL_JOB_QUEUE_PRESSURE_FILE

// Opened once and apart from libc, because Linux has no sysctlbyname and dlopen would fail there.
const sysctlbyname = (() => {
  if (process.platform !== "darwin") return
  try {
    return dlopen("/usr/lib/libSystem.B.dylib", {
      sysctlbyname: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
    }).symbols.sysctlbyname
  } catch {
    return
  }
})()
const pressureLevel = Buffer.from("kern.memorystatus_vm_pressure_level\0")

/** Whether macOS reports critical memory pressure. A failed read or another OS counts as normal. */
export function memoryIsCritical() {
  try {
    if (pressureFile) return Number(readFileSync(pressureFile, "utf8")) === 4
    if (!sysctlbyname) return false
    const level = new Int32Array(1)
    const size = new BigUint64Array([BigInt(level.byteLength)])
    return sysctlbyname(ptr(pressureLevel), ptr(level), ptr(size), null, 0) === 0 && level[0] === 4
  } catch {
    return false
  }
}

/** Calls `read` at most once per interval and returns its last result, even a failed one, in between. */
export function limitRate<T>(read: () => T, intervalMs: number, now = () => performance.now()) {
  let last: { at: number; value: T } | undefined
  return () => {
    if (!last || now() - last.at >= intervalMs) last = { at: now(), value: read() }
    return last.value
  }
}

// Tests name a file that holds the ioreg output instead of depending on the host.
const gpuFile = process.env.LOCAL_JOB_QUEUE_GPU_FILE
// One read takes about 17 ms. At the fastest growth measured, the allocation rises by about 0.5GB in this time.
const gpuReadMs = 10_000
// The queue's write transaction is open during the read, so a stuck ioreg must not hold it for long.
const gpuReadTimeoutMs = 1000

function readGpuAllocation() {
  try {
    let text: string
    if (gpuFile) {
      text = readFileSync(gpuFile, "utf8")
    } else {
      if (process.platform !== "darwin") return
      const result = Bun.spawnSync(["/usr/sbin/ioreg", "-r", "-c", "IOAccelerator", "-d", "1"], {
        timeout: gpuReadTimeoutMs,
        killSignal: "SIGKILL",
      })
      if (result.exitCode !== 0) return
      text = result.stdout.toString()
    }
    const bytes = /"Alloc system memory"=(\d+)/.exec(text)?.[1]
    return bytes === undefined ? undefined : Number(bytes)
  } catch {
    return
  }
}

/** Bytes of system memory the GPU driver has allocated, or undefined when that cannot be read. */
export const gpuAllocation = gpuFile ? readGpuAllocation : limitRate(readGpuAllocation, gpuReadMs)

// Names what tests replace. A runner started by the CLI must see the same replacements.
const testEnv = Object.fromEntries(
  ["PRESSURE_FILE", "GPU_FILE", "BATTERY_FILE", "OSASCRIPT"]
    .map(name => `LOCAL_JOB_QUEUE_${name}`)
    .flatMap(key => (process.env[key] ? [[key, process.env[key]]] : [])),
) as Record<string, string>

export function spawnInternal(args: string[], state: string) {
  return Bun.spawn([process.execPath, cli, ...args], {
    cwd: "/",
    env: {
      ...baseEnv,
      LOCAL_JOB_QUEUE_STATE: state,
      ...testEnv,
    },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
  })
}
