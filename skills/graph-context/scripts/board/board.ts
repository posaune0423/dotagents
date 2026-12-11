// Entry point: read the inlined graph, build the world, then pan, zoom, drag and select by moving one
// transform and toggling classes. The world is rebuilt only when the period or the provider filter changes.
import type { Graph, Provider } from "../lib/contract"
import { type Day, endOf, startOf } from "./calendar"
import { type BarData, bars, type Card, type Level, place, setExpanded, setLevel } from "./cards"
import { byId, h } from "./dom"
import { route } from "./edges"
import { byPeriod, byProvider, type Period, providerCounts } from "./filter"
import { createHud } from "./hud"
import { fmtEst, GROUPS, turnKey } from "./model"
import { edgePanel, type PanelCtx, sessionPanel, type Target, turnPanel } from "./panel"
import { bounds, buildWorld, sizeEdges, type World } from "./world"

const MIN_K = 0.05
const MAX_K = 3
const FAR = 0.4 // below: headers and peak bars only
const NEAR = 0.85 // at or above: prompt excerpts and tool chips
const HUD_H = 44
const SETTLE_MS = 150 // the view counts as resting after this long without a change
const ANIM_MS = 200

const levelOf = (k: number): Level => (k < FAR ? "z-far" : k < NEAR ? "z-mid" : "z-near")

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
/** Served by scripts/serve.ts: a period change fetches graph.json. A static file filters what it holds. */
const live = data.dataset.live === "1"

const board = byId("board")
const worldEl = byId("world")
const panel = byId("panel")
const tip = byId("tip")
const zoomLabel = byId("zoom-pct")

// Filter state: the loaded graph, cut to the period, minus hidden providers, is what the world draws.
let loaded = parseGraph(JSON.parse(data.textContent || "{}") as Partial<Graph>)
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

/** Tear down and build the world from the filters; the view stays where it is. */
function rebuild() {
  const inPeriod = byPeriod(loaded, period)
  counts = providerCounts(inPeriod)
  hideTip()
  dirty.clear()
  if (gesture) gesture.card = null
  world = buildWorld(worldEl, byProvider(inPeriod, hidden), innerWidth / Math.max(1, innerHeight - HUD_H))
  restyle()
  const keep =
    selected && (selected.kind === "edge" ? world.edgeViewById.has(selected.id) : world.cards.has(selected.id))
  select(keep ? selected : null)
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

/** Live mode: collect the period on the server. The old board stays until the new graph arrives. */
async function load(p: Period) {
  loading?.abort()
  const ctrl = new AbortController()
  loading = ctrl
  loadError = null
  renderHud()
  try {
    const q = `from=${encodeURIComponent(p.from)}&to=${encodeURIComponent(p.to)}`
    const res = await fetch(`graph.json?${q}`, { signal: ctrl.signal })
    const body = (await res.json().catch(() => null)) as (Partial<Graph> & { error?: string }) | null
    if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`)
    loaded = parseGraph(body)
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

// View: one transform on #world, written once per frame. While it moves, #world is composited (cheap frames,
// text may soften); once it rests, the layer re-rasters sharp and the semantic level follows the scale.

const view = { x: 0, y: 0, k: 1 }
type View = typeof view
const dirty = new Set<Card>()
let frame = 0
let level: Level = "z-far"
let moving = false
let settleTimer: ReturnType<typeof setTimeout> | undefined
let pct = ""
let zTop = 1

function apply() {
  frame = 0
  worldEl.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`
  let step = 24 * view.k
  while (step < 12) step *= 4
  board.style.backgroundSize = `${step}px ${step}px`
  board.style.backgroundPosition = `${view.x}px ${view.y}px`
  const p = `${Math.round(view.k * 100)}%`
  if (p !== pct) zoomLabel.textContent = pct = p
  for (const card of dirty) for (const v of world.edgesOfCard.get(card) ?? []) route(v)
  dirty.clear()
}
const schedule = () => {
  frame ||= requestAnimationFrame(apply)
}

/** The view changed: keep it composited and push the rest point back. */
function touch() {
  if (!moving) {
    worldEl.classList.add("moving")
    moving = true
  }
  clearTimeout(settleTimer)
  settleTimer = setTimeout(settle, SETTLE_MS)
}

function settle() {
  clearTimeout(settleTimer)
  moving = false
  worldEl.classList.remove("moving")
  level = levelOf(view.k)
  restyle()
}

let restyleJob = 0

/**
 * Bring cards to the level: the ones in or near view at once, the rest a slice per frame while the view
 * rests. Adding detail to every card at once took 50 to 150 ms of style and layout on 385 cards.
 */
function restyle() {
  cancelAnimationFrame(restyleJob)
  const [w, hgt] = [innerWidth, innerHeight]
  const later: Card[] = []
  for (const c of world.cards.values()) {
    if (c.level === level) continue
    const x = view.x + c.x * view.k
    const y = view.y + c.y * view.k
    const near = x + c.w * view.k > -w / 2 && x < w * 1.5 && y + c.h * view.k > -hgt / 2 && y < hgt * 1.5
    if (near) setLevel(c, level)
    else later.push(c)
  }
  const slice = () => {
    if (moving) return // the next settle picks them up
    for (const c of later.splice(0, 24)) setLevel(c, level)
    if (later.length) restyleJob = requestAnimationFrame(slice)
  }
  if (later.length) restyleJob = requestAnimationFrame(slice)
}

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k))
const visibleW = () => innerWidth - (panel.hidden ? 0 : panel.offsetWidth)
const center = () => ({ x: visibleW() / 2, y: innerHeight / 2 })

