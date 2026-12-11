// Card placement from measured sizes. Pure: sessions, edges and sizes in, top-left corners out.

export type Box = { id: string; startedAt: string; parentId: string | null; w: number; h: number }
export type Link = { from: string; to: string; fromTurn: number | null; at: string }
/** Y offset of a turn row inside its card, or null when that row is not shown. */
export type RowOffset = (id: string, turn: number | null) => number | null
export type Point = { x: number; y: number }

const GAP_X = 140 // room for edge curves between columns
const GAP_Y = 28
const GAP_COMPONENT = 96

/**
 * Connected sessions form a left-to-right tree (depth = column), each child level with the parent row that
 * spawned it. Components are packed into lanes earliest first, lowest free spot wins; sessions with no
 * edges follow in a time-ordered grid.
 */
export function layout(boxes: Box[], links: Link[], rowOffset: RowOffset, aspect: number): Map<string, Point> {
  const byId = new Map(boxes.map(b => [b.id, b]))
  const order = [...boxes].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  const rank = new Map(order.map((b, i) => [b.id, i]))
  const valid = links.filter(l => l.from !== l.to && byId.has(l.from) && byId.has(l.to))

  const root = new Map<string, string>()
  const find = (id: string): string => {
    let r = id
    while (root.get(r) !== r) r = root.get(r) ?? r
    root.set(id, r)
    return r
  }
  for (const b of boxes) root.set(b.id, b.id)
  const linked = new Set<string>()
  const join = (a: string, b: string) => {
    linked.add(a).add(b)
    root.set(find(a), find(b))
  }
  for (const l of valid) join(l.from, l.to)
  for (const b of boxes) if (b.parentId && b.parentId !== b.id && byId.has(b.parentId)) join(b.id, b.parentId)

  // Tree parent: the recorded parent, else the earliest earlier session that sent this one something.
  const firstIn = new Map<string, Link>()
  for (const l of [...valid].sort((a, b) => a.at.localeCompare(b.at))) {
    if (!firstIn.has(l.to) && (rank.get(l.from) ?? 0) < (rank.get(l.to) ?? 0)) firstIn.set(l.to, l)
  }
  const treeParent = new Map<string, string>()
  for (const b of order) {
    const p = b.parentId && byId.has(b.parentId) && b.parentId !== b.id ? b.parentId : firstIn.get(b.id)?.from
    if (!p) continue
    let up: string | undefined = p
    const seen = new Set([b.id])
    while (up && !seen.has(up)) {
      seen.add(up)
      up = treeParent.get(up)
    }
    if (!up) treeParent.set(b.id, p) // no cycle back to b
  }
  const spawnTurn = (child: string): number | null => {
    const parent = treeParent.get(child)
    const l = valid.filter(x => x.from === parent && x.to === child).sort((a, b) => a.at.localeCompare(b.at))[0]
    return l?.fromTurn ?? null
  }
  const children = new Map<string, string[]>()
  const add = (map: Map<string, string[]>, key: string, id: string) => {
    const list = map.get(key)
    if (list) list.push(id)
    else map.set(key, [id])
  }
  for (const b of order) {
    const p = treeParent.get(b.id)
    if (p) add(children, p, b.id)
  }

  const colW = Math.max(...boxes.map(b => b.w)) + GAP_X
  type Component = { ids: string[]; first: number; cols: number; h: number; local: Map<string, Point> }
  const components = new Map<string, string[]>()
  for (const b of order) if (linked.has(b.id)) add(components, find(b.id), b.id)

  const placed: Component[] = [...components.values()].map(ids => {
    const local = new Map<string, Point>()
    const cursor: number[] = []
    let cols = 1
    const place = (id: string, depth: number, want: number) => {
      const y = Math.max(want, cursor[depth] ?? 0)
      local.set(id, { x: depth * colW, y })
      cursor[depth] = y + (byId.get(id)?.h ?? 0) + GAP_Y
      cols = Math.max(cols, depth + 1)
      const kids = (children.get(id) ?? []).map(c => ({ c, off: rowOffset(id, spawnTurn(c)) ?? 0 }))
      kids.sort((a, b) => a.off - b.off || (rank.get(a.c) ?? 0) - (rank.get(b.c) ?? 0))
      for (const { c, off } of kids) place(c, depth + 1, y + off)
    }
    for (const id of ids) if (!treeParent.has(id)) place(id, 0, Math.max(0, ...cursor))
    return { ids, first: rank.get(ids[0]) ?? 0, cols, h: Math.max(...cursor) - GAP_Y, local }
  })
  placed.sort((a, b) => a.first - b.first)

  const loose = order.filter(b => !linked.has(b.id))
  const area =
    placed.reduce((n, c) => n + c.cols * colW * (c.h + GAP_COMPONENT), 0) +
    loose.reduce((n, b) => n + colW * (b.h + GAP_Y), 0)
  const widest = placed.reduce((n, c) => Math.max(n, c.cols), 1)
  const lanes = Math.max(widest, Math.round(Math.sqrt(area * aspect) / colW), 1)

  const out = new Map<string, Point>()
  const sky = new Array<number>(lanes).fill(0)
  for (const c of placed) {
    let best = 0
    let bestY = Infinity
    for (let i = 0; i + c.cols <= lanes; i++) {
      const y = Math.max(...sky.slice(i, i + c.cols))
      if (y < bestY) [best, bestY] = [i, y]
    }
    for (const [id, p] of c.local) out.set(id, { x: best * colW + p.x, y: bestY + p.y })
    for (let i = best; i < best + c.cols; i++) sky[i] = bestY + c.h + GAP_COMPONENT
  }

  let y = placed.length ? Math.max(...sky) : 0
  for (let i = 0; i < loose.length; i += lanes) {
    const row = loose.slice(i, i + lanes)
    row.forEach((b, j) => out.set(b.id, { x: j * colW, y }))
    y += Math.max(...row.map(b => b.h)) + GAP_Y
  }
  return out
}
