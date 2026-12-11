// Edges as SVG curves from the sender's turn row to the receiver's, re-routed only for the cards that move.
import type { Edge } from "../lib/contract"
import type { Card } from "./cards"
import { s } from "./dom"

type Style = { color: string; dash: string | null; round?: true }

export const EDGE_STYLE: Record<string, Style> = {
  dispatch: { color: "#257de0", dash: null },
  worker_done: { color: "#008a17", dash: null },
  question: { color: "#d99400", dash: "2 3" },
  // Round dots 8px apart. Status is about half of all edges; as a "1 3" dash, ~500 of them held zoomed-out
  // frames at 100 ms (dash raster), where these dots stay at one frame.
  status: { color: "#8c8c8c", dash: "0 8", round: true },
  handoff: { color: "#e05a92", dash: null },
  escalation: { color: "#d93b3c", dash: null },
  merge_ready: { color: "#00a383", dash: null },
  decision_gate: { color: "#e5641f", dash: "6 2 1 2" },
  subagent: { color: "#7c5ce0", dash: "5 4" },
  subagent_done: { color: "#7c5ce0", dash: "5 4" }, // same link, the result travelling back
}
const DEFAULT_STYLE: Style = { color: "#9a9a9a", dash: "3 3" }
export const edgeStyle = (kind: string) => EDGE_STYLE[kind] ?? DEFAULT_STYLE

export type EdgeView = { e: Edge; g: SVGGElement; line: SVGPathElement; hit: SVGPathElement; a: Card; b: Card }

const markerId = (kind: string) => `m-${EDGE_STYLE[kind] ? kind : "default"}`

export function buildEdges(svg: SVGSVGElement, edges: Edge[], cards: Map<string, Card>): EdgeView[] {
  const defs = s("defs")
  for (const [kind, style] of [...Object.entries(EDGE_STYLE), ["default", DEFAULT_STYLE] as const]) {
    const m = s("marker", {
      id: `m-${kind}`,
      viewBox: "0 0 10 10",
      refX: "9",
      refY: "5",
      markerWidth: "9",
      markerHeight: "9",
      markerUnits: "userSpaceOnUse",
      orient: "auto",
    })
    m.append(s("path", { d: "M0,1 L9,5 L0,9 z", fill: style.color }))
    defs.append(m)
  }
  svg.append(defs)

  const views: EdgeView[] = []
  for (const e of edges) {
    const a = cards.get(e.from)
    const b = cards.get(e.to)
    if (!a || !b) continue
    const style = edgeStyle(e.kind)
    const g = s("g", { class: "edge" })
    g.dataset.id = e.id
    const title = s("title")
    title.textContent = `${e.kind}: ${e.subject}`
    const line = s("path", { class: "line", stroke: style.color, "marker-end": `url(#${markerId(e.kind)})` })
    if (style.dash) line.setAttribute("stroke-dasharray", style.dash)
    if (style.round) line.setAttribute("stroke-linecap", "round")
    const hit = s("path", { class: "hit" })
    g.append(title, line, hit)
    svg.append(g)
    views.push({ e, g, line, hit, a, b })
  }
  return views
}

const rowY = (c: Card, turn: number | null) => c.y + ((turn === null ? undefined : c.anchors.get(turn)) ?? c.headY)

export function route(v: EdgeView) {
  const { a, b, e } = v
  const y1 = rowY(a, e.fromTurn)
  const y2 = rowY(b, e.toTurn)
  let d: string
  if (Math.abs(a.x - b.x) < a.w / 2) {
    // Same column: leave and re-enter on the right, bulging out by the vertical distance.
    const x1 = a.x + a.w
    const x2 = b.x + b.w + 2
    const bulge = 36 + Math.min(220, Math.abs(y2 - y1) * 0.25)
    d = `M${x1},${y1} C${x1 + bulge},${y1} ${x2 + bulge},${y2} ${x2},${y2}`
  } else if (b.x > a.x) {
    const x1 = a.x + a.w
    const x2 = b.x - 2
    const dx = Math.max(40, (x2 - x1) / 2)
    d = `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`
  } else {
    const x1 = a.x
    const x2 = b.x + b.w + 2
    const dx = Math.max(40, (x1 - x2) / 2)
    d = `M${x1},${y1} C${x1 - dx},${y1} ${x2 + dx},${y2} ${x2},${y2}`
  }
  v.line.setAttribute("d", d)
  v.hit.setAttribute("d", d)
}
