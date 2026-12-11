// What the board derives from the graph before it touches the DOM: per-turn context composition and indexes.
import {
  carryAfter,
  type ContextPart,
  type Edge,
  type Graph,
  type PartKind,
  type Session,
  type Turn,
} from "../lib/contract"

/**
 * Fifteen context kinds cannot each get a hue a reader can tell apart, so bars color by group and the panel
 * names every kind. The hues are the dataviz reference eight, assigned so that every pair of groups that can
 * touch in a stack passes the adjacent CVD (>= 8) and normal-vision (>= 15) checks.
 */
export const GROUPS = {
  harness: { label: "harness", color: "#257de0" }, // system, persona, environment, harness, hook
  instructions: { label: "instructions", color: "#f47230" }, // instructions, memory
  skills: { label: "skills", color: "#00b894" }, // skills listing, loaded SKILL.md
  tools: { label: "tools", color: "#6a4ce2" }, // tool definitions, MCP instructions
  earlier: { label: "earlier turns", color: "#c2c2c2" },
  prompt: { label: "prompt", color: "#f2a600" },
  message: { label: "agent message", color: "#ec4647" },
  results: { label: "tool results", color: "#008a17" },
  output: { label: "output", color: "#a39a90" },
  rest: { label: "unattributed", color: "#e6e6e6" },
} as const
export type Group = keyof typeof GROUPS

const KIND_GROUP: Record<PartKind, Group> = {
  system: "harness",
  persona: "harness",
  instructions: "instructions",
  skills: "skills",
  tools: "tools",
  mcp: "tools",
  memory: "instructions",
  environment: "harness",
  harness: "harness",
  prompt: "prompt",
  message: "message",
  skill: "skills",
  hook: "harness",
  "tool-result": "results",
  output: "output",
}
export const groupOf = (kind: string): Group => KIND_GROUP[kind as PartKind] ?? "rest"

const BASE_ORDER: Group[] = [
  "harness",
  "instructions",
  "skills",
  "tools",
  "prompt",
  "message",
  "results",
  "output",
  "rest",
]
const ADDED_ORDER: Group[] = [
  "prompt",
  "message",
  "instructions",
  "skills",
  "tools",
  "harness",
  "results",
  "output",
  "rest",
]

/** One stretch of a stacked bar: a group, and the kinds inside it with their tokens. */
export type Seg = { group: Group; tokens: number; kinds: [string, number][] }

export type TurnView = {
  turn: Turn
  pos: number // position in session.turns
  segs: Seg[] // base, earlier turns, this turn's additions, unattributed; sums to total
  estimate: number
  total: number // the bar's scale: the measured peak, or the estimate when that is larger or nothing was measured
  peak: number // what the row prints: measured peak, else the estimate
  measured: boolean
}

export type SessionView = {
  s: Session
  base: Seg[]
  baseTokens: number
  turns: TurnView[]
  maxTotal: number
  peak: number
  peakMeasured: boolean
  window: number | null
}

const sum = (xs: { tokens: number }[]) => xs.reduce((n, x) => n + x.tokens, 0)

export function fold(parts: ContextPart[], order: Group[]): Seg[] {
  const byGroup = new Map<Group, Map<string, number>>()
  for (const p of parts) {
    const g = groupOf(p.kind)
    const kinds = byGroup.get(g) ?? new Map<string, number>()
    kinds.set(p.kind, (kinds.get(p.kind) ?? 0) + p.tokens)
    byGroup.set(g, kinds)
  }
  return order.flatMap(g => {
    const kinds = byGroup.get(g)
    if (!kinds) return []
    const list = [...kinds]
    return [{ group: g, tokens: list.reduce((n, [, t]) => n + t, 0), kinds: list }]
  })
}

