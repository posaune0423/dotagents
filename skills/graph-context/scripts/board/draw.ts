// One frame of the board on a canvas: dots, the edges in view, then the cards in view, with the detail the
// scale can show. Everything is drawn in batches by color or font, so the cost follows what is on screen.
import type { Session } from "../lib/contract"
import { BAR, type Card, CARD_W, HEAD_H, type Level, levelOf, RADIUS, ROW_H, ROWS_Y, TOP } from "./cards"
import { crosses, type EdgeView, visiblePart } from "./edges"
import { type Box, overlaps } from "./grid"
import { logoSrc } from "./logos"
import { fmtClock, fmtEst, fmtSpan, fmtTokens, GROUPS, modelFamily, type TurnView } from "./model"
import { drawSprite, type Sprite, sprite } from "./sprites"
import { boxOf, type World } from "./world"

export type View = { x: number; y: number; k: number }
export type RowRef = { card: Card; row: number } // row: index into card.rows

export type Scene = {
  world: World
  view: View
  w: number // CSS px
  h: number
  dpr: number
  lit: { cards: Set<string>; edges: Set<string> } | null // a selection dims everything else
  selCard: Card | null
  selRow: RowRef | null
  selEdge: EdgeView | null
  hoverRow: RowRef | null
  hoverEdge: EdgeView | null
  dragged: Card | null // moving by hand: drawn with its edges whatever the grids say
  focus: { card: Card; row: number | null } | null // keyboard focus: a card's header (row null) or a row
  onImage: () => void // a picture finished decoding
}

const C = {
  bg: "#f7f7f5",
  dot: "#d6d6d2",
  card: "#fff",
  subagent: "#fcfbff",
  line: "#e3e3df",
  ink: "#191919",
  ink2: "#666",
  ink3: "#9a9a96",
  hover: "#f5f5f2",
  focus: "#257de0",
  purple: "#7c5ce0",
  track: "#efefec",
  selRow: "#eaf2fd",
  dim: "rgba(247, 247, 245, 0.75)",
  greek: "rgba(25, 25, 25, 0.2)",
}
const ACCENT: Record<string, string> = {
  claude: "#d97757",
  codex: "#1f3d30",
  antigravity: "#3b7ddd",
  opencode: "#8a8a8a",
  cursor: "#2b2b2b",
  copilot: "#6e7781",
  orca: "#0f766e",
}
const accent = (s: Session) => ACCENT[s.provider] ?? "#8a8a8a"
// Model chips tint by family: background, text, ring.
const MODEL = {
  claude: ["#fbece5", "#a8482a", "#f1cfc0"],
  gpt: ["#e6f2ec", "#1d6346", "#c4e0d2"],
  gemini: ["#e7effc", "#2459b8", "#c8d8f5"],
  other: ["#f0f0ee", "#555", "#dcdcd8"],
} as const
const ROLE: Record<string, [string, string]> = { subagent: [C.purple, "#d9d0f7"], bot: ["#b4532a", "#f2d6c8"] }

const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace'
const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif'
const font = (spec: string, px: number, family: string) => ({ css: `${spec} ${px}px ${family}`, px })
type Font = ReturnType<typeof font>
const F = {
  title: font("600", 12, SANS),
  botTitle: font("400", 12, SANS),
  farTitle: font("600", 30, SANS),
  farBotTitle: font("400", 30, SANS),
  model: font("600", 10, MONO),
  farModel: font("600", 20, MONO),
  mono: font("400", 10, MONO),
  italic: font("italic 400", 10, MONO),
  l2: font("400", 9.5, MONO),
  role: font("400", 8.5, MONO),
  small: font("400", 9, MONO),
}

// Smaller than these on screen (CSS px), text is left out (titles become a grey bar) and pictures too.
const MIN_TEXT = 3.5
const MIN_IMAGE = 3

// Measuring happens on a canvas of its own, so building a card's text never disturbs the frame's state.
const meter = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D

function measure(f: Font, text: string, spacing = "0px"): number {
  if (meter.font !== f.css) meter.font = f.css
  meter.letterSpacing = spacing
  return meter.measureText(text).width
}

