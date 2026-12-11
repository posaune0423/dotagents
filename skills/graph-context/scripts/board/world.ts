// Everything the board draws for one graph, as data: cards with their places, edges with their curves, and
// the grids that find them by position. Building again replaces it all; nothing here touches the DOM.
import type { Edge, Graph } from "../lib/contract"
import { buildCard, type Card, CARD_W, rowAt } from "./cards"
import { buildEdges, distance, type EdgeView, route } from "./edges"
import { type Box, Grid, overlaps } from "./grid"
import { layout } from "./layout"
import { type Index, indexGraph, type SessionView, viewSession } from "./model"

export type World = {
  graph: Graph
  index: Index
  views: Map<string, SessionView>
  edgesById: Map<string, Edge>
  childrenOf: Map<string, string[]>
  cards: Map<string, Card>
  /** Cards moved or opened by hand, last on top. The rest never overlap, so they draw in any order. */
  raised: Card[]
  edgeViews: EdgeView[]
  edgeViewById: Map<string, EdgeView>
  edgesOfCard: Map<Card, EdgeView[]>
  cardGrid: Grid<Card>
  edgeGrid: Grid<EdgeView>
}

export const boxOf = (c: Card): Box => ({ x0: c.x, y0: c.y, x1: c.x + CARD_W, y1: c.y + c.h })

export function buildWorld(graph: Graph, aspect: number): World {
  const index = indexGraph(graph)
  const views = new Map(graph.sessions.map(x => [x.id, viewSession(x)]))
  const childrenOf = new Map<string, string[]>()
  for (const x of graph.sessions) {
    if (!x.parentId) continue
    const list = childrenOf.get(x.parentId)
    if (list) list.push(x.id)
    else childrenOf.set(x.parentId, [x.id])
  }

  const cards = new Map<string, Card>()
  for (const v of views.values()) cards.set(v.s.id, buildCard(v))
  const positions = layout(
    [...cards.values()].map(c => ({
      id: c.view.s.id,
      startedAt: c.view.s.startedAt,
      parentId: c.view.s.parentId,
      w: CARD_W,
      h: c.h,
    })),
    graph.edges,
    (id, turn) => (turn === null ? null : (cards.get(id)?.anchors.get(turn) ?? null)),
    aspect,
  )
  const cardGrid = new Grid<Card>()
  for (const card of cards.values()) {
    const p = positions.get(card.view.s.id) ?? { x: 0, y: 0 }
    card.x = p.x
    card.y = p.y
    cardGrid.insert(card, boxOf(card))
  }

  const edgeViews = buildEdges(graph.edges, cards)
  const edgesOfCard = new Map<Card, EdgeView[]>()
  const edgeGrid = new Grid<EdgeView>()
  for (const v of edgeViews) {
    edgeGrid.insert(v, v.box)
    for (const c of v.a === v.b ? [v.a] : [v.a, v.b]) {
      const list = edgesOfCard.get(c)
      if (list) list.push(v)
      else edgesOfCard.set(c, [v])
    }
  }
  return {
    graph,
    index,
    views,
    edgesById: new Map(graph.edges.map(e => [e.id, e])),
    childrenOf,
    cards,
    raised: [],
    edgeViews,
    edgeViewById: new Map(edgeViews.map(v => [v.e.id, v])),
    edgesOfCard,
    cardGrid,
    edgeGrid,
  }
}

export function bounds(w: World): Box {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const c of w.cards.values()) {
    x0 = Math.min(x0, c.x)
    y0 = Math.min(y0, c.y)
    x1 = Math.max(x1, c.x + CARD_W)
    y1 = Math.max(y1, c.y + c.h)
  }
  return { x0, y0, x1, y1 }
}

/** Put a card on top of the others, as a drag or an opened list does. */
export function raise(w: World, card: Card) {
  const i = w.raised.indexOf(card)
  if (i >= 0) w.raised.splice(i, 1)
  w.raised.push(card)
}

/**
 * The card's place or height changed: re-route its edges. File it and them again once it rests (refile);
 * while it is dragged, the frame draws it and its edges without asking the grids.
 */
export function moved(w: World, card: Card, refile: boolean) {
  if (refile) w.cardGrid.move(card, boxOf(card))
  for (const v of w.edgesOfCard.get(card) ?? []) {
    route(v)
    if (refile) w.edgeGrid.move(v, v.box)
  }
}

export type Hit =
  | { kind: "card"; card: Card; row: number | null } // row: index into card.rows, null on the header
  | { kind: "edge"; v: EdgeView }

/** What is under a world point: the topmost card, else the nearest edge within tol world units. */
export function hitAt(w: World, x: number, y: number, tol: number): Hit | null {
  const at = { x0: x, y0: y, x1: x, y1: y }
  // Raised cards first, topmost first, by where they are now: one moved mid-drag is filed in the grid
  // only once it rests, so the grid may still hold its old box.
  let top: Card | null = w.raised.findLast(c => overlaps(boxOf(c), at)) ?? null
  if (!top) for (const c of w.cardGrid.query(at)) if (overlaps(boxOf(c), at)) top = c
  if (top) return { kind: "card", card: top, row: rowAt(top, y - top.y) }
  let best: EdgeView | null = null
  let bestD = tol
  for (const v of w.edgeGrid.query({ x0: x - tol, y0: y - tol, x1: x + tol, y1: y + tol })) {
    const d = distance(v, x, y)
    if (d <= bestD) [best, bestD] = [v, d]
  }
  return best ? { kind: "edge", v: best } : null
}
