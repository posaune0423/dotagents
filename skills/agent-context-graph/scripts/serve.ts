#!/usr/bin/env bun
// Serve the board on localhost so its calendar can load any period: GET / renders, GET /graph.json collects.
import { parseArgs } from "node:util"
import { RANGE_OPTIONS, range, SOURCE_OPTIONS, SOURCE_USAGE, sources } from "./lib/cli"
import { collect } from "./lib/graph"
import { renderBoard } from "./lib/render"

const USAGE = `Usage: bun scripts/serve.ts [--from <time>] [--to <time>] [--last <N>m|h|d] [--port <n>] [--open]

Serves the board at http://127.0.0.1:<port>/ (default 4823; 0 picks a free port). The range flags set the
first view; the calendar then asks the server for other periods. Only this machine can connect.

${SOURCE_USAGE}`

const { values: args } = parseArgs({
  options: {
    ...RANGE_OPTIONS,
    ...SOURCE_OPTIONS,
    port: { type: "string", default: "4823" },
    open: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
})

if (args.help) {
  console.log(USAGE)
  process.exit(0)
}

const roots = sources(args)
// The first view's range, so a bad flag fails now rather than on the first request.
try {
  range(args)
} catch (err) {
  console.error(`${(err as Error).message}\n\n${USAGE}`)
  process.exit(2)
}

/** A query range wins; without one, the flags given at start (re-read so "the last 24 hours" stays current). */
function requested(url: URL) {
  const from = url.searchParams.get("from")
  const to = url.searchParams.get("to")
  return from || to ? range({ from, to }) : range(args)
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url)
  if (req.method !== "GET" || (url.pathname !== "/" && url.pathname !== "/graph.json")) {
    return new Response("not found", { status: 404 })
  }
  let period: { from: Date; to: Date }
  try {
    period = requested(url)
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 })
  }
  try {
    const graph = await collect({ ...period, ...roots })
    if (url.pathname === "/graph.json") return Response.json(graph)
    return new Response(await renderBoard(graph, { live: true }), {
      headers: { "content-type": "text/html; charset=utf-8" },
    })
  } catch (err) {
    console.error(err)
    return Response.json({ error: (err as Error).message }, { status: 500 })
  }
}

const serve = (port: number) => Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 120, fetch: handle })
let server: ReturnType<typeof serve>
try {
  server = serve(Number(args.port))
} catch {
  server = serve(0) // the port is taken: let the system pick one
}

console.log(`board     ${server.url.href}`)
if (args.open) Bun.spawn([process.platform === "darwin" ? "open" : "xdg-open", server.url.href])