/** The text cut with an ellipsis to fit max units wide, as CSS text-overflow does. */
function fit(f: Font, text: string, max: number): [string, number] {
  if (max <= 0) return ["", 0]
  const s = text.length > 400 ? text.slice(0, 400) : text
  const w = measure(f, s)
  if (w <= max && s === text) return [s, w]
  // The longest prefix that fits with its ellipsis: binary search over code points, so no emoji is split.
  const chars = Array.from(s)
  const cut = (n: number) => `${chars.slice(0, n).join("").trimEnd()}…`
  let lo = 0
  let hi = chars.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (measure(f, cut(mid)) <= max) lo = mid
    else hi = mid - 1
  }
  if (lo === 0) return ["", 0]
  const out = cut(lo)
  return [out, measure(f, out)]
}

// A card's text and pictures as positioned items, in units from the card's corner (rows: from the row's).
type Text = {
  t: "text"
  x: number
  y: number
  s: string
  f: Font
  color: string
  w: number
  right?: true
  spacing?: string
}
type Item =
  | Text
  | { t: "box"; x: number; y: number; w: number; h: number; r: number | number[]; fill: string; ring: string | null }
  | { t: "img"; x: number; y: number; size: number; sp: Sprite; ring?: true }

const text = (x: number, y: number, s: string, f: Font, color: string, w = measure(f, s)): Text => ({
  t: "text",
  x,
  y,
  s,
  f,
  color,
  w,
})

let onImage = () => {}
const logo = (s: Session) => {
  const src = logoSrc(s.provider)
  return src ? sprite(src, false, () => onImage()) : null
}
const picture = (s: Session, images: Record<string, string>) => {
  const src = s.avatar ? images[s.avatar] : undefined
  return src ? sprite(src, true, () => onImage()) : null
}

/** The header at mid and near: picture, bot name, provider, model, title, turn count; then the role line. */
function headNear(c: Card, images: Record<string, string>): Item[] {
  const { s } = c.view
  const out: Item[] = []
  const X1 = CARD_W - 11
  const gap = 7
  const cy = 17.5
  let x = 11
  const pic = picture(s, images)
  if (pic) {
    out.push({ t: "img", x, y: cy - 9, size: 18, sp: pic, ring: true })
    x += 18 + gap
  }
  const mark = logo(s)
  const markW = mark ? 14 : measure(font("600", 10, MONO), s.provider)
  const [m, mw] = s.model ? fit(F.model, s.model, 160) : ["", 0]
  if (s.role === "bot" && s.subtitle) {
    // The name gives way first when the line is full, as flex-shrink did.
    const room = X1 - x - gap - markW - gap - (s.model ? mw + 10 + gap : 0)
    const [who, w] = fit(F.title, s.subtitle, Math.min((CARD_W - 22) * 0.4, room))
    if (who) out.push(text(x, cy, who, F.title, C.ink, w))
    x += w + gap
  }
  if (mark) out.push({ t: "img", x, y: cy - 7, size: 14, sp: mark })
  else out.push(text(x, cy, s.provider, font("600", 10, MONO), accent(s)))
  x += markW + gap
  if (s.model) {
    const [bg, fg, ring] = MODEL[modelFamily(s.model)]
    out.push({ t: "box", x, y: cy - 7.5, w: mw + 10, h: 15, r: 3, fill: bg, ring }, text(x + 5, cy, m, F.model, fg, mw))
    x += mw + 10 + gap
  }
  const n = `${s.turns.length} turn${s.turns.length === 1 ? "" : "s"}`
  const nw = measure(F.mono, n)
  const tf = s.role === "bot" ? F.botTitle : F.title
  const [title, tw] = fit(tf, s.title || s.id, X1 - x - gap - nw)
  if (title) out.push(text(x, cy, title, tf, s.role === "bot" ? C.ink2 : C.ink, tw))
  out.push(text(X1 - nw, cy, n, F.mono, C.ink3, nw))

  const cy2 = 34.5
  const peak = fmtEst(c.view.peak, c.view.peakMeasured)
  const pk = c.view.window ? `${peak} / ${fmtTokens(c.view.window)}` : peak
  const pw = measure(F.l2, pk)
  out.push({ ...text(X1, cy2, pk, F.l2, C.ink2, pw), right: true })
  const [rfg, rline] = ROLE[s.role] ?? [C.ink2, C.line]
  const role = s.role.toUpperCase()
  const rw = measure(F.role, role, "0.51px")
  let x2 = 11
  out.push(
    { t: "box", x: x2, y: cy2 - 8, w: rw + 10, h: 16, r: 3, fill: C.card, ring: rline },
    { ...text(x2 + 5, cy2, role, F.role, rfg, rw), spacing: "0.51px" },
  )
  x2 += rw + 10 + gap
  for (const part of [s.role === "bot" ? null : s.subtitle, fmtSpan(s.startedAt, s.endedAt)]) {
    if (!part) continue
    const [p, w] = fit(F.l2, part, X1 - pw - gap - x2)
    if (!p) break
    out.push(text(x2, cy2, p, F.l2, C.ink3, w))
    x2 += w + gap
  }
  return out
}

