// Session cards: a header and one fixed-height row per turn, so a card keeps its size at every zoom level.
import type { Session } from "../lib/contract"
import { h } from "./dom"
import { avatar, identity, providerMark } from "./logos"
import { fmtClock, fmtEst, fmtSpan, fmtTokens, GROUPS, type Seg, type SessionView, type TurnView } from "./model"

export const ROWS_SHOWN = 30

export type Card = {
  view: SessionView
  el: HTMLElement
  rows: HTMLElement
  x: number
  y: number
  w: number
  h: number
  headY: number
  expanded: boolean
  level: Level
  anchors: Map<number, number> // Turn.index -> row centre, relative to the card
  images: Record<string, string> // Graph.images, for sender pictures when rows are rebuilt
}

/** What a stacked bar draws, kept per element so the tooltip can name the stretch under the pointer. */
export type BarData = { segs: Seg[]; total: number; peak: number; measured: boolean }
export const bars = new WeakMap<Element, BarData>()

/** Segments as one gradient, with a 1px card-colored gap between them, so a bar is one element. */
export function gradient(segs: Seg[], total: number): string {
  if (total <= 0) return "none"
  const stops: string[] = []
  let at = 0
  for (const seg of segs) {
    const a = (at / total) * 100
    at += seg.tokens
    const b = (at / total) * 100
    stops.push(`${GROUPS[seg.group].color} ${a.toFixed(3)}% calc(${b.toFixed(3)}% - 1px)`)
    stops.push(`#fff calc(${b.toFixed(3)}% - 1px) ${b.toFixed(3)}%`)
  }
  return `linear-gradient(90deg, ${stops.join(", ")})`
}

function row(
  view: SessionView,
  t: TurnView,
  sessions: Map<string, Session>,
  images: Record<string, string>,
): HTMLElement {
  const el = h("div", "row")
  el.dataset.pos = String(t.pos)
  const ex = h("span", "ex")
  const sender = t.turn.from ? sessions.get(t.turn.from) : null
  if (t.turn.from) {
    const tag = h("span", "from")
    if (sender) tag.append(avatar(sender, images, "from-pic") ?? providerMark(sender.provider, "from-pic"))
    tag.append(sender ? (sender.subtitle ?? sender.role) : "agent")
    tag.title = sender ? `from ${sender.title}` : `from ${t.turn.from}`
    ex.append(tag)
  }
  ex.append(t.turn.prompt || "(no prompt)")
  const bar = h("span", "bar")
  const fill = h("span", "fill")
  fill.style.width = `${((t.total / view.maxTotal) * 100).toFixed(2)}%`
  fill.style.background = gradient(t.segs, t.total)
  bars.set(fill, t)
  bar.append(fill)
  const chips = h("span", "chips")
  for (const tool of t.turn.tools.slice(0, 3)) chips.append(h("span", "chip", `${tool.name} ${tool.count}`))
  el.append(
    h("span", "ti", `T${t.turn.index + 1}`),
    h("span", "tm", fmtClock(t.turn.startedAt)),
    ex,
    bar,
    h("span", "pk", fmtEst(t.peak, t.measured)),
    chips,
  )
  return el
}

function fillRows(card: Card, sessions: Map<string, Session>, images: Record<string, string>) {
  const { view } = card
  const shown = card.expanded ? view.turns : view.turns.slice(0, ROWS_SHOWN)
  const out: HTMLElement[] = []
  if (view.s.turnsBefore > 0) {
    const n = view.s.turnsBefore
    out.push(h("div", "note", `${n} earlier turn${n === 1 ? "" : "s"} before the range`))
  }
  for (const t of shown) out.push(row(view, t, sessions, images))
  const hidden = view.turns.length - ROWS_SHOWN
  if (hidden > 0) out.push(h("div", "more", card.expanded ? "show first 30" : `+${hidden} more`))
  card.rows.replaceChildren(...out)
}

export function buildCard(view: SessionView, sessions: Map<string, Session>, images: Record<string, string>): Card {
  const { s } = view
  const el = h("div", `card z-far p-${s.provider} r-${s.role}`)
  el.dataset.id = s.id

  // Bot, then provider, then model lead; the title and the rest follow.
  const head = h("div", "head")
  const l1 = h("div", "l1")
  l1.append(
    ...identity(s, images, { pic: "avatar", prov: "prov" }),
    h("span", "title", s.title || s.id),
    h("span", "n", `${s.turns.length} turn${s.turns.length === 1 ? "" : "s"}`),
  )
  const l2 = h("div", "l2")
  l2.append(h("span", "role", s.role))
  const sub = s.role === "bot" ? null : s.subtitle
  for (const text of [sub, fmtSpan(s.startedAt, s.endedAt)]) if (text) l2.append(h("span", null, text))
  const peak = fmtEst(view.peak, view.peakMeasured)
  l2.append(h("span", "peak", view.window ? `${peak} / ${fmtTokens(view.window)}` : peak))
  head.append(l1, l2)

  const rows = h("div", "rows")
  el.append(head, rows)
  const card: Card = {
    view,
    el,
    rows,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    headY: 0,
    expanded: false,
    level: "z-far",
    anchors: new Map(),
    images,
  }
  fillRows(card, sessions, images)
  return card
}

export function setExpanded(card: Card, expanded: boolean, sessions: Map<string, Session>) {
  card.expanded = expanded
  fillRows(card, sessions, card.images)
  measure(card)
}

/** Semantic zoom level: how much of a card shows. Cards are built at far, where the least text is laid out. */
export type Level = "z-far" | "z-mid" | "z-near"

export function setLevel(card: Card, level: Level) {
  card.el.classList.replace(card.level, level)
  card.level = level
}

/** Reads size and row positions; call once the card is in the document. */
export function measure(card: Card) {
  card.w = card.el.offsetWidth
  card.h = card.el.offsetHeight
  card.headY = (card.el.firstElementChild as HTMLElement).offsetHeight / 2
  card.anchors.clear()
  for (const el of card.rows.children) {
    const pos = (el as HTMLElement).dataset.pos
    if (pos === undefined) continue
    const t = card.view.turns[Number(pos)]
    card.anchors.set(t.turn.index, (el as HTMLElement).offsetTop + (el as HTMLElement).offsetHeight / 2)
  }
}

export function place(card: Card) {
  card.el.style.transform = `translate(${card.x}px, ${card.y}px)`
}
