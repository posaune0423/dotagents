import { closeSync, lstatSync, openSync, readlinkSync, readSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { dlopen, FFIType } from "bun:ffi"
import type { Spec } from "./state.ts"

export const cli = realpathSync(join(import.meta.dir, "cli.ts"))
export const baseEnv = Object.fromEntries(
  ["HOME", "PATH", "TMPDIR"].flatMap(key => (process.env[key] === undefined ? [] : [[key, process.env[key]]])),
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

type Process = { pid: number; parent: number; group: number; birth: string; state: string }

function processes(): Process[] {
  const result = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid=,lstart=,stat="], { env: { LC_ALL: "C" } })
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
      }
    })
}

export function bootId() {
  if (process.platform === "linux") return Bun.file("/proc/sys/kernel/random/boot_id").text()
  const result = Bun.spawnSync(["/usr/sbin/sysctl", "-n", "kern.boottime"])
  if (result.exitCode !== 0) throw Error("Could not determine the boot identity")
  return Promise.resolve(result.stdout.toString().trim())
}

export function birthOf(pid: number) {
  const row = processes().find(row => row.pid === pid)
  if (!row) throw Error("Command launcher exited before execution")
  return row.birth
}

function signal(pid: number, value: NodeJS.Signals) {
  try {
    process.kill(pid, value)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
  }
}

export function killTree(group: number, birth: string) {
  // Stop the original group first, then find and stop descendants that changed groups.
  // Verify the original leader's birth if its PID currently exists.
  const stopped = new Map<number, string>()
  for (;;) {
    const rows = processes()
    const leader = rows.find(row => row.pid === group)
    if (leader && (leader.group !== group || leader.birth !== birth)) break
    const tree = new Set(
      rows
        .filter(row => row.group === group || sessionOf(row.pid) === group || stopped.get(row.pid) === row.birth)
        .map(row => row.pid),
    )
    let size: number
    do {
      size = tree.size
      for (const row of rows) if (tree.has(row.parent)) tree.add(row.pid)
    } while (tree.size !== size)
    const live = rows.filter(row => tree.has(row.pid) && !row.state.startsWith("Z"))
    const fresh = live.filter(row => stopped.get(row.pid) !== row.birth)
    if (fresh.length === 0) {
      for (const row of live) signal(row.pid, "SIGKILL")
      return
    }
    for (const row of fresh) {
      signal(row.pid, "SIGSTOP")
      stopped.set(row.pid, row.birth)
    }
  }
  for (const row of processes()) if (stopped.get(row.pid) === row.birth) signal(row.pid, "SIGKILL")
}

const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  getsid: { args: [FFIType.i32], returns: FFIType.i32 },
})
const sessionOf = libc.symbols.getsid

export function spawnInternal(args: string[], state: string) {
  return Bun.spawn([process.execPath, cli, ...args], {
    cwd: "/",
    env: { ...baseEnv, LOCAL_JOB_QUEUE_STATE: state },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
  })
}