/** The header far out: one line of large picture, bot name, provider, model and title. */
function headFar(c: Card, images: Record<string, string>): Item[] {
  const { s } = c.view
  const out: Item[] = []
  const X1 = CARD_W - 15
  const gap = 10
  const cy = TOP + (HEAD_H - 1) / 2
  let x = 15
  const pic = picture(s, images)
  if (pic) {
    out.push({ t: "img", x, y: cy - 18, size: 36, sp: pic, ring: true })
    x += 36 + gap
  }
  const mark = logo(s)
  const markW = mark ? 30 : measure(font("600", 20, MONO), s.provider)
  const [m, mw] = s.model ? fit(F.farModel, s.model, 214) : ["", 0]
  if (s.role === "bot" && s.subtitle) {
    const room = X1 - x - gap - markW - gap - (s.model ? mw + 16 + gap : 0)
    const [who, w] = fit(F.farTitle, s.subtitle, Math.min((CARD_W - 30) * 0.55, room))
    if (who) out.push(text(x, cy, who, F.farTitle, C.ink, w))
    x += w + gap
  }
  if (mark) out.push({ t: "img", x, y: cy - 15, size: 30, sp: mark })
  else out.push(text(x, cy, s.provider, font("600", 20, MONO), accent(s)))
  x += markW + gap
  if (s.model) {
    const [bg, fg, ring] = MODEL[modelFamily(s.model)]
    out.push(
      { t: "box", x, y: cy - 15, w: mw + 16, h: 30, r: 6, fill: bg, ring },
      text(x + 8, cy, m, F.farModel, fg, mw),
    )
    x += mw + 16 + gap
  }
  const tf = s.role === "bot" ? F.farBotTitle : F.farTitle
  const [title, tw] = fit(tf, s.title || s.id, X1 - x)
  if (title) out.push(text(x, cy, title, tf, s.role === "bot" ? C.ink2 : C.ink, tw))
  return out
}

