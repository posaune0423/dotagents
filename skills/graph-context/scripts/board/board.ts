// Entry point: read the inlined graph, build the world, then draw it on one canvas. Pan, zoom, drag, hover
// and select change a little state and ask for a frame; each frame draws what is in view at the detail the
// scale allows. The world is rebuilt only when the period or the provider filter changes.
import type { Graph, Provider } from "../lib/contract"
import { type Day, endOf, startOf } from "./calendar"
import { BAR, type Card, CARD_W, HEAD_Y, type Level, levelOf, ROW_H, ROWS_Y, setExpanded } from "./cards"
import { byId, h } from "./dom"
import { draw, type Scene } from "./draw"
import { edgeStyle } from "./edges"
import { byPeriod, byProvider, keepTarget, type Period, providerCounts } from "./filter"
import { createHud } from "./hud"
import { fmtEst, GROUPS, turnKey } from "./model"
import {
  type BarData,
  bars,
  blobsFrom,
  edgePanel,
  type PanelCtx,
  prefetch,
  sessionPanel,
  type Target,
  turnPanel,
} from "./panel"
import { bounds, buildWorld, type Hit, hitAt, moved, raise, type World } from "./world"

const MIN_K = 0.01
const MAX_K = 3
const HUD_H = 44
const ANIM_MS = 200
const PREFETCH_MS = 150 // hovering this long fetches what the panel would show

function parseGraph(raw: Partial<Graph> | null): Graph {
  const now = new Date().toISOString()
  return {
    version: 1,
    range: raw?.range ?? { from: now, to: now },
    generatedAt: raw?.generatedAt ?? "",
    sessions: raw?.sessions ?? [],
    edges: raw?.edges ?? [],
    blobs: raw?.blobs ?? {},
    images: raw?.images ?? {},
    warnings: raw?.warnings ?? [],
  }
}

const data = byId("graph-data")
/** Served by scripts/serve.ts: a period change fetches graph.json and blob text loads per item. A static file holds both. */
const live = data.dataset.live === "1"

const board = byId("board")
const canvas = byId<HTMLCanvasElement>("canvas")
const panel = byId("panel")
const tip = byId("tip")
const zoomLabel = byId("zoom-pct")
const announce = byId("announce")
const ctx = canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D

// Filter state: the loaded graph, cut to the period, minus hidden providers, is what the world holds.
let loaded = parseGraph(JSON.parse(data.textContent || "{}") as Partial<Graph>)
blobsFrom(loaded.range)
data.textContent = "" // the parsed graph is the copy that counts
let period: Period = loaded.range
const hidden = new Set<Provider>()
let counts: [Provider, number][] = []
let loading: AbortController | null = null
let loadError: string | null = null
let world: World

const hud = createHud(byId("hud"), byId("cal"), { pickDays, toggleProvider })

function renderHud() {
  hud.render({
    shown: world.graph,
    views: world.views.values(),
    period,
    limits: live ? null : loaded.range,
    providers: counts,
    hidden,
    loading: loading !== null,
    error: loadError,
  })
}

/** Build the world from the filters; the view stays where it is. */
function rebuild() {
  const inPeriod = byPeriod(loaded, period)
  counts = providerCounts(inPeriod)
  hideTip()
  hover = null
  focus = null
  // A press that began on the old world must not act on it after the swap.
  if (gesture) [gesture.card, gesture.hit] = [null, null]
  world = buildWorld(byProvider(inPeriod, hidden), innerWidth / Math.max(1, innerHeight - HUD_H))
  select(keepTarget(selected, world.graph))
  renderHud()
}

function pickDays(a: Day, b: Day) {
  const from = startOf(a).getTime()
  const to = endOf(b).getTime()
  if (live) return void load({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })
  // Days at either end of the collected range keep its exact bound, so picking all of it filters nothing.
  const { range } = loaded
  period = {
    from: from > Date.parse(range.from) ? new Date(from).toISOString() : range.from,
    to: to < Date.parse(range.to) ? new Date(to).toISOString() : range.to,
  }
  rebuild()
  fit(false)
}

