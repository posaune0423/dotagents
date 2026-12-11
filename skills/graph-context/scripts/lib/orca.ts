// Orca's own stores: agent-session-domain.db (sessions + normalized journal) and orchestration.db (mail, dispatches).
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import type { EdgeKind, Provider } from "./contract"
import { blockText, summarizeInput } from "./claude"
import { BlobStore, cut, item, LIMITS, part, toolResultPart } from "./parts"
import { parseFromHeader, promptPart, promptPreview, type RawSession, TurnBuilder } from "./raw"

type Row = Record<string, any>

export type OrcaSession = {
  id: string
  provider: Provider
  nativeId: string | null
  accountHome: string | null
  cwd: string | null
  title: string | null
  model: string | null
  createdAt: number
  updatedAt: number
}

export type RawEdge = {
  id: string
  kind: EdgeKind
  from: string | null // resolved session id, "orca:items", or "native:<provider>:<id>"
  to: string | null
  at: string
  subject: string
  body: string
}

const PROVIDERS: Record<string, Provider> = { opencode2: "opencode", opencode: "opencode" }
const MAIL_KINDS = new Set<EdgeKind>([
  "worker_done",
  "status",
  "question",
  "handoff",
  "escalation",
  "merge_ready",
  "decision_gate",
])

/** SQLite's datetime('now') text is UTC without a zone; ISO strings pass through. */
export function sqlTime(value: string): string {
  return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(value) ? `${value.replace(" ", "T")}Z` : value
}

function open(file: string): Database | null {
  return existsSync(file) ? new Database(file, { readonly: true }) : null
}

export class Orca {
  readonly sessions: Database | null
  readonly orchestration: Database | null

  constructor(dir: string) {
    this.sessions = open(path.join(dir, "agent-session-domain.db"))
    try {
      this.orchestration = open(path.join(dir, "orchestration.db"))
    } catch (err) {
      this.sessions?.close()
      throw err
    }
  }

  /** Sessions whose lifetime overlaps the range. */
  listSessions(from: Date, to: Date): OrcaSession[] {
    if (!this.sessions) return []
    const rows = this.sessions
      .query(
        `select session_id, record_json from agent_session_records
         where json_valid(record_json)
           and json_extract(record_json, '$.updatedAt') >= ?1
           and json_extract(record_json, '$.createdAt') <= ?2`,
      )
      .all(from.getTime(), to.getTime()) as Row[]
    return rows.map(r => {
      const rec = JSON.parse(r.record_json)
      const handle = rec.providerHandleChain?.at(-1)?.handle ?? {}
      const workspace: string = rec.location?.workspaceId ?? ""
      return {
        id: r.session_id,
        provider: PROVIDERS[rec.provider] ?? rec.provider,
        nativeId: handle.sessionId ?? handle.threadId ?? handle.nativeId ?? null,
        accountHome: rec.accountHome?.path ?? null,
        cwd: rec.launchDirectory ?? (workspace.includes("::") ? workspace.split("::")[1] : null),
        title: rec.conversationName ?? null,
        model: rec.options?.model ?? null,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
      }
    })
  }

  /** Turns from Orca's normalized journal, for providers whose own transcript this skill cannot read. */
  journalSession(s: OrcaSession, store: BlobStore): RawSession | null {
    if (!this.sessions) return null
    const epoch = (
      this.sessions.query("select epoch from journal_chat_state where session_id = ?").get(s.id) as Row | null
    )?.epoch
    const items = this.sessions
      .query(
        `select kind, message_role, payload_json from journal_items
         where session_id = ?1 and (?2 is null or epoch = ?2) and hidden = 0 and root = 1
         order by sequence, sequence_index, ordinal`,
      )
      .all(s.id, epoch ?? null) as Row[]
    if (!items.length) return null
    const done: ReturnType<TurnBuilder["build"]>[] = []
    let turn: TurnBuilder | null = null
    const iso = (ms: number | undefined) =>
      ms ? new Date(ms).toISOString() : (turn?.endedAt ?? new Date(s.createdAt).toISOString())
    const current = (at: string) => (turn ??= new TurnBuilder(at))
    for (const row of items) {
      const payload = JSON.parse(row.payload_json)
      const body = payload.body ?? {}
      const at = iso(payload.observedAt)
      const startsTurn = row.kind === "message" && row.message_role === "user"
      // A new prompt ends the previous turn; its time must not stretch that turn.
      if (!startsTurn) turn?.touch(at)
      if (startsTurn) {
        const text = blockText(body.blocks)
        if (turn) done.push(turn.build(toolResultPart))
        turn = new TurnBuilder(at)
        const from = parseFromHeader(text)
        turn.prompt = promptPreview(text)
        turn.fromHandle = from?.handle ?? null
        turn.added.push(promptPart(store, text))
      } else if (row.kind === "message" && row.message_role === "assistant") {
        const text = blockText(body.blocks)
        if (text.trim()) current(at).reply = cut(text, LIMITS.reply)
      } else if (row.kind === "message" && row.message_role === "system") {
        const text = blockText(body.blocks)
        if (text.trim()) current(at).added.push(part(store, "harness", cut(text, 50), text, { limit: LIMITS.item }))
      } else if (row.kind === "tool-call") {
        const t = current(at)
        const name = body.name ?? body.toolName ?? "tool"
        t.tool(name)
        const out = body.output ?? {}
        const bytes = typeof out.byteLength === "number" ? out.byteLength : String(out.head ?? "").length
        t.results.push(
          item(store, summarizeInput(name, body.input), String(out.head ?? ""), {
            limit: LIMITS.result,
            tokens: Math.ceil(bytes / 4),
          }),
        )
      } else if (row.kind === "turn") {
        const t = current(iso(body.startedAt))
        if (body.startedAt) t.startedAt = iso(body.startedAt)
        t.touch(body.completedAt ? iso(body.completedAt) : undefined)
        const u = body.contextUsage?.used?.usage
        t.window = body.contextUsage?.window?.tokens ?? t.window
        if (u) {
          t.call(payload.itemId ?? at, {
            input: u.inputTokens ?? 0,
            cacheRead: u.cacheReadInputTokens ?? 0,
            cacheWrite: u.cacheCreationInputTokens ?? 0,
            output: u.outputTokens ?? 0,
          })
        }
      }
    }
    if (turn) done.push(turn.build(toolResultPart))
    return {
      provider: s.provider,
      nativeId: s.nativeId ?? s.id,
      source: "orca-journal",
      cwd: s.cwd,
      model: s.model,
      title: s.title,
      base: [],
      turns: done,
      spawns: [],
      returns: [],
      parentNativeId: null,
      subtitle: null,
    }
  }