/** A turn row's text at mid (number, time, peak) or near (also the prompt, its sender and the tools). */
function rowItems(t: TurnView, level: Level, sessions: Map<string, Session>, images: Record<string, string>): Item[] {
  const cy = ROW_H / 2
  const out: Item[] = [
    text(11, cy, `T${t.turn.index + 1}`, F.mono, C.ink3),
    text(44, cy, fmtClock(t.turn.startedAt), F.mono, C.ink3),
  ]
  const pk = fmtEst(t.peak, t.measured)
  if (level === "mid") {
    out.push({ ...text(CARD_W - 11, cy, pk, F.mono, C.ink2), right: true })
    return out
  }
  let x = 83
  const exEnd = 294
  if (t.turn.from) {
    const sender = sessions.get(t.turn.from)
    const pic = sender ? (picture(sender, images) ?? logo(sender)) : null
    const label = sender ? (sender.subtitle ?? sender.role) : "agent"
    const [l, w] = fit(F.small, label, 84 - (pic ? 14 : 0)) // max-width 84 is the content box; padding adds 8
    const boxW = w + 8 + (pic ? 14 : 0)
    out.push({ t: "box", x, y: 2, w: boxW, h: 14, r: 3, fill: "#f1edfd", ring: null })
    if (pic) out.push({ t: "img", x: x + 4, y: cy - 5.5, size: 11, sp: pic })
    out.push(text(x + 4 + (pic ? 14 : 0), cy, l, F.small, C.purple, w))
    x += boxW + 5
  }
  const prompt = (t.turn.prompt || "(no prompt)").replace(/\s+/g, " ")
  const [p, pw] = fit(F.mono, prompt, exEnd - x)
  if (p) out.push(text(x, cy, p, F.mono, C.ink, pw))
  out.push({ ...text(434, cy, pk, F.mono, C.ink2), right: true })
  // Up to three tool chips; the column cuts the last one off at its edge, as overflow: hidden did.
  const end = CARD_W - 11
  let cx = 441
  for (const tool of t.turn.tools.slice(0, 3)) {
    if (end - cx < 12) break
    let label = `${tool.name} ${tool.count}`
    let w = measure(F.small, label)
    const cut = cx + w + 10 > end
    while (cut && label && cx + 5 + w > end) w = measure(F.small, (label = label.slice(0, -1)))
    const bw = cut ? end - cx : w + 10
    out.push({
      t: "box",
      x: cx,
      y: cy - 7.5,
      w: bw,
      h: 15,
      r: cut ? [3, 0, 0, 3] : 3,
      fill: "#f4faf5",
      ring: "#d3e8d8",
    })
    out.push(text(cx + 5, cy, label, F.small, "#2d7442", w))
    cx += bw + 3
  }
  return out
}

const heads = { far: new WeakMap<Card, Item[]>(), near: new WeakMap<Card, Item[]>() }
const rowCache = { mid: new WeakMap<TurnView, Item[]>(), near: new WeakMap<TurnView, Item[]>() }

/**
 * Draws item lists in two passes over a layer: every box first, batched by color, then text and pictures.
 * Keeps the canvas font and alignment between calls, since setting them is not free.
 */
class Painter {
  font = ""
  align: CanvasTextAlign = "left"
  greek = new Path2D()
  queue: [Item[], number, number, boolean][] = []
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly px: number, // device px per world unit
    readonly k: number, // CSS px per world unit
  ) {
    // The canvas keeps its state between frames; start from a known one.
    ctx.textAlign = "left"
    ctx.textBaseline = "middle"
    ctx.letterSpacing = "0px"
  }

  add(list: Item[], ox: number, oy: number, greek: boolean) {
    this.queue.push([list, ox, oy, greek])
  }

  flush() {
    const { ctx, px, k } = this
    const fills = new Fills()
    const rings = new Map<string, Path2D>()
    const ringOf = (color: string) => {
      let p = rings.get(color)
      if (!p) rings.set(color, (p = new Path2D()))
      return p
    }
    for (const [list, ox, oy] of this.queue)
      for (const it of list) {
        if (it.t === "box" && it.h * px >= 2) {
          fills.get(it.fill).roundRect(ox + it.x, oy + it.y, it.w, it.h, it.r)
          if (it.ring && px >= 0.5)
            ringOf(it.ring).roundRect(ox + it.x + 0.5, oy + it.y + 0.5, it.w - 1, it.h - 1, it.r)
        } else if (it.t === "img" && it.ring && px >= 0.5 && it.size * k >= MIN_IMAGE) {
          const r = it.size / 2
          const p = ringOf(C.line)
          p.moveTo(ox + it.x + r * 2 + 0.5, oy + it.y + r)
          p.arc(ox + it.x + r, oy + it.y + r, r + 0.5, 0, Math.PI * 2)
        }
      }
    fills.fill(ctx)
    ctx.lineWidth = 1
    for (const [color, p] of rings) {
      ctx.strokeStyle = color
      ctx.stroke(p)
    }
    for (const [list, ox, oy, greek] of this.queue)
      for (const it of list) {
        if (it.t === "text") {
          if (it.f.px * k < MIN_TEXT) {
            if (greek && it.f.px >= 12) this.greek.rect(ox + it.x, oy + it.y - it.f.px * 0.3, it.w, it.f.px * 0.6)
            continue
          }
          if (this.font !== it.f.css) ctx.font = this.font = it.f.css
          const align = it.right ? "right" : "left"
          if (this.align !== align) ctx.textAlign = this.align = align
          if (it.spacing) ctx.letterSpacing = it.spacing
          ctx.fillStyle = it.color
          ctx.fillText(it.s, ox + it.x, oy + it.y)
          if (it.spacing) ctx.letterSpacing = "0px"
        } else if (it.t === "img" && it.size * k >= MIN_IMAGE) {
          drawSprite(ctx, it.sp, ox + it.x, oy + it.y, it.size, it.size * px)
        }
      }
    this.queue = []
    ctx.fillStyle = C.greek
    ctx.fill(this.greek)
    this.greek = new Path2D()
  }
}

