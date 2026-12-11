// Edges as cubic curves from the sender's turn row to the receiver's, routed again only for cards that move.
import type { Edge } from "../lib/contract"
import { type Card, CARD_W, HEAD_Y } from "./cards"
import type { Box } from "./grid"

type Style = { color: string; dash: number[]; round?: true }

export const EDGE_STYLE: Record<string, Style> = {
  dispatch: { color: "#257de0", dash: [] },
  worker_done: { color: "#008a17", dash: [] },
  question: { color: "#d99400", dash: [2, 3] },
  // Round dots 8px apart: status is about half of all edges, so it stays the lightest mark.
  status: { color: "#8c8c8c", dash: [0, 8], round: true },
  handoff: { color: "#e05a92", dash: [] },
  escalation: { color: "#d93b3c", dash: [] },
  merge_ready: { color: "#00a383", dash: [] },
  decision_gate: { color: "#e5641f", dash: [6, 2, 1, 2] },
  subagent: { color: "#7c5ce0", dash: [5, 4] },
  subagent_done: { color: "#7c5ce0", dash: [5, 4] }, // same link, the result travelling back
}
const DEFAULT_STYLE: Style = { color: "#9a9a9a", dash: [3, 3] }
export const edgeStyle = (kind: string) => EDGE_STYLE[kind] ?? DEFAULT_STYLE

/**
 * An edge and its curve in world units: start, two control points, end, and the box that holds them. lane
 * shifts both ends within their rows, so edges joining the same two rows (a subagent and its return, repeated
 * status mail) run side by side instead of on top of each other.
 */
export type EdgeView = { e: Edge; a: Card; b: Card; style: Style; lane: number; p: number[]; box: Box }

const LANES = 12 // units of a row's 18 that side-by-side edges spread over

export function buildEdges(edges: Edge[], cards: Map<string, Card>): EdgeView[] {
  const views: EdgeView[] = []
  const pairs = new Map<string, EdgeView[]>()
  for (const e of edges) {
    const a = cards.get(e.from)
    const b = cards.get(e.to)
    if (!a || !b) continue
    const v = { e, a, b, style: edgeStyle(e.kind), lane: 0, p: [], box: { x0: 0, y0: 0, x1: 0, y1: 0 } }
    // Either direction counts: the pair of rows, in a fixed order.
    const key = [`${e.from}#${e.fromTurn}`, `${e.to}#${e.toTurn}`].sort().join(" ")
    const list = pairs.get(key)
    if (list) list.push(v)
    else pairs.set(key, [v])
    views.push(v)
  }
  for (const list of pairs.values()) {
    const step = list.length > 1 ? Math.min(6, LANES / (list.length - 1)) : 0
    list.forEach((v, i) => (v.lane = (i - (list.length - 1) / 2) * step))
  }
  for (const v of views) route(v)
  return views
}

const rowY = (c: Card, turn: number | null) => c.y + ((turn === null ? undefined : c.anchors.get(turn)) ?? HEAD_Y)

export function route(v: EdgeView) {
  const { a, b, e } = v
  const y1 = rowY(a, e.fromTurn) + v.lane
  const y2 = rowY(b, e.toTurn) + v.lane
  let p: number[]
  if (Math.abs(a.x - b.x) < CARD_W / 2) {
    // Same column: leave and re-enter on the right, bulging out by the vertical distance.
    const x1 = a.x + CARD_W
    const x2 = b.x + CARD_W + 2
    const bulge = 36 + Math.min(220, Math.abs(y2 - y1) * 0.25)
    p = [x1, y1, x1 + bulge, y1, x2 + bulge, y2, x2, y2]
  } else if (b.x > a.x) {
    const x1 = a.x + CARD_W
    const x2 = b.x - 2
    const dx = Math.max(40, (x2 - x1) / 2)
    p = [x1, y1, x1 + dx, y1, x2 - dx, y2, x2, y2]
  } else {
    const x1 = a.x
    const x2 = b.x + CARD_W + 2
    const dx = Math.max(40, (x1 - x2) / 2)
    p = [x1, y1, x1 - dx, y1, x2 + dx, y2, x2, y2]
  }
  v.p = p
  // The curve stays inside its control points; the arrowhead reaches 9 units past them at most.
  v.box = {
    x0: Math.min(p[0], p[2], p[4], p[6]) - 9,
    y0: Math.min(p[1], p[3], p[5], p[7]) - 9,
    x1: Math.max(p[0], p[2], p[4], p[6]) + 9,
    y1: Math.max(p[1], p[3], p[5], p[7]) + 9,
  }
}

/**
 * Points along the curve as x, y pairs, enough that the polyline stays within half a world unit of the
 * curve (|B''| bound: chord error ≤ max|B''| / (8 n²)), so picking with any tolerance ≥ 1 hits what is drawn.
 */
const sampled = new WeakMap<number[], number[]>() // per control-point array; a moved edge gets a new one

