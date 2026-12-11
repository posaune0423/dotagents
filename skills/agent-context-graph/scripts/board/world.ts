// Everything drawn inside #world for one graph: cards, their layout and the edges between them. Building
// again replaces it all; listeners live on the board and look cards up here, so nothing is left behind.
import type { Edge, Graph } from "../lib/contract"
import { buildCard, type Card, measure, place } from "./cards"
import { s } from "./dom"
import { buildEdges, type EdgeView, route } from "./edges"
import { layout } from "./layout"
import { type Index, indexGraph, type SessionView, viewSession } from "./model"

export type World = {
  graph: Graph
  index: Index
  views: Map<string, SessionView>
  edgesById: Map<string, Edge>
  childrenOf: Map<string, string[]>
  cards: Map<string, Card>
  edgeViews: EdgeView[]
  edgeViewById: Map<string, EdgeView>
  edgesOfCard: Map<Card, EdgeView[]>
  svg: SVGSVGElement
}

export function buildWorld(root: HTMLElement, graph: Graph, aspect: number): World {
  const index = indexGraph(graph)
  const views = new Map(graph.sessions.map(x => [x.id, viewSession(x)]))
  const childrenOf = new Map<string, string[]>()
  for (const x of graph.sessions)
    if (x.parentId) childrenOf.set(x.parentId, [...(childrenOf.get(x.parentId) ?? []), x.id])

  const cards = new Map<string, Card>()
  const fragment = document.createDocumentFragment()
  for (const v of views.values()) {
    const card = buildCard(v, index.sessions, graph.images)
    cards.set(v.s.id, card)
    fragment.append(card.el)
  }
  const svg = s("svg", { id: "edges" })
  root.replaceChildren(svg, fragment)
  for (const card of cards.values()) measure(card)

  const positions = layout(
    [...cards.values()].map(c => ({
      id: c.view.s.id,
      startedAt: c.view.s.startedAt,
      parentId: c.view.s.parentId,
      w: c.w,
      h: c.h,
    })),
    graph.edges,
    (id, turn) => (turn === null ? null : (cards.get(id)?.anchors.get(turn) ?? null)),
    aspect,
  )
  for (const card of cards.values()) {
    const p = positions.get(card.view.s.id) ?? { x: 0, y: 0 }
    card.x = p.x
    card.y = p.y
    place(card)
  }

  const edgeViews = buildEdges(svg, graph.edges, cards)
  const edgesOfCard = new Map<Card, EdgeView[]>()
  for (const v of edgeViews) {
    route(v)
    for (const c of new Set([v.a, v.b])) edgesOfCard.set(c, [...(edgesOfCard.get(c) ?? []), v])
  }
  const world: World = {
    graph,
    index,
    views,
    edgesById: new Map(graph.edges.map(e => [e.id, e])),
    childrenOf,
    cards,
    edgeViews,
    edgeViewById: new Map(edgeViews.map(v => [v.e.id, v])),
    edgesOfCard,
    svg,
  }
  sizeEdges(world)
  return world
}

export function bounds(w: World) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const c of w.cards.values()) {
    x0 = Math.min(x0, c.x)
    y0 = Math.min(y0, c.y)
    x1 = Math.max(x1, c.x + c.w)
    y1 = Math.max(y1, c.y + c.h)
  }
  return { x0, y0, x1, y1 }
}

/**
 * The SVG spans the cards plus a margin. A 1px SVG with overflow: visible made Chrome repaint every edge
 * on each pan frame (550 ms a frame at 500 sessions against 17 ms sized).
 */
export function sizeEdges(w: World) {
  if (!w.cards.size) return
  const m = 3000
  const b = bounds(w)
  const [x, y, wd, ht] = [b.x0 - m, b.y0 - m, b.x1 - b.x0 + 2 * m, b.y1 - b.y0 + 2 * m]
  w.svg.style.left = `${x}px`
  w.svg.style.top = `${y}px`
  w.svg.setAttribute("width", String(wd))
  w.svg.setAttribute("height", String(ht))
  w.svg.setAttribute("viewBox", `${x} ${y} ${wd} ${ht}`)
}