/** Paths keyed by fill color, filled once each. */
class Fills {
  map = new Map<string, Path2D>()
  get(color: string): Path2D {
    let p = this.map.get(color)
    if (!p) this.map.set(color, (p = new Path2D()))
    return p
  }
  fill(ctx: CanvasRenderingContext2D) {
    for (const [color, p] of this.map) {
      ctx.fillStyle = color
      ctx.fill(p)
    }
  }
}

const tiles = new Map<number, CanvasPattern | null>()

/** The dotted background: a dot every 24 units, spaced again by 4x whenever dots come closer than 12px. */
function dots(ctx: CanvasRenderingContext2D, s: Scene) {
  const { view, dpr } = s
  let step = 24 * view.k
  while (step < 12) step *= 4
  const size = Math.max(1, Math.round(step * dpr))
  if (!tiles.has(size)) {
    const c = document.createElement("canvas")
    c.width = c.height = size
    const g = c.getContext("2d")
    if (g) {
      g.fillStyle = C.dot
      g.beginPath()
      g.arc(dpr, dpr, dpr * 1.15, 0, Math.PI * 2)
      g.fill()
    }
    tiles.set(size, ctx.createPattern(c, "repeat"))
  }
  const pattern = tiles.get(size)
  if (!pattern) return
  const f = (step * dpr) / size
  const mod = (a: number) => ((a % (step * dpr)) + step * dpr) % (step * dpr)
  pattern.setTransform(new DOMMatrix([f, 0, 0, f, mod(view.x * dpr), mod(view.y * dpr)]))
  ctx.fillStyle = pattern
  ctx.fillRect(0, 0, s.w * dpr, s.h * dpr)
}

