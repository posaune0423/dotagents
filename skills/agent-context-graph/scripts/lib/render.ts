import { readFileSync } from "node:fs"
import path from "node:path"
import type { BunPlugin } from "bun"
import type { Graph } from "./contract"

const BOARD_DIR = path.join(import.meta.dirname, "..", "board")

const CSS_TAG = '<link rel="stylesheet" href="board.css">'
const JS_TAG = '<script src="board.js"></script>'
const DATA_TAG = /<script type="application\/json" id="graph-data">[\s\S]*?<\/script>/

const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png" }

/** Image imports (provider logos) become data URLs, so the board file opens on its own. */
const inlineImages: BunPlugin = {
  name: "inline-images",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, ({ path: file }) => {
      const url = `data:${MIME[path.extname(file)]};base64,${readFileSync(file).toString("base64")}`
      return { contents: `export default ${JSON.stringify(url)}`, loader: "js" }
    })
  },
}

/** Bundle board.ts and inline it, board.css and the graph into index.html so the file opens on its own. */
export async function renderBoard(
  graph: Graph,
  { live = false, boardDir = BOARD_DIR }: { live?: boolean; boardDir?: string } = {},
): Promise<string> {
  const read = (name: string) => readFileSync(path.join(boardDir, name), "utf8")
  const html = read("index.html")
  for (const tag of [CSS_TAG, JS_TAG]) {
    if (!html.includes(tag)) throw new Error(`board/index.html must contain ${tag}`)
  }
  if (!DATA_TAG.test(html)) throw new Error("board/index.html must contain the graph-data script tag")

  const build = await Bun.build({
    entrypoints: [path.join(boardDir, "board.ts")],
    target: "browser",
    format: "iife",
    plugins: [inlineImages],
  })
  if (!build.success) throw new AggregateError(build.logs, "board.ts failed to bundle")
  const js = (await build.outputs[0].text()).replaceAll("</script", "<\\/script")

  // "<" escaped as < keeps transcript text from closing the script element.
  const json = JSON.stringify(graph).replaceAll("<", "\\u003c")
  // Function replacers: the inlined text may contain "$&" and similar patterns.
  return (
    html
      .replace(CSS_TAG, () => `<style>\n${read("board.css")}\n</style>`)
      // data-live tells the board a server (scripts/serve.ts) can collect other periods for it.
      .replace(
        DATA_TAG,
        () => `<script type="application/json" id="graph-data"${live ? ' data-live="1"' : ""}>${json}</script>`,
      )
      .replace(JS_TAG, () => `<script>\n${js}\n</script>`)
  )
}
