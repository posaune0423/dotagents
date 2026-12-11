import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import { parseClaude, type SubagentMeta } from "./claude"
import { parseCodex, ROLLOUT_ID } from "./codex"
import { carryAfter, type Edge, type EdgeKind, type Graph, type Role, type Session, type Turn } from "./contract"
import { Orca, type OrcaSession, type RawEdge } from "./orca"
import { BlobStore, cut, referencedBlobs } from "./parts"
import type { RawSession } from "./raw"

export type CollectOptions = {
  from: Date
  to: Date
  orcaDir: string
  claudeRoots: string[] // Claude Code projects directories
  codexRoots: string[] // Codex sessions directories
  botsDir: string // ~/.orca/bots
  orcaAssets: string | null // Orca.app renderer assets, where bot mascot pictures live
}

type Built = { session: Session; raw: RawSession }

/** Seconds of slack when matching a message to the turn it started. */
const DELIVERY_SLACK_MS = 5_000

const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}
const mtime = (p: string) => {
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}

/** A directory listing, or [] with a warning: one unreadable folder must not stop the other sources. */
function list(dir: string, warnings: string[], recursive = false): string[] {
  try {
    return readdirSync(dir, { recursive }) as string[]
  } catch (err) {
    warnings.push(`${dir}: ${(err as Error).message}`)
    return []
  }
}

function claudeIndex(roots: string[], warnings: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const root of new Set(roots.filter(existsSync).map(real))) {
    for (const name of list(root, warnings)) {
      const full = path.join(root, name)
      if (!name.endsWith(".jsonl") && existsSync(full) && statSync(full).isDirectory()) {
        for (const f of list(full, warnings)) if (f.endsWith(".jsonl")) out.set(f.slice(0, -6), path.join(full, f))
      }
    }
  }
  return out
}

function codexIndex(roots: string[], warnings: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const root of new Set(roots.filter(existsSync).map(real))) {
    for (const rel of list(root, warnings, true)) {
      const id = ROLLOUT_ID.exec(rel)?.[1]
      if (id) out.set(id, path.join(root, rel))
    }
  }
  return out
}

type Bot = { dir: string; name: string; picture: string | null }

function bots(botsDir: string): Bot[] {
  if (!existsSync(botsDir)) return []
  return readdirSync(botsDir, { withFileTypes: true }).flatMap(d => {
    const file = path.join(botsDir, d.name, "bot.json")
    if (!d.isDirectory() || !existsSync(file)) return []
    try {
      const bot = JSON.parse(readFileSync(file, "utf8"))
      return [{ dir: real(path.join(botsDir, d.name)), name: bot.name ?? d.name, picture: bot.avatar ?? null }]
    } catch {
      return []
    }
  })
}

const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" }

/** A bot picture as a data URL. "mascot:D1" is Orca's built-in mascot, bundled as D1-<hash>.svg. */
function pictureUrl(picture: string, assets: string | null): string | null {
  const mascot = /^mascot:([A-Za-z0-9]+)$/.exec(picture)?.[1]
  if (!mascot || !assets || !existsSync(assets)) return null
  const names = readdirSync(assets)
  for (const ext of [".svg", ".webp", ".png"]) {
    const name = names.find(n => new RegExp(`^${mascot}-[A-Za-z0-9_-]{8}\\${ext}$`).test(n))
    if (name) return `data:${MIME[ext]};base64,${readFileSync(path.join(assets, name)).toString("base64")}`
  }
  return null
}

/**
 * Keep the turns that overlap the range; indexes stay positions in the whole session. The left-out earlier
 * turns still carry history into the first kept one, so that is returned as `carried`.
 */
function inRange(raw: RawSession, from: string, to: string): { turns: Turn[]; before: number; carried: number } {
  const turns: Turn[] = []
  const baseTokens = raw.base.reduce((n, p) => n + p.tokens, 0)
  let before = 0
  let carried = 0
  raw.turns.forEach((t, index) => {
    if (t.endedAt < from) {
      before += 1
      carried = carryAfter(carried, baseTokens, t)
    } else if (t.startedAt <= to) {
      const { fromHandle: _, ...rest } = t
      turns.push({ ...rest, index, from: null })
    }
  })
  return { turns, before, carried }
}