function drawEdges(ctx: CanvasRenderingContext2D, s: Scene, vis: Box, level: Level) {
  const { view, lit, dpr } = s
  const { k } = view
  const X = (x: number) => view.x + x * k
  const Y = (y: number) => view.y + y * k
  const inside = (x: number, y: number) => x >= vis.x0 && x <= vis.x1 && y >= vis.y0 && y <= vis.y1
  // Strokes are 1.5 units wide but never thinner than 0.75px; dashes keep their screen spacing. Far out,
  // edges lighten so thousands of them stay readable as a texture.
  const far = level === "far"
  const width = Math.min(1.5, Math.max(0.75, 1.5 * k))
  type Group = { v: EdgeView; dim: boolean; bold: boolean; line: Path2D; head: Path2D }
  const groups = new Map<string, Group>()
  const arrow = 9 * k
  const candidates = s.world.edgeGrid.query(vis)
  for (const v of s.dragged ? (s.world.edgesOfCard.get(s.dragged) ?? []) : []) candidates.add(v)
  for (const v of candidates) {
    if (!overlaps(v.box, vis)) continue
    const p = v.p
    if (!inside(p[0], p[1]) && !inside(p[6], p[7]) && !crosses(v, vis)) continue
    const dim = lit !== null && !lit.edges.has(v.e.id)
    const bold = v === s.hoverEdge || v === s.selEdge
    const key = `${v.style.color}${v.style.dash.join()}|${dim}|${bold}`
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { v, dim, bold, line: new Path2D(), head: new Path2D() }))
    let q: number[] | null = [X(p[0]), Y(p[1]), X(p[2]), Y(p[3]), X(p[4]), Y(p[5]), X(p[6]), Y(p[7])]
    // A dashed curve much longer than the screen is cut to what shows: dashing costs along its whole length.
    const period = v.style.dash.reduce((a, b) => a + b, 0)
    if (period && (v.box.x1 - v.box.x0 + v.box.y1 - v.box.y0) * k > 2 * (s.w + s.h))
      q = visiblePart(q, { x0: -20, y0: -20, x1: s.w + 20, y1: s.h + 20 }, period)
    if (!q) continue
    g.line.moveTo(q[0], q[1])
    g.line.bezierCurveTo(q[2], q[3], q[4], q[5], q[6], q[7])
    if (arrow >= 2) {
      // The SVG marker: a 9 by 8 triangle whose tip is the end point, along the curve's last tangent.
      const a = Math.atan2(p[7] - p[5], p[6] - p[4])
      const [cos, sin] = [Math.cos(a), Math.sin(a)]
      const [tx, ty] = [X(p[6]), Y(p[7])]
      const bx = tx - cos * arrow
      const by = ty - sin * arrow
      const hw = 4 * k
      g.head.moveTo(tx, ty)
      g.head.lineTo(bx - sin * hw, by + cos * hw)
      g.head.lineTo(bx + sin * hw, by - cos * hw)
      g.head.closePath()
    }
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  // Dimmed first, so the lit ones cross over them.
  for (const g of [...groups.values()].sort(
    (a, b) => Number(b.dim) - Number(a.dim) || Number(a.bold) - Number(b.bold),
  )) {
    const st = g.v.style
    ctx.globalAlpha = g.dim ? 0.08 : far && !lit ? 0.6 : 1
    ctx.lineWidth = g.bold ? Math.max(2, width * 2) : width
    ctx.setLineDash(st.dash)
    ctx.lineCap = st.round ? "round" : "butt"
    ctx.strokeStyle = st.color
    ctx.stroke(g.line)
    ctx.fillStyle = st.color
    ctx.fill(g.head)
  }
  ctx.globalAlpha = 1
  ctx.setLineDash([])
  ctx.lineCap = "butt"
}

