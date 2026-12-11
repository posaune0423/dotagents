// The detail panel for a selected session, turn or edge. Built on demand; blob text loads when opened.
import type { ContextPart, Edge, Graph, PartItem, Session } from "../lib/contract"
import { bars, type BarData } from "./cards"
import { h } from "./dom"
import { avatar, identity, providerMark, providerName } from "./logos"
import { edgeStyle } from "./edges"
import {
  fmtDuration,
  fmtEst,
  fmtFull,
  fmtTokens,
  groupOf,
  GROUPS,
  type Index,
  type Seg,
  type SessionView,
  turnKey,
} from "./model"

export type Target =
  | { kind: "session"; id: string }
  | { kind: "turn"; id: string; index: number }
  | { kind: "edge"; id: string }

export type PanelCtx = {
  graph: Graph
  index: Index
  views: Map<string, SessionView>
  edges: Map<string, Edge>
  go: (t: Target) => void
  close: () => void
}

const section = (title: string, ...body: (Node | string)[]) => {
  const el = h("section")
  el.append(h("h3", null, title), ...body)
  return el
}

function head(ctx: PanelCtx, title: string, sub: string, s?: Session): HTMLElement {
  const el = h("div", "p-head")
  const text = h("div")
  if (s) {
    const id = h("div", "p-id")
    id.append(...identity(s, ctx.graph.images, { pic: "p-avatar", prov: "p-logo" }))
    text.append(id)
  }
  text.append(h("h2", null, title), h("div", "p-sub", sub))
  const close = h("button", "p-close", "×")
  close.setAttribute("aria-label", "Close")
  close.addEventListener("click", ctx.close)
  el.append(text, close)
  return el
}

function meta(rows: [string, Node | string | null][]): HTMLElement {
  const dl = h("dl", "meta")
  for (const [k, v] of rows) {
    if (v === null || v === "") continue
    const dd = h("dd")
    dd.append(v)
    dl.append(h("dt", null, k), dd)
  }
  return dl
}

function link(ctx: PanelCtx, text: string, target: Target): HTMLElement {
  const b = h("button", "lnk", text)
  b.addEventListener("click", () => ctx.go(target))
  return b
}

const swatch = (color: string) => {
  const el = h("i", "sw")
  el.style.background = color
  return el
}

function blobText(ctx: PanelCtx, key: string | null): HTMLElement {
  const known = key !== null && Object.hasOwn(ctx.graph.blobs, key)
  return h("pre", known ? "blob" : "blob missing", known ? ctx.graph.blobs[key] : "(not captured)")
}

/** A <details> whose body is built the first time it opens. */
function expander(summary: Node[], body: () => Node, cls = ""): HTMLDetailsElement {
  const d = h("details", cls || null)
  const sm = h("summary")
  sm.append(...summary)
  d.append(sm)
  d.addEventListener("toggle", () => {
    if (d.open && d.childElementCount === 1) d.append(body())
  })
  return d
}

function itemEl(ctx: PanelCtx, it: PartItem): HTMLElement {
  return expander([h("span", "l", it.label), h("span", "t", fmtEst(it.tokens))], () => blobText(ctx, it.blob), "item")
}

function partEl(ctx: PanelCtx, p: ContextPart): HTMLElement {
  const measured = p.kind === "output"
  const summary = [
    swatch(GROUPS[groupOf(p.kind)].color),
    h("span", "k", p.kind),
    h("span", "l", p.label),
    h("span", "t", fmtEst(p.tokens, measured)),
  ]
  const items = p.items ?? []
  if (!items.length && !p.blob) {
    const leaf = h("div", "part leaf")
    leaf.append(...summary)
    return leaf
  }
  return expander(
    summary,
    () => {
      const body = h("div", "part-body")
      for (const it of items) body.append(itemEl(ctx, it))
      if (p.blob) {
        body.append(
          items.length
            ? expander(
                [h("span", "l", "full text"), h("span", "t", fmtEst(p.tokens))],
                () => blobText(ctx, p.blob),
                "item",
              )
            : blobText(ctx, p.blob),
        )
      }
      return body
    },
    "part",
  )
}

