// What the board shows: the loaded graph cut to a period and to the providers left on. Pure.
import { carryAfter, type Graph, type Provider, type Session } from "../lib/contract"
import type { Target } from "./panel"

/** ISO 8601 instants, both inclusive. */
export type Period = { from: string; to: string }

/** Sessions per provider in the graph, most first, so the filter lists what is there. */
export function providerCounts(graph: Graph): [Provider, number][] {
  const counts = new Map<Provider, number>()
  for (const s of graph.sessions) counts.set(s.provider, (counts.get(s.provider) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

/** The graph cut to the period (turns that overlap it, edges sent in it). Sessions keep their identity when untouched. */
export function byPeriod(graph: Graph, period: Period): Graph {
  if (period.from === graph.range.from && period.to === graph.range.to) return graph
  const a = Date.parse(period.from)
  const b = Date.parse(period.to)
  const overlaps = (from: string, to: string) => Date.parse(to) >= a && Date.parse(from) <= b
  const sessions: Session[] = []
  for (const s of graph.sessions) {
    if (!s.turns.length) {
      if (overlaps(s.startedAt, s.endedAt)) sessions.push(s)
      continue
    }
    const turns = s.turns.filter(t => overlaps(t.startedAt, t.endedAt))
    if (!turns.length) continue
    if (turns.length === s.turns.length) {
      sessions.push(s)
      continue
    }
    // Turns cut from the front still carry their history into the first one kept, as the collector does for
    // turns before the range, so a narrower period leaves every kept turn's composition as it was.
    const before = s.turns.indexOf(turns[0])
    const base = s.base.reduce((n, p) => n + p.tokens, 0)
    sessions.push({
      ...s,
      turns,
      turnsBefore: s.turnsBefore + before,
      carriedIn: s.turns.slice(0, before).reduce((c, t) => carryAfter(c, base, t), s.carriedIn),
      startedAt: turns[0].startedAt,
      endedAt: turns.reduce((end, t) => (t.endedAt > end ? t.endedAt : end), turns[0].endedAt),
    })
  }
  const ids = new Set(sessions.map(s => s.id))
  const edges = graph.edges.filter(e => {
    const at = Date.parse(e.at)
    return ids.has(e.from) && ids.has(e.to) && at >= a && at <= b
  })
  return { ...graph, range: period, sessions, edges }
}

/** The graph without the hidden providers' sessions and every edge that touches one. */
export function byProvider(graph: Graph, hidden: ReadonlySet<Provider>): Graph {
  if (!hidden.size) return graph
  const sessions = graph.sessions.filter(s => !hidden.has(s.provider))
  const ids = new Set(sessions.map(s => s.id))
  return { ...graph, sessions, edges: graph.edges.filter(e => ids.has(e.from) && ids.has(e.to)) }
}

/**
 * What a selection becomes in a rebuilt graph: the same item when it is still there, a turn's session when only
 * the turn is gone, else nothing.
 */
export function keepTarget(t: Target | null, graph: Graph): Target | null {
  if (!t) return null
  if (t.kind === "edge") return graph.edges.some(e => e.id === t.id) ? t : null
  const s = graph.sessions.find(x => x.id === t.id)
  if (!s) return null
  if (t.kind === "turn" && !s.turns.some(x => x.index === t.index)) return { kind: "session", id: t.id }
  return t
}