/** Cards in one layer: bodies, row highlights, bars, then text; dimmed ones get a veil. */
function drawCards(ctx: CanvasRenderingContext2D, s: Scene, cards: Card[], vis: Box, level: Level, paint: Painter) {
  const { px } = paint
  const { world } = s
  // Corners under ~1.5 device px do not show, and curved paths cost far more to fill than rectangles.
  const round = RADIUS * px >= 1.5
  const rr = (p: Path2D, x: number, y: number, w: number, h: number, r: number | number[]) =>
    round ? p.roundRect(x, y, w, h, r) : p.rect(x, y, w, h)
  // Bodies: border color, accent cap, white inside; subagents are dashed and tinted.
  const body = new Fills()
  const caps = new Fills()
  const dashed = new Map<string, Path2D>()
  const subs = new Path2D()
  const subLines = new Path2D()
  const seams = new Path2D()
  for (const c of cards) {
    const { s: ses } = c.view
    if (ses.role === "subagent") {
      rr(subs, c.x, c.y, CARD_W, c.h, RADIUS)
      rr(subLines, c.x + 0.5, c.y + 0.5, CARD_W - 1, c.h - 1, RADIUS)
      let top = dashed.get(accent(ses))
      if (!top) dashed.set(accent(ses), (top = new Path2D()))
      top.moveTo(c.x + RADIUS, c.y + 1)
      top.lineTo(c.x + CARD_W - RADIUS, c.y + 1)
    } else {
      rr(body.get(C.line), c.x, c.y, CARD_W, c.h, RADIUS)
      rr(caps.get(accent(ses)), c.x, c.y, CARD_W, round ? RADIUS + TOP : TOP, [RADIUS, RADIUS, 0, 0])
    }
    seams.rect(c.x + 1, c.y + TOP + HEAD_H - 1, CARD_W - 2, 1)
  }
  body.fill(ctx)
  caps.fill(ctx)
  const inner = new Path2D()
  for (const c of cards)
    if (c.view.s.role !== "subagent") rr(inner, c.x + 1, c.y + TOP, CARD_W - 2, c.h - TOP - 1, RADIUS - 1)
  ctx.fillStyle = C.card
  ctx.fill(inner)
  ctx.fillStyle = C.subagent
  ctx.fill(subs)
  // Dashes shorter than a device pixel only cost time, so far out the dashed outlines draw solid.
  const dash = 3 * px >= 2
  ctx.setLineDash(dash ? [3, 3] : [])
  ctx.lineWidth = 1
  ctx.strokeStyle = C.purple
  ctx.stroke(subLines)
  ctx.lineWidth = 2
  ctx.setLineDash(dash ? [6, 6] : [])
  for (const [color, p] of dashed) {
    ctx.strokeStyle = color
    ctx.stroke(p)
  }
  ctx.setLineDash([])
  ctx.fillStyle = C.line
  ctx.fill(seams)

  // Hovered and selected rows.
  const inLayer = (r: RowRef | null) => r && cards.includes(r.card)
  for (const [r, color] of [
    [s.hoverRow, C.hover],
    [s.selRow, C.selRow],
  ] as const) {
    if (!r || !inLayer(r)) continue
    const y = r.card.y + ROWS_Y + r.row * ROW_H
    ctx.fillStyle = color
    ctx.fillRect(r.card.x + 1, y, CARD_W - 2, ROW_H)
    if (r === s.selRow) {
      ctx.fillStyle = C.focus
      ctx.fillRect(r.card.x + 1, y, 2, ROW_H)
    }
  }

  // Bars, one path per color. Far out, rows closer than ~3 device px merge into bands of their tallest turn.
  const g = BAR[level]
  const band = level === "far" ? Math.max(1, Math.ceil(3 / (ROW_H * px))) : 1
  const r = 3 * px >= 1.5 ? 3 : 0
  const gap = px >= 1 ? 1 : 0
  const fills = new Fills()
  const tracks = new Path2D()
  for (const c of cards) {
    const top = c.y + ROWS_Y
    const i0 = Math.max(0, Math.floor((vis.y0 - top) / ROW_H))
    const i1 = Math.min(c.rows.length - 1, Math.floor((vis.y1 - top) / ROW_H))
    const { turns, maxTotal } = c.view
    for (let i = i0 - (i0 % band); i <= i1; i += band) {
      let t: TurnView | null = null
      for (let j = i; j < i + band && j < c.rows.length; j++) {
        const row = c.rows[j]
        if (row.kind === "turn" && (!t || turns[row.pos].total > t.total)) t = turns[row.pos]
      }
      if (!t) continue
      const y = top + i * ROW_H + g.y
      const h = g.h + (Math.min(band, c.rows.length - i) - 1) * ROW_H
      const x0 = c.x + g.x
      if (level !== "far") tracks.roundRect(x0, y, g.w, h, r)
      const fw = (t.total / maxTotal) * g.w
      let acc = 0
      for (let n = 0; n < t.segs.length; n++) {
        const seg = t.segs[n]
        const a = (acc / t.total) * fw
        acc += seg.tokens
        const w = (acc / t.total) * fw - a - gap
        if (w * px < 0.5) continue
        const p = fills.get(GROUPS[seg.group].color)
        const first = n === 0
        const last = n === t.segs.length - 1
        if (r && (first || last))
          p.roundRect(x0 + a, y, w, h, [first ? r : 0, last ? r : 0, last ? r : 0, first ? r : 0])
        else p.rect(x0 + a, y, w, h)
      }
    }
  }
  ctx.fillStyle = C.track
  ctx.fill(tracks)
  fills.fill(ctx)

  // Text and pictures, only where they can be read.
  const { sessions } = world.index
  const { images } = world.graph
  const far = level === "far"
  for (const c of cards) {
    if (c.y + TOP + HEAD_H < vis.y0 || c.y > vis.y1) continue
    const cache = far ? heads.far : heads.near
    let list = cache.get(c)
    if (!list) cache.set(c, (list = (far ? headFar : headNear)(c, images)))
    paint.add(list, c.x, c.y, true)
  }
  if (!far) {
    const cache = rowCache[level]
    for (const c of cards) {
      const top = c.y + ROWS_Y
      const i0 = Math.max(0, Math.floor((vis.y0 - top) / ROW_H))
      const i1 = Math.min(c.rows.length - 1, Math.floor((vis.y1 - top) / ROW_H))
      for (let i = i0; i <= i1; i++) {
        const row = c.rows[i]
        const y = top + i * ROW_H
        if (row.kind === "turn") {
          const t = c.view.turns[row.pos]
          let list = cache.get(t)
          if (!list) cache.set(t, (list = rowItems(t, level, sessions, images)))
          paint.add(list, c.x, y, false)
        } else {
          const label =
            row.kind === "note"
              ? `${row.n} earlier turn${row.n === 1 ? "" : "s"} before the range`
              : c.expanded
                ? "show first 30"
                : `+${row.hidden} more`
          const f = row.kind === "note" ? F.italic : F.mono
          paint.add([text(11, ROW_H / 2, label, f, row.kind === "note" ? C.ink3 : C.focus, 0)], c.x, y, false)
        }
      }
    }
  }
  paint.flush()

  if (s.lit) {
    const veil = new Path2D()
    for (const c of cards) if (!s.lit.cards.has(c.view.s.id)) rr(veil, c.x, c.y, CARD_W, c.h, RADIUS)
    ctx.fillStyle = C.dim
    ctx.fill(veil)
  }
}

