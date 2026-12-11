// A uniform grid over world space. Cards and edges are filed by bounding box, so a frame visits only what
// lies in view and a pointer tests only what lies under it.

export type Box = { x0: number; y0: number; x1: number; y1: number }

export const overlaps = (a: Box, b: Box) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0

const CELL = 2048 // a few cards across; an edge spans a handful of cells

export class Grid<T> {
  private cells = new Map<number, Set<T>>()
  private keys = new Map<T, number[]>()

  /** Cells as one number: 2^20 columns either side of the origin is ample for any board. */
  private span(b: Box, visit: (key: number) => void) {
    const cx0 = Math.floor(b.x0 / CELL)
    const cx1 = Math.floor(b.x1 / CELL)
    const cy0 = Math.floor(b.y0 / CELL)
    const cy1 = Math.floor(b.y1 / CELL)
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) visit(cx * 2097152 + cy)
  }

  insert(item: T, box: Box) {
    const keys: number[] = []
    this.span(box, key => {
      const set = this.cells.get(key)
      if (set) set.add(item)
      else this.cells.set(key, new Set([item]))
      keys.push(key)
    })
    this.keys.set(item, keys)
  }

  remove(item: T) {
    for (const key of this.keys.get(item) ?? []) this.cells.get(key)?.delete(item)
    this.keys.delete(item)
  }

  move(item: T, box: Box) {
    this.remove(item)
    this.insert(item, box)
  }

  /** Everything filed in a cell the box touches, each once; callers test the exact box themselves. */
  query(box: Box): Set<T> {
    const out = new Set<T>()
    // A box wider than the board visits only the cells that exist.
    const count =
      (Math.floor(box.x1 / CELL) - Math.floor(box.x0 / CELL) + 1) *
      (Math.floor(box.y1 / CELL) - Math.floor(box.y0 / CELL) + 1)
    if (count > this.cells.size) {
      for (const set of this.cells.values()) for (const item of set) out.add(item)
      return out
    }
    this.span(box, key => {
      for (const item of this.cells.get(key) ?? []) out.add(item)
    })
    return out
  }
}
