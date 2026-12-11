// Options collect.ts and serve.ts share: where the sources live and how a time range is read.
import { readdirSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { CollectOptions } from "./graph"

const HOME = os.homedir()

export const SOURCE_OPTIONS = {
  "orca-dir": { type: "string", default: path.join(HOME, "Library", "Application Support", "orca") },
  "claude-dir": { type: "string", multiple: true },
  "codex-dir": { type: "string", multiple: true },
  "bots-dir": { type: "string", default: path.join(HOME, ".orca", "bots") },
  "orca-app": { type: "string", default: "/Applications/Orca.app" },
} as const

export const RANGE_OPTIONS = {
  from: { type: "string" },
  to: { type: "string" },
  last: { type: "string" },
} as const

export const SOURCE_USAGE = `Source overrides (repeatable where noted): --orca-dir, --claude-dir (projects dir, repeatable),
--codex-dir (sessions dir, repeatable), --bots-dir, --orca-app (for bot pictures)`

type SourceArgs = {
  "orca-dir"?: string
  "claude-dir"?: string[]
  "codex-dir"?: string[]
  "bots-dir"?: string
  "orca-app"?: string
}

/** Account homes Orca keeps per profile; most link back to ~/.claude and ~/.codex, collect() dedupes. */
function profileHomes(orcaDir: string, kind: "claude-profiles" | "codex-accounts", sub: string): string[] {
  const root = path.join(orcaDir, kind)
  try {
    return readdirSync(root).map(id => path.join(root, id, "home", sub))
  } catch {
    return []
  }
}

export function sources(args: SourceArgs): Omit<CollectOptions, "from" | "to"> {
  const env = process.env
  const orcaDir = args["orca-dir"] ?? SOURCE_OPTIONS["orca-dir"].default
  const orcaApp = args["orca-app"] ?? SOURCE_OPTIONS["orca-app"].default
  return {
    orcaDir,
    claudeRoots: args["claude-dir"] ?? [
      ...(env.CLAUDE_CONFIG_DIR ? [path.join(env.CLAUDE_CONFIG_DIR, "projects")] : []),
      path.join(HOME, ".claude", "projects"),
      ...profileHomes(orcaDir, "claude-profiles", "projects"),
    ],
    codexRoots: args["codex-dir"] ?? [
      ...(env.CODEX_HOME ? [path.join(env.CODEX_HOME, "sessions")] : []),
      path.join(HOME, ".codex", "sessions"),
      path.join(HOME, ".codex", "archived_sessions"),
      ...profileHomes(orcaDir, "codex-accounts", "sessions"),
    ],
    botsDir: args["bots-dir"] ?? SOURCE_OPTIONS["bots-dir"].default,
    orcaAssets: path.join(orcaApp, "Contents", "Resources", "app.asar.unpacked", "out", "renderer", "assets"),
  }
}

/** Local date or datetime; a bare date as an end bound means the end of that day. */
export function parseTime(value: string, end: boolean): Date {
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]) - 1, Number(day[3])]
    // Local calendar arithmetic, so a daylight-saving day still ends at its own 23:59:59.999.
    const date = end ? new Date(y, m, d, 23, 59, 59, 999) : new Date(y, m, d)
    if (date.getFullYear() !== y || date.getMonth() !== m || date.getDate() !== d) {
      throw new Error(`No such date: ${value}`)
    }
    return date
  }
  const d = new Date(/^\d{4}-\d\d-\d\d \d/.test(value) ? value.replace(" ", "T") : value)
  if (Number.isNaN(d.getTime())) throw new Error(`Cannot read time: ${value}`)
  return d
}

/** The range the flags ask for; the last 24 hours when none is given. Throws on a bad or empty range. */
export function range(args: { from?: string | null; to?: string | null; last?: string | null }): {
  from: Date
  to: Date
} {
  const to = args.to ? parseTime(args.to, true) : new Date()
  let from: Date
  if (args.last) {
    const m = /^(\d+(?:\.\d+)?)([mhd])$/.exec(args.last)
    if (!m) throw new Error(`--last takes a number and m, h or d: ${args.last}`)
    from = new Date(to.getTime() - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "m" | "h" | "d"])
  } else {
    from = args.from ? parseTime(args.from, false) : new Date(to.getTime() - 86_400_000)
  }
  if (Number.isNaN(from.getTime())) throw new Error(`--last reaches before any representable time: ${args.last}`)
  if (from >= to) throw new Error("--from must be before --to")
  return { from, to }
}