function parts(ctx: PanelCtx, list: ContextPart[]): HTMLElement {
  const el = h("div", "parts")
  if (!list.length) el.append(h("div", "empty", "none"))
  for (const p of list) el.append(partEl(ctx, p))
  return el
}

/** Tall composition bar plus its legend, which doubles as the table of numbers. */
function composition(data: BarData): HTMLElement {
  const wrap = h("div", "comp")
  const bar = h("div", "cbar")
  for (const seg of data.segs) {
    const part = h("span")
    part.style.flexGrow = String(seg.tokens)
    part.style.background = GROUPS[seg.group].color
    if (seg.group === "rest") part.className = "rest"
    bar.append(part)
  }
  bars.set(bar, data)
  const legend = h("div", "legend")
  for (const seg of data.segs) legend.append(legendRow(seg, data.total))
  wrap.append(bar, legend)
  return wrap
}

function legendRow(seg: Seg, total: number): HTMLElement {
  const row = h("div", "lg")
  const kinds = seg.kinds.map(([k]) => k).join(", ")
  const name = seg.group === "earlier" || seg.group === "rest" ? GROUPS[seg.group].label : kinds
  row.append(
    swatch(GROUPS[seg.group].color),
    h("span", "l", name),
    h("span", "t", fmtEst(seg.tokens)),
    h("span", "pc", `${((seg.tokens / total) * 100).toFixed(seg.tokens / total < 0.1 ? 1 : 0)}%`),
  )
  return row
}

export function sessionPanel(ctx: PanelCtx, id: string): HTMLElement[] {
  const view = ctx.views.get(id)
  if (!view) return []
  const { s } = view
  const turns = `${s.turns.length}${s.turnsBefore ? ` (+${s.turnsBefore} before the range)` : ""}`
  const peak = `${fmtEst(view.peak, view.peakMeasured)}${view.window ? ` / ${fmtTokens(view.window)}` : ""}`
  return [
    head(ctx, s.title || s.id, `${providerName(s.provider)} · ${s.role}`, s),
    meta([
      ["Provider", providerName(s.provider)],
      ["Role", s.role],
      ["Model", s.model],
      ["Subtitle", s.subtitle],
      [
        "Parent",
        s.parentId
          ? link(ctx, ctx.index.sessions.get(s.parentId)?.title ?? s.parentId, { kind: "session", id: s.parentId })
          : null,
      ],
      ["Cwd", s.cwd],
      ["Native id", s.nativeId],
      ["Source", s.source],
      ["Session id", s.id],
      ["Started", fmtFull(s.startedAt)],
      ["Ended", fmtFull(s.endedAt)],
      ["Turns", turns],
      ["Peak context", peak],
    ]),
    section(
      `Base context ${fmtEst(view.baseTokens)}`,
      composition({ segs: view.base, total: view.baseTokens, peak: view.baseTokens, measured: false }),
      parts(ctx, s.base),
    ),
  ]
}

function usageRows(view: SessionView, pos: number): HTMLElement {
  const t = view.turns[pos]
  const u = t.turn.usage
  const el = h("div", "usage")
  if (!u) {
    el.append(h("div", "empty", "The provider recorded no usage for this turn; numbers here are estimates."))
    return el
  }
  const rows: [string, string | null, number][] = [
    ["Fresh input", "#257de0", u.input],
    ["Cache read", "#008a17", u.cacheRead],
    ["Cache write", "#f2a600", u.cacheWrite],
    ["Output", "#ee7fac", u.output],
  ]
  for (const [label, color, n] of rows) {
    const r = h("div", "u")
    r.append(color ? swatch(color) : h("i"), h("span", "l", label), h("span", "t", fmtTokens(n)))
    el.append(r)
  }
  const total = h("div", "u total")
  total.append(
    h("i"),
    h("span", "l", "Total"),
    h("span", "t", fmtTokens(u.input + u.cacheRead + u.cacheWrite + u.output)),
  )
  const req = h("div", "u")
  req.append(h("i"), h("span", "l", "Requests"), h("span", "t", String(u.requests)))
  const peak = h("div", "u")
  peak.append(
    h("i"),
    h("span", "l", "Peak context"),
    h("span", "t", `${fmtTokens(u.peak)}${u.window ? ` / ${fmtTokens(u.window)}` : ""}`),
  )
  el.append(total, req, peak)
  return el
}

