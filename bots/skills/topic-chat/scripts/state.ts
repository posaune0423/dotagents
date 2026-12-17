import { createHash, randomUUID } from "node:crypto"
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { record, requiredText } from "./orca"

export function digest(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex")
}

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT"
}

export function atomicWrite(path: string, contents: string, mode = 0o600) {
  const temp = join(dirname(path), ".topic-chat-" + randomUUID() + ".tmp")
  let fd: number | undefined = openSync(temp, "wx", mode)
  try {
    writeFileSync(fd, contents)
    closeSync(fd)
    fd = undefined
    renameSync(temp, path)
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Preserve the write or close error.
      }
    }
    try {
      unlinkSync(temp)
    } catch {
      // Cleanup must not replace the original error.
    }
    throw error
  }
}

export async function locked<T>(path: string, action: () => Promise<T>): Promise<T> {
  const deadline = performance.now() + 30_000
  while (true) {
    try {
      mkdirSync(path, { mode: 0o700 })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      if (performance.now() >= deadline) throw new Error("Topic chat is busy. See SKILL.md if the lock is stale.")
      await Bun.sleep(100)
    }
  }
  try {
    return await action()
  } finally {
    rmdirSync(path)
  }
}

type Send = {
  phase: "pending" | "sent"
  caller: string
  target: string
  request: string
  brief: string
  title: string
  topic: string
  before: string[]
  chat?: string
}
type State = { links: Record<string, string>; sends: Record<string, Send> }

function receipt(value: unknown): Send {
  const entry = record(value)
  if (entry.phase !== "pending" && entry.phase !== "sent") throw new Error("Invalid send state.")
  if (!Array.isArray(entry.before)) throw new Error("Invalid chat snapshot.")
  return {
    phase: entry.phase,
    caller: requiredText(entry.caller),
    target: requiredText(entry.target),
    request: requiredText(entry.request),
    brief: requiredText(entry.brief),
    title: requiredText(entry.title),
    topic: requiredText(entry.topic),
    before: entry.before.map(requiredText),
    chat: entry.chat === undefined ? undefined : requiredText(entry.chat),
  }
}

export class Journal {
  readonly path: string
  readonly data: State

  constructor(home: string) {
    this.path = join(home, ".topic-chat-state.json")
    try {
      const raw = record(JSON.parse(readFileSync(this.path, "utf8")))
      this.data = {
        links: Object.fromEntries(Object.entries(record(raw.links)).map(([key, value]) => [key, requiredText(value)])),
        sends: Object.fromEntries(Object.entries(record(raw.sends)).map(([key, value]) => [key, receipt(value)])),
      }
    } catch (error) {
      if (!missing(error))
        throw new Error("Cannot read the topic-chat journal. Preserve it and inspect it before retrying.")
      this.data = { links: {}, sends: {} }
    }
  }

  save() {
    atomicWrite(this.path, JSON.stringify(this.data) + "\n")
  }
}
