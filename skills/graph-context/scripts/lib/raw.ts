// What each source parser returns before graph.ts filters by range and resolves ids.
import type { ContextPart, PartItem, Provider, Usage } from "./contract"
import { BlobStore, cut, item, LIMITS, part } from "./parts"

export type RawTurn = {
  startedAt: string
  endedAt: string
  prompt: string
  /** Orca mail address of the sender ("orca_session_id:…", "structworker_…"), resolved by graph.ts. */
  fromHandle: string | null
  reply: string
  tools: { name: string; count: number }[]
  usage: Usage | null
  added: ContextPart[]
}

/** A child run the transcript started: a Claude Agent tool call. */
export type Spawn = { toolUseId: string; turn: number; at: string }
/** Where a child's result came back: the turn that received the tool result or task notification. */
export type Return = { toolUseId: string; turn: number; at: string }

export type RawSession = {
  provider: Provider
  nativeId: string
  source: string
  cwd: string | null
  model: string | null
  title: string | null
  base: ContextPart[]
  turns: RawTurn[]
  spawns: Spawn[]
  returns: Return[]
  /** Codex child threads name their parent thread; Claude subagents use meta.json instead. */
  parentNativeId: string | null
  /** When the transcript records that its task finished (Codex task_complete); null while it may still run. */
  finishedAt?: string | null
  subtitle: string | null
}

/** Accumulates one turn while a parser walks a transcript. */
export class TurnBuilder {
  startedAt: string
  endedAt: string
  prompt = ""
  fromHandle: string | null = null
  reply = ""
  added: ContextPart[] = []
  results: PartItem[] = []
  private toolCounts = new Map<string, number>()
  private calls = new Map<
    string,
    { context: number; input: number; cacheRead: number; cacheWrite: number; output: number }
  >()
  window: number | null = null

  constructor(at: string) {
    this.startedAt = at
    this.endedAt = at
  }

  touch(at: string | undefined) {
    if (at && at > this.endedAt) this.endedAt = at
  }

  tool(name: string) {
    this.toolCounts.set(name, (this.toolCounts.get(name) ?? 0) + 1)
  }

  /** Record one model call; repeated ids (one per content block) count once. */
  call(id: string, u: { input: number; cacheRead: number; cacheWrite: number; output: number }) {
    this.calls.set(id, { ...u, context: u.input + u.cacheRead + u.cacheWrite })
  }

  hasCalls() {
    return this.calls.size > 0
  }

  build(resultPart: (items: PartItem[]) => ContextPart | null): RawTurn {
    const calls = [...this.calls.values()]
    const peak = calls.reduce<(typeof calls)[number] | null>((a, c) => (!a || c.context > a.context ? c : a), null)
    const last = calls.at(-1)
    const tools = [...this.toolCounts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
    const results = resultPart(this.results)
    const output = calls.reduce((s, c) => s + c.output, 0)
    const added = mergeRepeats(results ? [...this.added, results] : this.added)
    if (output) added.push({ kind: "output", label: "model output", tokens: output, blob: null })
    return {
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      prompt: this.prompt,
      fromHandle: this.fromHandle,
      reply: this.reply,
      tools,
      usage: peak
        ? {
            requests: calls.length,
            peak: peak.context,
            input: peak.input,
            cacheRead: peak.cacheRead,
            cacheWrite: peak.cacheWrite,
            output,
            window: this.window,
            after: last ? last.context + last.output : 0,
          }
        : null,
      added,
    }
  }
}

/** Fold repeated small injections (the same reminder every call) into one part with a count. */
function mergeRepeats(parts: ContextPart[]): ContextPart[] {
  const out: ContextPart[] = []
  const seen = new Map<string, { part: ContextPart; n: number; label: string }>()
  for (const p of parts) {
    const key = `${p.kind}\u0000${p.label}\u0000${p.blob}` // same text only: distinct reminders stay separate
    const prev = p.items ? undefined : seen.get(key)
    if (prev) {
      prev.n += 1
      prev.part.tokens += p.tokens
      prev.part.label = `${prev.label} ×${prev.n}`
      continue
    }
    const copy = { ...p }
    if (!p.items) seen.set(key, { part: copy, n: 1, label: p.label })
    out.push(copy)
  }
  return out
}

const TASK_MARK = "\n=== TASK ===\n"

/** Row preview of a prompt: agent mail drops its "──── From:" header, a dispatch its worker preamble. */
export function promptPreview(text: string): string {
  const task = text.indexOf(TASK_MARK)
  if (task >= 0) return cut(text.slice(task + TASK_MARK.length))
  if (text.startsWith("<task-notification>")) {
    const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]
    return cut(`task notification: ${tag("summary") ?? tag("status") ?? ""}`)
  }
  return cut(parseFromHeader(text) ? text.trimStart().split("\n").slice(1).join("\n") : text)
}

/** The prompt as a context part; an Orca dispatch splits into its worker preamble and the task. */
export function promptPart(store: BlobStore, text: string, label?: string): ContextPart {
  const kind = parseFromHeader(text) || text.includes(TASK_MARK) ? "message" : "prompt"
  const task = text.indexOf(TASK_MARK)
  if (task < 0)
    return part(store, kind, label ?? (kind === "message" ? "agent message" : "prompt"), text, { limit: LIMITS.prompt })
  const items = [
    item(store, "Orca worker preamble", text.slice(0, task), { limit: LIMITS.prompt }),
    item(store, "task", text.slice(task + 1), { limit: LIMITS.prompt }),
  ]
  return part(store, kind, label ?? "dispatch", null, { items })
}

/** Orca prefixes agent mail with "──── From: NAME (handle) (type) ────". */
export function parseFromHeader(text: string): { handle: string; type: string } | null {
  const first = text.trimStart().split("\n", 1)[0]
  if (!first.startsWith("──── From:")) return null
  const m = /\(([^()\s]+)\) \(([a-z_]+)\) ─+\s*$/.exec(first)
  return m ? { handle: m[1].toLowerCase(), type: m[2] } : null
}