/** Live mode: collect the period on the server, without blob text. The old board stays until the new graph arrives. */
async function load(p: Period) {
  loading?.abort()
  const ctrl = new AbortController()
  loading = ctrl
  loadError = null
  renderHud()
  try {
    const q = `from=${encodeURIComponent(p.from)}&to=${encodeURIComponent(p.to)}`
    const res = await fetch(`graph.json?${q}&blobs=0`, { signal: ctrl.signal })
    const body = (await res.json().catch(() => null)) as (Partial<Graph> & { error?: string }) | null
    if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`)
    // A body that did not read as a graph keeps the old board up and reports, rather than showing nothing.
    if (!Array.isArray(body?.sessions)) throw new Error("the server sent no graph")
    loaded = parseGraph(body)
    blobsFrom(loaded.range)
    period = loaded.range
    history.replaceState(history.state, "", `?${q}`)
    loading = null
    rebuild()
    fit(false)
  } catch (e) {
    if (ctrl.signal.aborted) return
    loading = null
    loadError = e instanceof Error ? e.message : String(e)
    renderHud()
  }
}

/** Hide or show one provider; with only, show that provider alone (again: show all). One stays on. */
function toggleProvider(p: Provider, only: boolean) {
  const present = counts.map(([q]) => q)
  const others = present.filter(q => q !== p)
  if (only) {
    const alone = !hidden.has(p) && others.every(q => hidden.has(q))
    hidden.clear()
    if (!alone) for (const q of others) hidden.add(q)
  } else if (hidden.has(p)) hidden.delete(p)
  else if (others.some(q => !hidden.has(q))) hidden.add(p)
  else return
  rebuild()
}

// View and frames. A frame is requested by whatever changes and draws at most once per display refresh.

type View = { x: number; y: number; k: number }
const view: View = { x: 0, y: 0, k: 1 }
let raf = 0
let drawn: Level | null = null
let pct = ""

const requestDraw = () => {
  raf ||= requestAnimationFrame(frame)
}

function frame(now: number) {
  raf = 0
  if (anim) stepAnimation(now)
  const dpr = devicePixelRatio || 1
  const [w, hgt] = [innerWidth, innerHeight]
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(hgt * dpr)
  }
  const level = draw(ctx, scene(w, hgt, dpr))
  // The level is on the element for tests and styles; it changes in the frame the scale crosses a threshold.
  if (level !== drawn) canvas.dataset.level = drawn = level
  const p = `${Math.round(view.k * 100)}%`
  if (p !== pct) zoomLabel.textContent = pct = p
}

/** What the frame needs from the board's state; selection and hover resolve to the rows they point at now. */
function scene(w: number, hgt: number, dpr: number): Scene {
  const t = selected
  const card = t && t.kind !== "edge" ? (world.cards.get(t.id) ?? null) : null
  const row =
    card && t?.kind === "turn"
      ? card.rows.findIndex(r => r.kind === "turn" && card.view.turns[r.pos].turn.index === t.index)
      : -1
  const hv = hover
  const hoverRow =
    hv?.kind === "card" && hv.row !== null && hv.card.rows[hv.row].kind !== "note"
      ? { card: hv.card, row: hv.row }
      : null
  return {
    world,
    view,
    w,
    h: hgt,
    dpr,
    lit,
    selCard: t?.kind === "session" ? card : null,
    selRow: card && row >= 0 ? { card, row } : null,
    selEdge: t?.kind === "edge" ? (world.edgeViewById.get(t.id) ?? null) : null,
    hoverRow,
    hoverEdge: hv?.kind === "edge" ? hv.v : null,
    dragged: gesture?.moved && gesture.card ? gesture.card : null,
    focus: focus && document.activeElement === canvas ? focus : null,
    onImage: requestDraw,
  }
}

addEventListener("resize", requestDraw)
// Moving the window to a screen with another pixel ratio redraws at the new density.
function watchDpr() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      requestDraw()
      watchDpr()
    },
    { once: true },
  )
}
watchDpr()

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k))
const visibleW = () => innerWidth - (panel.hidden ? 0 : panel.offsetWidth)
const center = () => ({ x: visibleW() / 2, y: innerHeight / 2 })

/** The view at scale k that keeps the world point under the screen point (px, py) where it is. */
function zoomedAt(from: View, px: number, py: number, k: number): View {
  const f = k / from.k
  return { k, x: px - (px - from.x) * f, y: py - (py - from.y) * f }
}

type Anim = { from: View; to: View; pivot: { x: number; y: number }; t0: number; ms: number }
let anim: Anim | null = null

/**
 * Ease to a view: scale changes geometrically and the world point under the pivot moves in a straight line,
 * so a zoom around a fixed point keeps that point still the whole way.
 */
function animateTo(to: View, ms = ANIM_MS, pivot = center()) {
  anim = { from: { ...view }, to, pivot, t0: performance.now(), ms }
  requestDraw()
}

function stepAnimation(now: number) {
  if (!anim) return
  const { from, to, pivot, t0, ms } = anim
  const t = Math.min(1, Math.max(0, (now - t0) / ms))
  const e = 1 - (1 - t) ** 3
  const c0 = { x: (pivot.x - from.x) / from.k, y: (pivot.y - from.y) / from.k }
  const c1 = { x: (pivot.x - to.x) / to.k, y: (pivot.y - to.y) / to.k }
  view.k = from.k * (to.k / from.k) ** e
  view.x = pivot.x - (c0.x + (c1.x - c0.x) * e) * view.k
  view.y = pivot.y - (c0.y + (c1.y - c0.y) * e) * view.k
  if (t < 1) requestDraw()
  else anim = null
}

function fit(animate = true) {
  if (!world.cards.size) return requestDraw()
  const { x0, y0, x1, y1 } = bounds(world)
  const pad = 40
  const w = visibleW()
  const hgt = innerHeight - HUD_H
  const k = clampK(Math.min(1, (w - pad * 2) / (x1 - x0), (hgt - pad * 2) / (y1 - y0)))
  const to = { k, x: (w - (x1 - x0) * k) / 2 - x0 * k, y: HUD_H + (hgt - (y1 - y0) * k) / 2 - y0 * k }
  if (animate) return animateTo(to)
  anim = null
  Object.assign(view, to)
  requestDraw()
}

/** Ease to scale k around the middle of the free area. */
function zoomCentered(k: number) {
  const c = center()
  animateTo(zoomedAt(view, c.x, c.y, clampK(k)), ANIM_MS, c)
}

/** Pan (and zoom in to a readable level) so the target sits in the middle of the free area. */
function reveal(t: Target) {
  let y: number
  let card: Card | undefined
  if (t.kind === "edge") {
    const v = world.edgeViewById.get(t.id)
    if (!v) return
    card = v.b
    y = (v.e.toTurn === null ? undefined : card.anchors.get(v.e.toTurn)) ?? HEAD_Y
  } else {
    card = world.cards.get(t.id)
    if (!card) return
    y = t.kind === "turn" ? (card.anchors.get(t.index) ?? HEAD_Y) : Math.min(card.h / 2, 240)
  }
  const k = Math.max(view.k, 0.9)
  animateTo({ k, x: visibleW() / 2 - (card.x + CARD_W / 2) * k, y: innerHeight / 2 - (card.y + y) * k }, 260)
}

// Selection: the target, plus what it lights; everything else dims.

let selected: Target | null = null
let lit: Scene["lit"] = null

function select(t: Target | null) {
  selected = t
  lit = null
  if (t) {
    const { cards, index, childrenOf } = world
    const litCards = new Set<string>()
    const litEdges = new Set<string>()
    const light = (e: { id: string; from: string; to: string }) => {
      litEdges.add(e.id)
      litCards.add(e.from).add(e.to)
    }
    if (t.kind === "session") {
      litCards.add(t.id)
      for (const e of index.bySession.get(t.id) ?? []) light(e)
      const parent = index.sessions.get(t.id)?.parentId
      if (parent) litCards.add(parent)
      for (const c of childrenOf.get(t.id) ?? []) litCards.add(c)
    } else if (t.kind === "turn") {
      litCards.add(t.id)
      for (const e of index.byTurn.get(turnKey(t.id, t.index)) ?? []) light(e)
      const card = cards.get(t.id)
      const shown = card?.rows.some(r => r.kind === "turn" && card.view.turns[r.pos].turn.index === t.index)
      if (card && !shown && !card.expanded) expand(card, true)
    } else {
      const e = world.edgesById.get(t.id)
      if (e) light(e)
    }
    lit = { cards: litCards, edges: litEdges }
    if (live) prefetch(world.graph, t, true)
  }
  renderPanel()
  requestDraw()
}

function renderPanel() {
  const t = selected
  const ctx: PanelCtx = {
    graph: world.graph,
    live,
    index: world.index,
    views: world.views,
    edges: world.edgesById,
    go: t => {
      select(t)
      reveal(t)
    },
    close: () => select(null),
  }
  const content = !t
    ? []
    : t.kind === "session"
      ? sessionPanel(ctx, t.id)
      : t.kind === "turn"
        ? turnPanel(ctx, t.id, t.index)
        : edgePanel(ctx, t.id)
  panel.replaceChildren(...content)
  panel.hidden = content.length === 0
  panel.scrollTop = 0
  document.body.classList.toggle("panel-open", !panel.hidden)
}

function expand(card: Card, open: boolean) {
  setExpanded(card, open)
  hover = null // its row may be gone; the next pointer move finds it again
  raise(world, card)
  moved(world, card, true)
  requestDraw()
}

// Pointer: drag the background to pan, drag a card to move it; a press without movement is a click.

type Gesture = {
  pid: number
  x0: number
  y0: number
  x: number
  y: number
  moved: boolean
  hit: Hit | null
  card: Card | null
}
let gesture: Gesture | null = null

const toWorld = (cx: number, cy: number) => ({ x: (cx - view.x) / view.k, y: (cy - view.y) / view.k })
function hitAtClient(cx: number, cy: number): Hit | null {
  const p = toWorld(cx, cy)
  return hitAt(world, p.x, p.y, 6 / view.k)
}

board.addEventListener("pointerdown", e => {
  if (e.button !== 0 || gesture) return
  focus = null
  const hit = hitAtClient(e.clientX, e.clientY)
  const card = hit?.kind === "card" ? hit.card : null
  gesture = { pid: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, hit, card }
  board.setPointerCapture(e.pointerId)
  anim = null
  hideTip()
})

board.addEventListener("pointermove", e => {
  const g = gesture
  if (!g || e.pointerId !== g.pid) return
  if (!g.moved) {
    if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 4) return
    g.moved = true
    document.body.classList.add("dragging")
    if (g.card) raise(world, g.card)
    hover = null
  }
  const dx = e.clientX - g.x
  const dy = e.clientY - g.y
  g.x = e.clientX
  g.y = e.clientY
  if (g.card) {
    g.card.x += dx / view.k
    g.card.y += dy / view.k
    moved(world, g.card, false)
  } else {
    view.x += dx
    view.y += dy
  }
  requestDraw()
})

function endGesture(e: PointerEvent) {
  const g = gesture
  if (!g || e.pointerId !== g.pid) return
  gesture = null
  document.body.classList.remove("dragging")
  if (g.moved && g.card) moved(world, g.card, true)
  if (!g.moved && e.type === "pointerup") click(g.hit)
  requestDraw()
}
board.addEventListener("pointerup", endGesture)
board.addEventListener("pointercancel", endGesture)

function click(hit: Hit | null) {
  if (hit?.kind === "card") {
    const { card } = hit
    const row = hit.row === null ? null : card.rows[hit.row]
    if (row?.kind === "more") expand(card, !card.expanded)
    else if (row?.kind === "turn")
      select({ kind: "turn", id: card.view.s.id, index: card.view.turns[row.pos].turn.index })
    else select({ kind: "session", id: card.view.s.id })
  } else select(hit?.kind === "edge" ? { kind: "edge", id: hit.v.e.id } : null)
}

board.addEventListener("dblclick", e => {
  if (!hitAtClient(e.clientX, e.clientY)) fit()
})

// Wheel: pinch (ctrlKey) follows the fingers event by event; a mouse wheel's notches ease to their scale;
// both zoom at the cursor. Two-finger trackpad scrolls pan.
let trackpadUntil = 0
board.addEventListener(
  "wheel",
  e => {
    e.preventDefault()
    const now = performance.now()
    if (e.deltaX !== 0 || !Number.isInteger(e.deltaY)) trackpadUntil = now + 400
    const notch = e.deltaMode !== 0 || (now > trackpadUntil && Math.abs(e.deltaY) >= 40)
    if (e.ctrlKey && !notch) {
      anim = null
      Object.assign(view, zoomedAt(view, e.clientX, e.clientY, clampK(view.k * Math.exp(-e.deltaY * 0.01))))
    } else if (notch) {
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY
      const factor = Math.exp(-Math.sign(px) * Math.min(Math.abs(px), 240) * 0.0018)
      const base = anim?.to ?? view
      const pivot = { x: e.clientX, y: e.clientY }
      return animateTo(zoomedAt(base, pivot.x, pivot.y, clampK(base.k * factor)), 140, pivot)
    } else {
      anim = null
      view.x -= e.deltaX
      view.y -= e.deltaY
    }
    hideTip()
    requestDraw()
  },
  { passive: false },
)

document.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === "Escape") {
    if (!hud.closeCalendar()) select(null)
  } else if (e.shiftKey && e.code === "Digit1") fit()
  else if (e.shiftKey && e.code === "Digit0") zoomCentered(1)
  else if (e.key === "f" || e.key === "F") fit()
  else if (e.key === "+" || e.key === "=") zoomCentered((anim?.to ?? view).k * 1.25)
  else if (e.key === "-" || e.key === "_") zoomCentered((anim?.to ?? view).k * 0.8)
})

for (const button of document.querySelectorAll<HTMLButtonElement>("#zoom button")) {
  button.addEventListener("click", () => {
    const z = button.dataset.zoom
    if (z === "fit") fit()
    else if (z === "reset") zoomCentered(1)
    else zoomCentered((anim?.to ?? view).k * (z === "in" ? 1.25 : 0.8))
  })
}

// Keyboard: the canvas takes focus. Tab moves between cards, the arrows between a card's header and rows and
// to the nearest card beside, above or below; Enter or Space acts as a click there. Each stop is announced.

type Focus = { card: Card; row: number | null } // row: index into card.rows; null is the header
let focus: Focus | null = null

const actionable = (card: Card, i: number) => card.rows[i].kind !== "note"

/** The nearest card in a direction from this one, by distance with sideways offset counted double. */
function nearest(from: Card, dx: number, dy: number): Card | null {
  const cx = from.x + CARD_W / 2
  const cy = from.y + from.h / 2
  let best: Card | null = null
  let bestD = Infinity
  for (const c of world.cards.values()) {
    if (c === from) continue
    const ex = c.x + CARD_W / 2 - cx
    const ey = c.y + c.h / 2 - cy
    const along = ex * dx + ey * dy
    if (along <= 0) continue
    const d = along + 2 * Math.abs(dx ? ey : ex)
    if (d < bestD) [best, bestD] = [c, d]
  }
  return best
}

function say(f: Focus) {
  const { s, turns } = f.card.view
  const row = f.row === null ? null : f.card.rows[f.row]
  announce.textContent =
    row?.kind === "turn"
      ? `Turn ${turns[row.pos].turn.index + 1} of ${s.title || s.id}: ${turns[row.pos].turn.prompt || "no prompt"}`
      : row?.kind === "more"
        ? `${f.card.expanded ? "Show the first 30 turns" : `${row.hidden} more turns`}, press Enter`
        : `${s.role} session ${s.title || s.id}, ${s.provider}, ${s.turns.length} turns`
}

function focusOn(f: Focus) {
  focus = f
  say(f)
  // Keep it in the free area, at the current scale.
  const { card, row } = f
  const y0 = card.y + (row === null ? 0 : ROWS_Y + row * ROW_H)
  const y1 = row === null ? card.y + Math.min(card.h, 240) : y0 + ROW_H
  const sx0 = view.x + card.x * view.k
  const sx1 = sx0 + CARD_W * view.k
  const sy0 = view.y + y0 * view.k
  const sy1 = view.y + y1 * view.k
  if (sx0 < 0 || sx1 > visibleW() || sy0 < HUD_H || sy1 > innerHeight) {
    const k = view.k
    animateTo({ k, x: visibleW() / 2 - (card.x + CARD_W / 2) * k, y: innerHeight / 2 - ((y0 + y1) / 2) * k }, 220)
  }
  requestDraw()
}

/** Cards in reading order for Tab: columns left to right, top to bottom within each. */
const tabOrder = () => [...world.cards.values()].sort((a, b) => a.x - b.x || a.y - b.y)

/** Start from the card nearest the middle of the view. */
function focusCenter() {
  const c = toWorld(visibleW() / 2, innerHeight / 2)
  let best: Card | null = null
  let bestD = Infinity
  for (const card of world.cards.values()) {
    const d = Math.hypot(card.x + CARD_W / 2 - c.x, card.y + Math.min(card.h, 240) / 2 - c.y)
    if (d < bestD) [best, bestD] = [card, d]
  }
  if (best) focusOn({ card: best, row: null })
}

canvas.addEventListener("focus", () => {
  if (!focus && canvas.matches(":focus-visible") && world.cards.size) focusCenter()
  requestDraw()
})
canvas.addEventListener("blur", requestDraw)

canvas.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey || !world.cards.size) return
  const f = focus
  if (e.key === "Tab") {
    const order = tabOrder()
    const i = f ? order.indexOf(f.card) + (e.shiftKey ? -1 : 1) : e.shiftKey ? order.length - 1 : 0
    if (i < 0 || i >= order.length) return // let focus leave the board
    e.preventDefault()
    return focusOn({ card: order[i], row: null })
  }
  if (!f) {
    if (/^Arrow|^Enter$|^ $/.test(e.key)) {
      e.preventDefault()
      focusCenter()
    }
    return
  }
  const { card, row } = f
  const rows = card.rows.map((_, i) => i).filter(i => actionable(card, i))
  const at = row === null ? -1 : rows.indexOf(row)
  let next: Focus | null = null
  if (e.key === "ArrowDown") {
    if (at + 1 < rows.length) next = { card, row: rows[at + 1] }
    else next = (c => (c ? { card: c, row: null } : null))(nearest(card, 0, 1))
  } else if (e.key === "ArrowUp") {
    if (at > 0) next = { card, row: rows[at - 1] }
    else if (at === 0) next = { card, row: null }
    else next = (c => (c ? { card: c, row: null } : null))(nearest(card, 0, -1))
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const c = nearest(card, e.key === "ArrowLeft" ? -1 : 1, 0)
    if (c) next = { card: c, row: null }
  } else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault()
    // Opening or closing a list moves its "more" row; keep the focus on it, judged before the rows change.
    const wasMore = row !== null && card.rows[row]?.kind === "more"
    click({ kind: "card", card, row })
    const more = card.rows.findIndex(r => r.kind === "more")
    if (wasMore && more >= 0) focus = { card, row: more }
    return focus && say(focus)
  } else return
  e.preventDefault()
  if (next) focusOn(next)
})

// Hover: the row or edge under the pointer lights up, the cursor says what a press would do, a bar names the
// stretch under the pointer, and resting on an item fetches its panel's text ahead of a click.

let hover: Hit | null = null
let prefetchTimer: ReturnType<typeof setTimeout> | undefined

const targetOf = (hit: Hit | null): Target | null => {
  if (hit?.kind === "edge") return { kind: "edge", id: hit.v.e.id }
  if (hit?.kind !== "card") return null
  const row = hit.row === null ? null : hit.card.rows[hit.row]
  const id = hit.card.view.s.id
  return row?.kind === "turn"
    ? { kind: "turn", id, index: hit.card.view.turns[row.pos].turn.index }
    : { kind: "session", id }
}
const sameHit = (a: Hit | null, b: Hit | null) =>
  a === b ||
  (a?.kind === "card" && b?.kind === "card" && a.card === b.card && a.row === b.row) ||
  (a?.kind === "edge" && b?.kind === "edge" && a.v === b.v)

function setHover(hit: Hit | null) {
  if (sameHit(hit, hover)) return
  hover = hit
  const row = hit?.kind === "card" && hit.row !== null ? hit.card.rows[hit.row] : null
  board.style.cursor =
    hit?.kind === "edge" || row?.kind === "more" ? "pointer" : hit?.kind === "card" && hit.row !== null ? "default" : ""
  clearTimeout(prefetchTimer)
  const t = targetOf(hit)
  if (live && t) prefetchTimer = setTimeout(() => prefetch(world.graph, t, false), PREFETCH_MS)
  requestDraw()
}

let tipKey: unknown = null

function hideTip() {
  tip.hidden = true
  tipKey = null
}

function placeTip(e: PointerEvent) {
  const x = e.clientX + 14 + tip.offsetWidth > innerWidth ? e.clientX - 14 - tip.offsetWidth : e.clientX + 14
  const y = e.clientY + 14 + tip.offsetHeight > innerHeight ? e.clientY - 14 - tip.offsetHeight : e.clientY + 14
  tip.style.left = `${x}px`
  tip.style.top = `${y}px`
}

/** The stretch of a stacked bar at fraction at of its total, with the whole stack listed. */
function barTip(e: PointerEvent, data: BarData, at: number) {
  let seg = data.segs.length - 1
  for (let i = 0, acc = 0; i < data.segs.length; i++) {
    acc += data.segs[i].tokens
    if (at * data.total <= acc) {
      seg = i
      break
    }
  }
  const key = `${seg}`
  if (tipKey !== data || tip.dataset.seg !== key) {
    tipKey = data
    tip.dataset.seg = key
    const rows = data.segs.map((x, i) => {
      const row = h("div", i === seg ? "lg on" : "lg")
      const sw = h("i", x.group === "rest" ? "sw rest" : "sw")
      sw.style.background = GROUPS[x.group].color
      const name =
        x.group === "earlier" || x.group === "rest" ? GROUPS[x.group].label : x.kinds.map(([k]) => k).join(", ")
      row.append(sw, h("span", "l", name), h("span", "t", fmtEst(x.tokens)))
      return row
    })
    const foot = data.measured
      ? `peak ${fmtEst(data.peak, true)} measured`
      : `${fmtEst(data.peak)} estimated, no usage recorded`
    tip.replaceChildren(...rows, h("div", "foot", foot))
    tip.hidden = false
  }
  placeTip(e)
}

document.addEventListener("pointermove", e => {
  if (gesture) return
  const target = e.target as Element
  if (target !== canvas) {
    setHover(null)
    const host = target.closest?.(".cbar")
    const data = host ? bars.get(host) : undefined
    if (!host || !data) return hideTip()
    const rect = host.getBoundingClientRect()
    return barTip(e, data, (e.clientX - rect.left) / Math.max(1, rect.width))
  }
  const hit = hitAtClient(e.clientX, e.clientY)
  setHover(hit)
  if (hit?.kind === "edge") {
    if (tipKey !== hit.v) {
      tipKey = hit.v
      const kind = h("span", "ek", hit.v.e.kind)
      kind.style.color = edgeStyle(hit.v.e.kind).color
      const line = h("div", "edge-tip")
      line.append(kind, h("span", "l", hit.v.e.subject))
      tip.replaceChildren(line)
      tip.hidden = false
    }
    return placeTip(e)
  }
  const row = hit?.kind === "card" && hit.row !== null ? hit.card.rows[hit.row] : null
  if (hit?.kind !== "card" || row?.kind !== "turn") return hideTip()
  const t = hit.card.view.turns[row.pos]
  const g = BAR[levelOf(view.k)]
  const x = toWorld(e.clientX, e.clientY).x - hit.card.x - g.x
  if (x < 0 || x > g.w) return hideTip()
  barTip(e, t, x / ((t.total / hit.card.view.maxTotal) * g.w))
})

board.addEventListener("pointerleave", () => {
  if (!gesture) setHover(null)
})

rebuild()
fit(false)
cancelAnimationFrame(raf)
frame(performance.now())
document.body.dataset.ready = performance.now().toFixed(0)