function edgeRow(ctx: PanelCtx, e: Edge, self: string, index: number | null): HTMLElement {
  const out = e.from === self && (index === null || e.fromTurn === index)
  const other = out ? e.to : e.from
  const otherTurn = out ? e.toTurn : e.fromTurn
  const title = ctx.index.sessions.get(other)?.title ?? other
  const target: Target =
    otherTurn === null ? { kind: "session", id: other } : { kind: "turn", id: other, index: otherTurn }
  const row = h("button", "erow")
  const kind = h("span", "ek", e.kind)
  kind.style.color = edgeStyle(e.kind).color
  row.append(
    kind,
    h("span", "dir", out ? "→" : "←"),
    h("span", "l", `${title}${otherTurn === null ? "" : ` · T${otherTurn + 1}`}`),
    h("span", "sub", e.subject),
  )
  row.addEventListener("click", () => ctx.go(target))
  return row
}

export function turnPanel(ctx: PanelCtx, id: string, index: number): HTMLElement[] {
  const view = ctx.views.get(id)
  const t = view?.turns.find(x => x.turn.index === index)
  if (!view || !t) return []
  const { turn } = t
  const prompt = section("Prompt")
  if (turn.from) {
    const sender = ctx.index.sessions.get(turn.from)
    const from = h("div", "from-line", "from ")
    if (sender) from.append(avatar(sender, ctx.graph.images, "from-pic") ?? providerMark(sender.provider, "from-pic"))
    from.append(link(ctx, sender?.title ?? turn.from, { kind: "session", id: turn.from }))
    if (sender) from.append(` (${sender.role})`)
    prompt.append(from)
  }
  prompt.append(h("pre", "text", turn.prompt || "(no prompt)"))

  const tools = h("div", "tools")
  if (!turn.tools.length) tools.append(h("div", "empty", "none"))
  for (const tool of turn.tools) {
    const r = h("div", "u")
    r.append(h("span", "l", tool.name), h("span", "t", `× ${tool.count}`))
    tools.append(r)
  }

  const links = h("div", "links")
  const list = ctx.index.byTurn.get(turnKey(id, index)) ?? []
  if (!list.length) links.append(h("div", "empty", "none"))
  for (const e of list) links.append(edgeRow(ctx, e, id, index))

  const added = turn.added.reduce((n, p) => n + p.tokens, 0)
  return [
    head(
      ctx,
      `T${index + 1} · ${view.s.title || id}`,
      `${fmtFull(turn.startedAt)} · ${fmtDuration(turn.startedAt, turn.endedAt)}`,
      view.s,
    ),
    prompt,
    section("Usage", usageRows(view, t.pos)),
    section(`Context at peak ${fmtEst(t.peak, t.measured)}`, composition(t)),
    section(`Added this turn ${fmtEst(added)}`, parts(ctx, turn.added)),
    section("Tools", tools),
    section("Reply", h("pre", "text", turn.reply || "(no reply)")),
    section("Links", links),
  ]
}

export function edgePanel(ctx: PanelCtx, id: string): HTMLElement[] {
  const e = ctx.edges.get(id)
  if (!e) return []
  const end = (sid: string, turn: number | null) => {
    const title = ctx.index.sessions.get(sid)?.title ?? sid
    const target: Target = turn === null ? { kind: "session", id: sid } : { kind: "turn", id: sid, index: turn }
    return link(ctx, `${title}${turn === null ? "" : ` · T${turn + 1}`}`, target)
  }
  const kind = h("span", "ek", e.kind)
  kind.style.color = edgeStyle(e.kind).color
  return [
    head(ctx, e.subject || e.kind, e.kind),
    meta([
      ["Kind", kind],
      ["From", end(e.from, e.fromTurn)],
      ["To", end(e.to, e.toTurn)],
      ["Sent", fmtFull(e.at)],
    ]),
    section("Body", blobText(ctx, e.blob)),
  ]
}
