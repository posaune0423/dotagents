// What the board shows: the loaded graph cut to a period and to the providers left on. Pure.
import type { Graph, Provider, Session } from "../lib/contract"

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
    const before = s.turns.filter(t => Date.parse(t.endedAt) < a).length
    sessions.push({
      ...s,
      turns,
      turnsBefore: s.turnsBefore + before,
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
