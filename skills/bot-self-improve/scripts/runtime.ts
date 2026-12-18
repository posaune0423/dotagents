import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"

export class CliError extends Error {}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !isArray(value)
}

export function object(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

export function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

export function strings(value: unknown): value is string[] {
  return isArray(value) && value.every(element => typeof element === "string")
}

export function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value)
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined
}

export function invalidEvidence(): never {
  throw new CliError("Invalid local evidence or CLI response.")
}

export function parseJson(text: string): unknown {
  return JSON.parse(text)
}

export function readJson(path: string, message: string): unknown {
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const limit = 64 * 1024
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > limit) throw new Error()
    const buffer = Buffer.alloc(limit + 1)
    let size = 0
    while (size < buffer.length) {
      const read = readSync(fd, buffer, size, buffer.length - size, null)
      if (!read) break
      size += read
    }
    if (size > limit) throw new Error()
    return parseJson(buffer.toString("utf8", 0, size))
  } catch {
    throw new CliError(message)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function localDirectory(path: string, create = false): boolean {
  if (create) {
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error
    }
  }
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return false
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new CliError("Expected a real directory owned by the current user with mode 0700.")
  }
  return true
}

export function publish(path: string, value: object): boolean {
  const temp = mkdtempSync(join(dirname(path), ".pending-"))
  const staged = join(temp, "record.json")
  try {
    writeFileSync(staged, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" })
    linkSync(staged, path)
    return true
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false
    throw error
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export async function commandOutput(argv: string[], timeout: number): Promise<string> {
  const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout })
  const limit = 4 * 1024 * 1024
  const stdout = child.stdout.getReader()
  const stderr = child.stderr.getReader()

  async function read(reader: ReadableStreamDefaultReader<Uint8Array>, capture: boolean) {
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) throw new Error("CLI output exceeded the limit.")
      if (capture) chunks.push(chunk.value)
    }
    return capture ? Buffer.concat(chunks, size).toString("utf8") : ""
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("CLI timed out.")), timeout)
  })
  try {
    const [output, , code] = await Promise.race([
      Promise.all([read(stdout, true), read(stderr, false), child.exited]),
      deadline,
    ])
    if (code !== 0) throw new Error("CLI exited unsuccessfully.")
    return output
  } catch (error) {
    child.kill("SIGKILL")
    void stdout.cancel().catch(() => {})
    void stderr.cancel().catch(() => {})
    throw error
  } finally {
    clearTimeout(timer)
  }
}