  /** Dispatches and mail in the range, with both ends resolved where Orca knows them. */
  edges(from: Date, to: Date): RawEdge[] {
    const db = this.orchestration
    if (!db) return []
    const resolve = this.resolver()
    const range = [from.toISOString(), to.toISOString()]
    const out: RawEdge[] = []
    const dispatches = db
      .query(
        `select d.id, d.creator_orca_session_id, d.creator_dispatch_id, d.assignee_orca_session_id, d.assignee_handle,
                d.created_at, r.coordinator_orca_session_id, t.task_title, t.display_name, t.spec
         from dispatch_contexts d
         left join runs r on r.id = d.run_id
         left join tasks t on t.id = d.task_id
         where julianday(d.created_at) between julianday(?1) and julianday(?2)`,
      )
      .all(range[0], range[1]) as Row[]
    for (const d of dispatches) {
      const parent = d.creator_dispatch_id ? resolve(`dispatch:${d.creator_dispatch_id}`) : null
      out.push({
        id: d.id,
        kind: "dispatch",
        from: d.creator_orca_session_id ?? parent ?? d.coordinator_orca_session_id ?? null,
        to: d.assignee_orca_session_id ?? (d.assignee_handle ? resolve(d.assignee_handle) : null),
        at: sqlTime(d.created_at),
        subject: d.task_title ?? d.display_name ?? "dispatch",
        body: d.spec ?? "",
      })
    }
    const mail = db
      .query(
        `select id, from_handle, to_handle, type, subject, body, created_at from messages
         where type not in ('heartbeat', 'dispatch') and julianday(created_at) between julianday(?1) and julianday(?2)`,
      )
      .all(range[0], range[1]) as Row[]
    for (const m of mail) {
      out.push({
        id: m.id,
        kind: MAIL_KINDS.has(m.type) ? m.type : "status",
        from: resolve(m.from_handle),
        to: resolve(m.to_handle),
        at: sqlTime(m.created_at),
        subject: m.subject ?? "",
        body: m.body ?? "",
      })
    }
    return out
  }

  /** Map an Orca mail address to a session id ("orca:items" for the items mailbox). */
  resolver(): (handle: string) => string | null {
    const db = this.orchestration
    const byDispatch = new Map<string, string>()
    const byHandle = new Map<string, string>()
    const byRun = new Map<string, string>()
    if (db) {
      for (const d of db
        .query("select id, assignee_handle, assignee_orca_session_id from dispatch_contexts order by created_at")
        .all() as Row[]) {
        if (!d.assignee_orca_session_id) continue
        byDispatch.set(d.id, d.assignee_orca_session_id)
        if (d.assignee_handle) byHandle.set(String(d.assignee_handle).toLowerCase(), d.assignee_orca_session_id)
      }
      // Orca clears a run's coordinator when its chat is closed; the session that dispatched the run's
      // tasks is still the one its mail was meant for.
      const runs = db.query(
        `select r.id, coalesce(r.coordinator_orca_session_id, (
           select d.creator_orca_session_id from dispatch_contexts d
           where d.run_id = r.id and d.creator_orca_session_id is not null
           group by d.creator_orca_session_id order by count(*) desc limit 1)) as coordinator
         from runs r`,
      )
      for (const r of runs.all() as Row[]) if (r.coordinator) byRun.set(r.id, r.coordinator)
    }
    return raw => {
      const h = raw.trim().toLowerCase()
      if (h === "orca:items") return h
      const [scheme, rest] = h.includes(":") ? [h.slice(0, h.indexOf(":")), h.slice(h.indexOf(":") + 1)] : ["", h]
      if (scheme === "orca_session_id") {
        // Older Claude chats were addressed by their native id: claude_<uuid with underscores>.
        const native = /^claude_([0-9a-f_]{36})$/.exec(rest)
        return native ? `native:claude:${native[1].replaceAll("_", "-")}` : rest
      }
      if (scheme === "dispatch") return byDispatch.get(rest) ?? null
      if (scheme === "run") return byRun.get(rest) ?? null
      return byHandle.get(h) ?? null
    }
  }

  close() {
    this.sessions?.close()
    this.orchestration?.close()
  }
}