/** The sender's turn that was running at `at`, else the last one before it. */
function turnAt(s: Session, at: string): number | null {
  let pick: Turn | null = null
  for (const t of s.turns) if (t.startedAt <= at) pick = t
  return pick?.index ?? null
}

/** The receiver's turn the message started: the first one at or after `at`, preferring one sent by `sender`. */
function turnStartedBy(s: Session, at: string, sender: string): number | null {
  const since = new Date(new Date(at).getTime() - DELIVERY_SLACK_MS).toISOString()
  const later = s.turns.filter(t => t.startedAt >= since)
  return (later.find(t => t.from === sender) ?? later[0])?.index ?? null
}

export async function collect(o: CollectOptions): Promise<Graph> {
  const from = o.from.toISOString()
  const to = o.to.toISOString()
  const since = o.from.getTime()
  const store = new BlobStore()
  const warnings: string[] = []
  /** Orca is one source among several: when it cannot be read, warn and keep the native transcripts. */
  const fromOrca = <T>(what: string, read: () => T, fallback: T): T => {
    try {
      return read()
    } catch (err) {
      warnings.push(`Orca ${what}: ${(err as Error).message}`)
      return fallback
    }
  }
  const orca = fromOrca("databases", () => new Orca(o.orcaDir), null)
  if (orca && !orca.sessions) warnings.push(`no Orca session store in ${o.orcaDir}`)

  const claudeFiles = claudeIndex(o.claudeRoots, warnings)
  const codexFiles = codexIndex(o.codexRoots, warnings)
  const botDirs = bots(o.botsDir)
  const images: Record<string, string> = {}
  const picture = (bot: Bot | undefined): string | null => {
    if (!bot?.picture) return null
    if (!(bot.picture in images)) {
      const url = pictureUrl(bot.picture, o.orcaAssets)
      if (!url) return null
      images[bot.picture] = url
    }
    return bot.picture
  }
  const built = new Map<string, Built>()
  const byNative = new Map<string, string>() // "<provider>:<native id>" -> session id
  const consumed = new Set<string>()

  const read = (file: string, parse: typeof parseClaude) => {
    consumed.add(file)
    try {
      return parse(file, readFileSync(file, "utf8"), store)
    } catch (err) {
      warnings.push(`${file}: ${(err as Error).message}`)
      return null
    }
  }

  const add = (id: string, raw: RawSession, role: Role, extra: Partial<Session> = {}) => {
    const { turns, before, carried } = inRange(raw, from, to)
    if (!turns.length) return
    byNative.set(`${raw.provider}:${raw.nativeId}`, id)
    built.set(id, {
      raw,
      session: {
        id,
        provider: raw.provider,
        role,
        title: raw.title ?? (cut(turns[0].prompt, 80) || raw.nativeId),
        subtitle: raw.subtitle,
        avatar: null,
        cwd: raw.cwd,
        model: raw.model,
        startedAt: turns[0].startedAt,
        endedAt: turns.reduce((m, t) => (t.endedAt > m ? t.endedAt : m), turns[0].endedAt),
        parentId: null,
        nativeId: raw.nativeId,
        source: raw.source,
        turnsBefore: before,
        carriedIn: carried,
        base: raw.base,
        turns,
        ...extra,
      },
    })
  }

  // 1. Sessions Orca tracks, read from the provider's own transcript when there is one.
  const orcaSessions: OrcaSession[] = orca ? fromOrca("sessions", () => orca.listSessions(o.from, o.to), []) : []
  for (const s of orcaSessions) {
    const claude = s.provider === "claude" && s.nativeId ? claudeFiles.get(s.nativeId) : undefined
    const codex = s.provider === "codex" && s.nativeId ? codexFiles.get(s.nativeId) : undefined
    const raw = claude
      ? read(claude, parseClaude)
      : codex
        ? read(codex, parseCodex)
        : fromOrca(`journal of ${s.id}`, () => orca!.journalSession(s, store), null)
    if (!raw) continue
    raw.title = s.title ?? raw.title
    raw.model ??= s.model
    raw.cwd = s.cwd ?? raw.cwd
    const cwd = raw.cwd ? real(raw.cwd) : null
    const bot = botDirs.find(b => cwd && (cwd === b.dir || cwd.startsWith(`${b.dir}${path.sep}`)))
    add(s.id, raw, bot ? "bot" : "chat", bot ? { subtitle: bot.name, avatar: picture(bot) } : {})
  }

  // 2. Transcripts written in the range that Orca does not track.
  for (const [id, file] of claudeFiles) {
    if (!consumed.has(file) && mtime(file) >= since) {
      const raw = read(file, parseClaude)
      if (raw) add(`claude:${id}`, raw, "external")
    }
  }
  const codexChildren: RawSession[] = []
  for (const [id, file] of codexFiles) {
    if (consumed.has(file) || mtime(file) < since) continue
    const raw = read(file, parseCodex)
    if (!raw) continue
    if (raw.parentNativeId) codexChildren.push(raw)
    add(`codex:${id}`, raw, raw.parentNativeId ? "subagent" : "external")
  }

  // 3. Claude subagents next to their parent transcript. A child can run inside the range while its parent
  // has no turn there, so every parent folder is scanned; edges are drawn only when both cards exist.
  const edges: Edge[] = []
  for (const [parentNative, parentFile] of claudeFiles) {
    const dir = path.join(parentFile.slice(0, -".jsonl".length), "subagents")
    if (!existsSync(dir)) continue
    const parentId = byNative.get(`claude:${parentNative}`)
    const parent = parentId ? built.get(parentId) : undefined
    for (const f of list(dir, warnings).filter(f => /^agent-.+\.jsonl$/.test(f))) {
      const file = path.join(dir, f)
      if (mtime(file) < since) continue
      const raw = read(file, parseClaude)
      if (!raw) continue
      let meta: SubagentMeta = {}
      try {
        meta = JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8"))
      } catch {
        /* older Claude Code wrote no meta file */
      }
      raw.title = meta.description ?? raw.title
      raw.subtitle = meta.agentType ?? null
      const id = `claude-sub:${raw.nativeId}`
      add(id, raw, "subagent", { parentId: parent?.session.id ?? null })
      const child = built.get(id)?.session
      if (!child || !parent) continue
      const spawn = parent.raw.spawns.find(s => s.toolUseId === meta.toolUseId)
      const back = parent.raw.returns.find(r => r.toolUseId === meta.toolUseId)
      const keep = (i: number | undefined) =>
        i !== undefined && parent.session.turns.some(t => t.index === i) ? i : null
      edges.push(
        link(
          "subagent",
          parent.session,
          child,
          spawn?.at ?? child.startedAt,
          keep(spawn?.turn),
          child.turns[0].index,
          meta.description,
        ),
      )
      if (back)
        edges.push(
          link(
            "subagent_done",
            child,
            parent.session,
            back.at,
            child.turns.at(-1)!.index,
            keep(back.turn),
            meta.description,
          ),
        )
    }
  }

  // 4. Codex child threads name their parent thread.
  for (const raw of codexChildren) {
    const child = built.get(`codex:${raw.nativeId}`)?.session
    const parentId = raw.parentNativeId ? byNative.get(`codex:${raw.parentNativeId}`) : undefined
    const parent = parentId ? built.get(parentId)?.session : undefined
    if (!child || !parent) continue
    child.parentId = parent.id
    edges.push(
      link(
        "subagent",
        parent,
        child,
        child.startedAt,
        turnAt(parent, child.startedAt),
        child.turns[0].index,
        child.title,
      ),
    )
    // The return only when the child recorded finishing; a child still running has not returned anything.
    const done = raw.finishedAt
    if (done && done <= to)
      edges.push(
        link("subagent_done", child, parent, done, child.turns.at(-1)!.index, turnAt(parent, done), child.title),
      )
  }

  // 5. Orca mail and dispatches, anchored to the turns that sent and received them.
  const resolveHandle = orca
    ? fromOrca(
        "addresses",
        () => orca.resolver(),
        () => null,
      )
    : () => null
  const toSession = (id: string | null) => (id?.startsWith("native:") ? (byNative.get(id.slice(7)) ?? null) : id)
  for (const b of built.values()) {
    b.raw.turns.forEach((t, i) => {
      const turn = b.session.turns.find(x => x.index === i)
      if (turn && t.fromHandle) turn.from = toSession(resolveHandle(t.fromHandle))
    })
  }
  let dropped = 0
  const orcaEdges: RawEdge[] = orca ? fromOrca("mail", () => orca.edges(o.from, o.to), []) : []
  for (const e of orcaEdges) {
    const fromId = toSession(e.from)
    const toId = toSession(e.to)
    if (fromId === "orca:items" || toId === "orca:items") ensureItemsMailbox(built, e.at)
    const sender = fromId ? built.get(fromId)?.session : undefined
    const receiver = toId ? built.get(toId)?.session : undefined
    if (!sender || !receiver || sender === receiver) {
      dropped += 1
      continue
    }
    if (e.kind === "dispatch") {
      if (receiver.role === "chat") receiver.role = "worker"
      receiver.parentId ??= sender.id
    }
    edges.push({
      id: e.id,
      kind: e.kind,
      from: sender.id,
      to: receiver.id,
      fromTurn: turnAt(sender, e.at),
      toTurn: turnStartedBy(receiver, e.at, sender.id),
      at: e.at,
      subject: e.subject,
      blob: store.put(e.body),
    })
  }
  if (dropped) warnings.push(`${dropped} Orca messages had an end outside the range or unknown to this machine`)
  orca?.close()

  const sessions = [...built.values()].map(b => b.session).sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  const parts = sessions.flatMap(s => [...s.base, ...s.turns.flatMap(t => t.added)])
  const keys = [...parts.flatMap(p => [p.blob, ...(p.items ?? []).map(i => i.blob)]), ...edges.map(e => e.blob)]
  return {
    version: 1,
    range: { from, to },
    generatedAt: new Date().toISOString(),
    sessions,
    edges: edges.sort((a, b) => a.at.localeCompare(b.at)),
    blobs: referencedBlobs(store.blobs, keys),
    images,
    warnings,
  }

  function link(
    kind: EdgeKind,
    a: Session,
    b: Session,
    at: string,
    fromTurn: number | null,
    toTurn: number | null,
    subject?: string | null,
  ): Edge {
    return {
      id: `${kind}:${a.id}->${b.id}`,
      kind,
      from: a.id,
      to: b.id,
      fromTurn,
      toTurn,
      at,
      subject: subject ?? kind,
      blob: null,
    }
  }
}

/** Orca's item tracker mails bots; it has no transcript, so it shows as a header-only card. */
function ensureItemsMailbox(built: Map<string, Built>, at: string) {
  const existing = built.get("orca:items")?.session
  if (existing) {
    if (at < existing.startedAt) existing.startedAt = at
    if (at > existing.endedAt) existing.endedAt = at
    return
  }
  const raw: RawSession = {
    provider: "orca",
    nativeId: "orca:items",
    source: "orca",
    cwd: null,
    model: null,
    title: "Orca items",
    base: [],
    turns: [],
    spawns: [],
    returns: [],
    parentNativeId: null,
    subtitle: null,
  }
  built.set("orca:items", {
    raw,
    session: {
      id: "orca:items",
      provider: "orca",
      role: "system",
      title: "Orca items",
      subtitle: "item tracker mailbox",
      avatar: null,
      cwd: null,
      model: null,
      startedAt: at,
      endedAt: at,
      parentId: null,
      nativeId: null,
      source: null,
      turnsBefore: 0,
      carriedIn: 0,
      base: [],
      turns: [],
    },
  })
}
