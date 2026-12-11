// Session cards as geometry: a header and one fixed-height row per turn, so a card's size and every row's
// position follow from the data. Drawing (draw.ts) and hit testing read the same numbers; nothing is measured.
import type { SessionView } from "./model"

export const ROWS_SHOWN = 30
export const CARD_W = 560
export const RADIUS = 6
export const TOP = 2 // the accent border
export const HEAD_H = 46 // the header, its 1px bottom border included
export const ROW_H = 18
const PAD = 4 // above and below the rows
export const ROWS_Y = TOP + HEAD_H + PAD // the first row's top, from the card's top
export const HEAD_Y = TOP + HEAD_H / 2 // where edges meet a card whose turn row is not shown

/** Semantic zoom: how much of a card shows. Picked from the scale on every frame. */
export type Level = "far" | "mid" | "near"
const FAR = 0.4 // below: headers and bars only
const NEAR = 0.85 // at or above: prompt excerpts and tool chips
export const levelOf = (k: number): Level => (k < FAR ? "far" : k < NEAR ? "mid" : "near")

/** Where a row's context bar sits at each level: x from the card's left edge, y from the row's top. */
export const BAR: Record<Level, { x: number; w: number; y: number; h: number }> = {
  far: { x: 11, w: 538, y: 2.5, h: 13 },
  mid: { x: 83, w: 417, y: 6, h: 6 },
  near: { x: 301, w: 84, y: 6, h: 6 },
}

export type Row = { kind: "turn"; pos: number } | { kind: "note"; n: number } | { kind: "more"; hidden: number }

export type Card = {
  view: SessionView
  x: number
  y: number
  h: number
  expanded: boolean
  rows: Row[]
  anchors: Map<number, number> // Turn.index -> row centre, from the card's top
}

export function buildCard(view: SessionView): Card {
  const card: Card = { view, x: 0, y: 0, h: 0, expanded: false, rows: [], anchors: new Map() }
  setExpanded(card, false)
  return card
}

/** List the first 30 turns, or all of them; the card's height and row anchors follow. */
export function setExpanded(card: Card, expanded: boolean) {
  const { turns, s } = card.view
  const rows: Row[] = []
  if (s.turnsBefore > 0) rows.push({ kind: "note", n: s.turnsBefore })
  const shown = expanded ? turns.length : Math.min(ROWS_SHOWN, turns.length)
  for (let pos = 0; pos < shown; pos++) rows.push({ kind: "turn", pos })
  if (turns.length > ROWS_SHOWN) rows.push({ kind: "more", hidden: turns.length - ROWS_SHOWN })
  card.expanded = expanded
  card.rows = rows
  card.h = ROWS_Y + rows.length * ROW_H + PAD + 1
  card.anchors.clear()
  rows.forEach((r, i) => {
    if (r.kind === "turn") card.anchors.set(turns[r.pos].turn.index, ROWS_Y + i * ROW_H + ROW_H / 2)
  })
}

/** The row under a point given relative to the card's top, or null for the header and the padding. */
export function rowAt(card: Card, dy: number): number | null {
  const i = Math.floor((dy - ROWS_Y) / ROW_H)
  return dy >= ROWS_Y && i < card.rows.length ? i : null
}