export function viewSession(s: Session): SessionView {
  const base = fold(s.base, BASE_ORDER)
  const baseTokens = sum(base)
  // History carried into each turn: what the turns before the range left (carriedIn), then carryAfter's rule,
  // so compaction and truncated history never grow it past what the provider actually sent.
  let carried = s.carriedIn
  const turns = s.turns.map((turn, pos): TurnView => {
    const added = fold(turn.added, ADDED_ORDER)
    const addedTokens = sum(added)
    const peak = turn.usage?.peak ?? null
    const earlier = peak === null ? carried : Math.min(carried, Math.max(0, peak - baseTokens - addedTokens))
    const estimate = baseTokens + earlier + addedTokens
    const segs = [...base]
    if (earlier > 0) segs.push({ group: "earlier", tokens: earlier, kinds: [["earlier turns", earlier]] })
    segs.push(...added)
    if (peak !== null && peak > estimate) {
      segs.push({ group: "rest", tokens: peak - estimate, kinds: [["unattributed", peak - estimate]] })
    }
    carried = carryAfter(carried, baseTokens, turn)
    return {
      turn,
      pos,
      segs,
      estimate,
      total: Math.max(peak ?? 0, estimate),
      peak: peak ?? estimate,
      measured: peak !== null,
    }
  })
  const top = turns.reduce<TurnView | null>((best, t) => (!best || t.peak > best.peak ? t : best), null)
  return {
    s,
    base,
    baseTokens,
    turns,
    maxTotal: Math.max(1, ...turns.map(t => t.total)),
    peak: top?.peak ?? baseTokens,
    peakMeasured: top?.measured ?? false,
    window: top?.turn.usage?.window ?? null, // the peak turn's own window, so "peak / window" is one call's numbers
  }
}

/** Edges indexed both ways, by session and by session turn. */
export type Index = {
  sessions: Map<string, Session>
  bySession: Map<string, Edge[]>
  byTurn: Map<string, Edge[]>
}

export const turnKey = (id: string, index: number) => `${id}#${index}`

export function indexGraph(graph: Graph): Index {
  const sessions = new Map(graph.sessions.map(s => [s.id, s]))
  const bySession = new Map<string, Edge[]>()
  const byTurn = new Map<string, Edge[]>()
  const push = (map: Map<string, Edge[]>, key: string, e: Edge) => {
    const list = map.get(key)
    if (list) list.push(e)
    else map.set(key, [e])
  }
  for (const e of graph.edges) {
    if (!sessions.has(e.from) || !sessions.has(e.to)) continue
    push(bySession, e.from, e)
    if (e.to !== e.from) push(bySession, e.to, e)
    if (e.fromTurn !== null) push(byTurn, turnKey(e.from, e.fromTurn), e)
    if (e.toTurn !== null) push(byTurn, turnKey(e.to, e.toTurn), e)
  }
  return { sessions, bySession, byTurn }
}

/** Model families the chip tints by; the name's last path segment decides ("opencode/deepseek-…" is other). */
export type ModelFamily = "claude" | "gpt" | "gemini" | "other"
export function modelFamily(model: string): ModelFamily {
  const name = model.slice(model.lastIndexOf("/") + 1).toLowerCase()
  if (name.startsWith("claude")) return "claude"
  if (/^(gpt|o\d|codex)/.test(name)) return "gpt"
  if (name.startsWith("gemini")) return "gemini"
  return "other"
}

export function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`
  if (n < 999_500) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(n < 9_950_000 ? 1 : 0).replace(/\.0$/, "")}M`
}

/** Estimated numbers carry "≈"; measured ones do not. */
export const fmtEst = (n: number, measured = false) => `${measured ? "" : "≈"}${fmtTokens(n)}`

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" })

export const fmtClock = (iso: string) => clock.format(new Date(iso))
export const fmtFull = (iso: string) => full.format(new Date(iso))
export const fmtDayClock = (iso: string) => `${day.format(new Date(iso))} ${fmtClock(iso)}`

export function fmtSpan(from: string, to: string): string {
  const a = new Date(from)
  const b = new Date(to)
  const end = a.toDateString() === b.toDateString() ? fmtClock(to) : fmtDayClock(to)
  return `${fmtDayClock(from)}–${end}`
}

export function fmtDuration(from: string, to: string): string {
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}