/** The view at scale k that keeps the world point under the screen point (px, py) where it is. */
function zoomedAt(from: View, px: number, py: number, k: number): View {
  const f = k / from.k
  return { k, x: px - (px - from.x) * f, y: py - (py - from.y) * f }
}

let anim = 0
let animTo: View | null = null

/**
 * Ease to a view: scale changes geometrically and the world point under the pivot moves in a straight line,
 * so a zoom around a fixed point keeps that point still the whole way.
 */
function animateTo(to: View, ms = ANIM_MS, pivot = center()) {
  cancelAnimationFrame(anim)
  const from = { ...view }
  const c0 = { x: (pivot.x - from.x) / from.k, y: (pivot.y - from.y) / from.k }
  const c1 = { x: (pivot.x - to.x) / to.k, y: (pivot.y - to.y) / to.k }
  const t0 = performance.now()
  animTo = to
  const step = (now: number) => {
    const t = Math.min(1, (now - t0) / ms)
    const e = 1 - (1 - t) ** 3
    view.k = from.k * (to.k / from.k) ** e
    view.x = pivot.x - (c0.x + (c1.x - c0.x) * e) * view.k
    view.y = pivot.y - (c0.y + (c1.y - c0.y) * e) * view.k
    touch()
    apply()
    if (t < 1) anim = requestAnimationFrame(step)
    else animTo = null
  }
  anim = requestAnimationFrame(step)
}

function stopAnimation() {
  cancelAnimationFrame(anim)
  animTo = null
}

function fit(animate = true) {
  if (!world.cards.size) return
  const { x0, y0, x1, y1 } = bounds(world)
  const pad = 40
  const w = visibleW()
  const hgt = innerHeight - HUD_H
  const k = clampK(Math.min(1, (w - pad * 2) / (x1 - x0), (hgt - pad * 2) / (y1 - y0)))
  const to = { k, x: (w - (x1 - x0) * k) / 2 - x0 * k, y: HUD_H + (hgt - (y1 - y0) * k) / 2 - y0 * k }
  if (animate) return animateTo(to)
  stopAnimation()
  Object.assign(view, to)
  apply()
  settle()
}

/** Ease to scale k around the middle of the free area. */
function zoomCentered(k: number) {
  const c = center()
  animateTo(zoomedAt(view, c.x, c.y, clampK(k)), ANIM_MS, c)
}

