// Provider logos and bot pictures for the canvas: each source decodes once into a few square bitmaps, and a
// draw picks the smallest one at least as large as the image on screen, so it stays sharp without rescaling.

const SIZES = [16, 32, 64, 128]

export type Sprite = { mips: HTMLCanvasElement[] | null }

const cache = new Map<string, Sprite>()

/** The sprite for a data URL; round clips it to a circle. onReady runs once it can be drawn. */
export function sprite(src: string, round: boolean, onReady: () => void): Sprite {
  const key = `${round ? "o" : "s"}${src}`
  const hit = cache.get(key)
  if (hit) return hit
  const sp: Sprite = { mips: null }
  cache.set(key, sp)
  const img = new Image()
  img.onload = () => {
    // object-fit: contain, as the DOM images were drawn; an SVG without a size counts as square.
    const iw = img.naturalWidth || 1
    const ih = img.naturalHeight || iw
    sp.mips = SIZES.map(size => {
      const c = document.createElement("canvas")
      c.width = c.height = size
      const g = c.getContext("2d")
      if (!g) return c
      if (round) {
        g.beginPath()
        g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
        g.clip()
      }
      const f = round ? size / Math.min(iw, ih) : size / Math.max(iw, ih)
      g.imageSmoothingQuality = "high"
      g.drawImage(img, (size - iw * f) / 2, (size - ih * f) / 2, iw * f, ih * f)
      return c
    })
    onReady()
  }
  img.src = src
  return sp
}

/** Draw at (x, y) with side size in the current transform; px is that side in device pixels. */
export function drawSprite(ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, size: number, px: number) {
  if (!sp.mips) return
  const mip = sp.mips.find(m => m.width >= px) ?? sp.mips[sp.mips.length - 1]
  ctx.drawImage(mip, x, y, size, size)
}