export function samples(p: number[]): number[] {
  const known = sampled.get(p)
  if (known) return known
  const d2 = Math.max(
    Math.hypot(p[0] - 2 * p[2] + p[4], p[1] - 2 * p[3] + p[5]),
    Math.hypot(p[2] - 2 * p[4] + p[6], p[3] - 2 * p[5] + p[7]),
  )
  const steps = Math.min(512, Math.max(8, Math.ceil(Math.sqrt((6 * d2) / (8 * 0.5)))))
  const out: number[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    out.push(w0 * p[0] + w1 * p[2] + w2 * p[4] + w3 * p[6], w0 * p[1] + w1 * p[3] + w2 * p[5] + w3 * p[7])
  }
  sampled.set(p, out)
  return out
}

/** Distance from a point to the curve, in world units. */
export function distance(v: EdgeView, x: number, y: number): number {
  const s = samples(v.p)
  let best = Infinity
  for (let i = 0; i + 3 < s.length; i += 2) {
    const [ax, ay, bx, by] = [s[i], s[i + 1], s[i + 2], s[i + 3]]
    const dx = bx - ax
    const dy = by - ay
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(ax + t * dx - x, ay + t * dy - y))
  }
  return best
}

/** Whether the curve passes through the box; for edges whose ends both lie outside it. */
export function crosses(v: EdgeView, b: Box): boolean {
  const s = samples(v.p)
  for (let i = 0; i + 3 < s.length; i += 2) {
    const [ax, ay, bx, by] = [s[i], s[i + 1], s[i + 2], s[i + 3]]
    if (Math.max(ax, bx) >= b.x0 && Math.min(ax, bx) <= b.x1 && Math.max(ay, by) >= b.y0 && Math.min(ay, by) <= b.y1)
      return true
  }
  return false
}

const at = (q: number[], t: number): [number, number] => {
  const u = 1 - t
  const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return [w0 * q[0] + w1 * q[2] + w2 * q[4] + w3 * q[6], w0 * q[1] + w1 * q[3] + w2 * q[5] + w3 * q[7]]
}

/** The stretch of the curve q between t0 and t1, as a curve of its own (de Casteljau). */
export function slice(q: number[], t0: number, t1: number): number[] {
  const lerp = (a: number[], b: number[], t: number) => a.map((x, i) => x + (b[i] - x) * t)
  const pts = (c: number[]) => [c.slice(0, 2), c.slice(2, 4), c.slice(4, 6), c.slice(6, 8)]
  // Keep [t0, 1], then [0, (t1 - t0) / (1 - t0)] of that.
  const right = (c: number[], t: number) => {
    const [a, b, cc, d] = pts(c)
    const ab = lerp(a, b, t)
    const bc = lerp(b, cc, t)
    const cd = lerp(cc, d, t)
    const abc = lerp(ab, bc, t)
    const bcd = lerp(bc, cd, t)
    return [...lerp(abc, bcd, t), ...bcd, ...cd, ...d]
  }
  const left = (c: number[], t: number) => {
    const [a, b, cc, d] = pts(c)
    const ab = lerp(a, b, t)
    const bc = lerp(b, cc, t)
    const cd = lerp(cc, d, t)
    const abc = lerp(ab, bc, t)
    const bcd = lerp(bc, cd, t)
    return [...a, ...ab, ...abc, ...lerp(abc, bcd, t)]
  }
  const r = t0 > 0 ? right(q, t0) : q
  return t1 < 1 ? left(r, (t1 - t0) / (1 - t0)) : r
}

/**
 * The part of a long screen-space curve inside the box, starting a whole number of dash periods from the
 * curve's start so the pattern keeps its place as the view moves; null when none of it is inside. Dashing
 * costs time along the whole length, on screen or not.
 */
export function visiblePart(q: number[], b: Box, period: number): number[] | null {
  const n = Math.min(
    1024,
    Math.max(
      16,
      // Whole sample counts, so the last sample is t = 1 and the curve's end is never cut off.
      Math.ceil(
        (Math.hypot(q[2] - q[0], q[3] - q[1]) +
          Math.hypot(q[4] - q[2], q[5] - q[3]) +
          Math.hypot(q[6] - q[4], q[7] - q[5])) /
          32,
      ),
    ),
  )
  const len = [0]
  let [px, py] = at(q, 0)
  let first = -1
  let last = -1
  for (let i = 0; i <= n; i++) {
    const [x, y] = at(q, i / n)
    if (i) len.push(len[i - 1] + Math.hypot(x - px, y - py))
    ;[px, py] = [x, y]
    if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) {
      if (first < 0) first = i
      last = i
    }
  }
  if (first < 0) return null
  const i0 = Math.max(0, first - 1)
  const i1 = Math.min(n, last + 1)
  // Back up to a whole period, then find its t between the samples around it.
  const start = Math.floor(len[i0] / period) * period
  let j = i0
  while (j > 0 && len[j] > start) j--
  const span = len[j + 1] - len[j]
  const t0 = (j + (span > 0 ? (start - len[j]) / span : 0)) / n
  return slice(q, Math.max(0, t0), i1 / n)
}