/** Pan (and zoom in to a readable level) so the target sits in the middle of the free area. */
function reveal(t: Target) {
  let card: Card | undefined
  let y = 0
  if (t.kind === "edge") {
    const v = world.edgeViewById.get(t.id)
    if (!v) return
    card = v.b
    y = (v.e.toTurn === null ? undefined : card.anchors.get(v.e.toTurn)) ?? card.headY
  } else {
    card = world.cards.get(t.id)
    if (!card) return
    y = t.kind === "turn" ? (card.anchors.get(t.index) ?? card.headY) : Math.min(card.h / 2, 240)
  }
  const k = Math.max(view.k, 0.9)
  animateTo({ k, x: visibleW() / 2 - (card.x + card.w / 2) * k, y: innerHeight / 2 - (card.y + y) * k }, 260)
}

// Selection

let selected: Target | null = null

function select(t: Target | null) {
  for (const el of worldEl.querySelectorAll(".sel")) el.classList.remove("sel")
  selected = t
  const { cards, index, childrenOf, edgeViews } = world
  const litCards = new Set<string>()
  const litEdges = new Set<string>()
  const light = (e: { id: string; from: string; to: string }) => {
    litEdges.add(e.id)
    litCards.add(e.from).add(e.to)
  }
  if (t?.kind === "session") {
    litCards.add(t.id)
    for (const e of index.bySession.get(t.id) ?? []) light(e)
    const parent = index.sessions.get(t.id)?.parentId
    if (parent) litCards.add(parent)
    for (const c of childrenOf.get(t.id) ?? []) litCards.add(c)
    cards.get(t.id)?.el.classList.add("sel")
  } else if (t?.kind === "turn") {
    litCards.add(t.id)
    for (const e of index.byTurn.get(turnKey(t.id, t.index)) ?? []) light(e)
    const card = cards.get(t.id)
    const pos = card?.view.turns.findIndex(x => x.turn.index === t.index) ?? -1
    if (card && pos >= 0) {
      if (!card.expanded && !card.rows.querySelector(`[data-pos="${pos}"]`)) expand(card, true)
      card.rows.querySelector(`[data-pos="${pos}"]`)?.classList.add("sel")
    }
  } else if (t?.kind === "edge") {
    const e = world.edgesById.get(t.id)
    if (e) light(e)
    world.edgeViewById.get(t.id)?.g.classList.add("sel")
  }
  worldEl.classList.toggle("dimmed", t !== null)
  for (const [id, card] of cards) card.el.classList.toggle("lit", litCards.has(id))
  for (const v of edgeViews) v.g.classList.toggle("lit", litEdges.has(v.e.id))
  renderPanel()
}

function renderPanel() {
  const t = selected
  const ctx: PanelCtx = {
    graph: world.graph,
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
  setExpanded(card, open, world.index.sessions)
  card.el.style.zIndex = String(++zTop)
  sizeEdges(world)
  dirty.add(card)
  schedule()
}

// Pointer: drag the background to pan, drag a card to move it; a press without movement is a click.

type Gesture = {
  pid: number
  x0: number
  y0: number
  x: number
  y: number
  moved: boolean
  card: Card | null
  target: Element
}
let gesture: Gesture | null = null

board.addEventListener("pointerdown", e => {
  if (e.button !== 0 || gesture) return
  const target = e.target as Element
  const el = target.closest<HTMLElement>(".card")
  const card = el ? (world.cards.get(el.dataset.id ?? "") ?? null) : null
  gesture = { pid: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, card, target }
  board.setPointerCapture(e.pointerId)
  stopAnimation()
  hideTip()
})

board.addEventListener("pointermove", e => {
  const g = gesture
  if (!g || e.pointerId !== g.pid) return
  if (!g.moved) {
    if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 4) return
    g.moved = true
    board.classList.add("dragging")
    if (g.card) g.card.el.style.zIndex = String(++zTop)
  }
  const dx = e.clientX - g.x
  const dy = e.clientY - g.y
  g.x = e.clientX
  g.y = e.clientY
  if (g.card) {
    g.card.x += dx / view.k
    g.card.y += dy / view.k
    place(g.card)
    dirty.add(g.card)
  } else {
    view.x += dx
    view.y += dy
    touch()
  }
  schedule()
})