/** Draw the frame for the scene; returns the level it was drawn at. */
export function draw(ctx: CanvasRenderingContext2D, s: Scene): Level {
  onImage = s.onImage
  const { view, dpr, world } = s
  const { k } = view
  const level = levelOf(k)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = C.bg
  ctx.fillRect(0, 0, s.w * dpr, s.h * dpr)
  dots(ctx, s)

  // The world rectangle on screen, with a margin for strokes that reach past their boxes.
  const m = 4 / k
  const vis = { x0: -view.x / k - m, y0: -view.y / k - m, x1: (s.w - view.x) / k + m, y1: (s.h - view.y) / k + m }
  drawEdges(ctx, s, vis, level)

  const raised = new Set(world.raised)
  const base: Card[] = []
  for (const c of world.cardGrid.query(vis)) if (!raised.has(c) && overlaps(boxOf(c), vis)) base.push(c)
  ctx.setTransform(k * dpr, 0, 0, k * dpr, view.x * dpr, view.y * dpr)
  const sel = s.selCard
  if (sel && overlaps(boxOf(sel), vis)) {
    // Focus ring and a soft shadow, under the card.
    ctx.save()
    ctx.shadowColor = "rgba(0, 0, 0, 0.08)"
    ctx.shadowBlur = 24 * k * dpr
    ctx.shadowOffsetY = 6 * k * dpr
    ctx.fillStyle = C.focus
    ctx.beginPath()
    ctx.roundRect(sel.x - 2, sel.y - 2, CARD_W + 4, sel.h + 4, RADIUS + 2)
    ctx.fill()
    ctx.restore()
  }
  const paint = new Painter(ctx, k * dpr, k)
  drawCards(ctx, s, base, vis, level, paint)
  for (const c of world.raised) {
    if (!overlaps(boxOf(c), vis)) continue
    if (c === sel) {
      ctx.fillStyle = C.focus
      ctx.beginPath()
      ctx.roundRect(c.x - 2, c.y - 2, CARD_W + 4, c.h + 4, RADIUS + 2)
      ctx.fill()
    }
    drawCards(ctx, s, [c], vis, level, paint)
  }
  if (s.focus) {
    // The keyboard focus: a 2px ring, 2px out, the same on screen at any scale.
    const { card, row } = s.focus
    const y0 = row === null ? card.y : card.y + ROWS_Y + row * ROW_H
    const y1 = row === null ? card.y + TOP + HEAD_H : y0 + ROW_H
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.beginPath()
    ctx.roundRect(view.x + card.x * k - 3, view.y + y0 * k - 3, CARD_W * k + 6, (y1 - y0) * k + 6, 4)
    ctx.lineWidth = 2
    ctx.strokeStyle = C.focus
    ctx.stroke()
  }
  return level
}