function endGesture(e: PointerEvent) {
  const g = gesture
  if (!g || e.pointerId !== g.pid) return
  gesture = null
  board.classList.remove("dragging")
  if (g.moved && g.card) sizeEdges(world)
  if (!g.moved && e.type === "pointerup") click(g.target)
}
board.addEventListener("pointerup", endGesture)
board.addEventListener("pointercancel", endGesture)

function click(target: Element) {
  const el = target.closest<HTMLElement>(".card")
  const card = el ? world.cards.get(el.dataset.id ?? "") : undefined
  if (card) {
    const row = target.closest<HTMLElement>(".row")
    if (target.closest(".more")) expand(card, !card.expanded)
    else if (row)
      select({ kind: "turn", id: card.view.s.id, index: card.view.turns[Number(row.dataset.pos)].turn.index })
    else select({ kind: "session", id: card.view.s.id })
    return
  }
  const edge = target.closest<SVGGElement>(".edge")
  select(edge?.dataset.id ? { kind: "edge", id: edge.dataset.id } : null)
}

board.addEventListener("dblclick", e => {
  if (!(e.target as Element).closest(".card, .edge")) fit()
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
      stopAnimation()
      Object.assign(view, zoomedAt(view, e.clientX, e.clientY, clampK(view.k * Math.exp(-e.deltaY * 0.01))))
    } else if (notch) {
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY
      const factor = Math.exp(-Math.sign(px) * Math.min(Math.abs(px), 240) * 0.0018)
      const base = animTo ?? view
      const pivot = { x: e.clientX, y: e.clientY }
      return animateTo(zoomedAt(base, pivot.x, pivot.y, clampK(base.k * factor)), 140, pivot)
    } else {
      stopAnimation()
      view.x -= e.deltaX
      view.y -= e.deltaY
    }
    touch()
    schedule()
  },
  { passive: false },
)

document.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === "Escape") {
    if (!hud.closeCalendar()) select(null)
  } else if (e.key === "f" || e.key === "F") fit()
  else if (e.key === "+" || e.key === "=") zoomCentered((animTo ?? view).k * 1.25)
  else if (e.key === "-" || e.key === "_") zoomCentered((animTo ?? view).k * 0.8)
})

for (const button of document.querySelectorAll<HTMLButtonElement>("#zoom button")) {
  button.addEventListener("click", () => {
    const z = button.dataset.zoom
    if (z === "fit") fit()
    else if (z === "reset") zoomCentered(1)
    else zoomCentered((animTo ?? view).k * (z === "in" ? 1.25 : 0.8))
  })
}

// Tooltip: the stretch of a stacked bar under the pointer, with the whole stack listed.

let tipData: BarData | null = null
let tipSeg = -1

function hideTip() {
  tip.hidden = true
  tipData = null
}

document.addEventListener("pointermove", e => {
  if (gesture) return
  const target = e.target as Element
  const el = target.closest?.(".bar, .cbar")
  const host = el?.classList.contains("bar") ? el.firstElementChild : el
  const data = host ? bars.get(host) : undefined
  if (!host || !data) return hideTip()
  const rect = host.getBoundingClientRect()
  const at = ((e.clientX - rect.left) / Math.max(1, rect.width)) * data.total
  let seg = data.segs.length - 1
  for (let i = 0, acc = 0; i < data.segs.length; i++) {
    acc += data.segs[i].tokens
    if (at <= acc) {
      seg = i
      break
    }
  }
  if (data !== tipData || seg !== tipSeg) {
    tipData = data
    tipSeg = seg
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
  const x = e.clientX + 14 + tip.offsetWidth > innerWidth ? e.clientX - 14 - tip.offsetWidth : e.clientX + 14
  const y = e.clientY + 14 + tip.offsetHeight > innerHeight ? e.clientY - 14 - tip.offsetHeight : e.clientY + 14
  tip.style.left = `${x}px`
  tip.style.top = `${y}px`
})

rebuild()
fit(false)
document.body.dataset.ready = performance.now().toFixed(0)
