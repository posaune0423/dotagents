#!/usr/bin/env bun
// Serve the board on localhost so its calendar can load any period: GET / renders, GET /graph.json collects,
// GET /blob/<key>?from=&to= returns one transcript text the panel asks for, collecting the period again on a miss.
import { parseArgs } from "node:util"
import { RANGE_OPTIONS, range, SOURCE_OPTIONS, SOURCE_USAGE, sources } from "./lib/cli"
import type { Graph } from "./lib/contract"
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

/**
 * Transcript text the board has been sent keys for. Pages get graphs without it and fetch each blob when a
 * panel opens, so a week of history loads as a graph of a few MB instead of 100+ MB. Keys are content hashes,
 * so one map serves every period; the oldest text goes first once it holds BLOB_CAP characters.
 */
const BLOB_CAP = 400_000_000
const blobs = new Map<string, string>()
let blobChars = 0

function keep(graph: Graph): Graph {
  for (const [key, text] of Object.entries(graph.blobs)) {
    if (blobs.has(key))
      blobs.delete(key) // re-insert as newest
    else blobChars += text.length
    blobs.set(key, text)
  }
  // Oldest first, but never the text of the graph being sent: its page will ask for it.
  for (const [key, text] of blobs) {
    if (blobChars <= BLOB_CAP) break
    if (key in graph.blobs) continue
    blobs.delete(key)
    blobChars -= text.length
  }
  return { ...graph, blobs: {} }
}

/** Collections in flight per period, so a page asking for many evicted blobs collects its period once. */
const refills = new Map<string, Promise<unknown>>()

/** Text for a key; on a miss, collect the page's period again (its text may have been evicted since). */
async function blobText(key: string, url: URL): Promise<string | undefined> {
  const known = blobs.get(key)
  if (known !== undefined || !url.searchParams.get("from")) return known
  const period = range({ from: url.searchParams.get("from"), to: url.searchParams.get("to") })
  const id = `${period.from.toISOString()}/${period.to.toISOString()}`
  let refill = refills.get(id)
  if (!refill) {
    refill = collect({ ...period, ...roots })
      .then(keep)
      .finally(() => refills.delete(id))
    refills.set(id, refill)
  }
  await refill
  return blobs.get(key)
}

/** Only loopback names with this port: a page that rebinds its own host name to 127.0.0.1 is refused. */
function fromLoopback(req: Request): boolean {
  const host = req.headers.get("host") ?? ""
  // Clients leave out the default port, so on port 80 a bare loopback name is this server too.
  const ports = server.port === 80 ? [":80", ""] : [`:${server.port}`]
  return ["127.0.0.1", "localhost", "[::1]"].some(name => ports.some(port => host === `${name}${port}`))
}

async function handle(req: Request): Promise<Response> {
  if (!fromLoopback(req)) return new Response("forbidden", { status: 403 })
  const url = new URL(req.url)
  if (req.method !== "GET") return new Response("not found", { status: 404 })
  if (url.pathname.startsWith("/blob/")) {
    let text: string | undefined
    try {
      text = await blobText(decodeURIComponent(url.pathname.slice("/blob/".length)), url)
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 })
    }
    return text === undefined
      ? new Response("not found", { status: 404 })
      : new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } })
  }
  if (url.pathname !== "/" && url.pathname !== "/graph.json") return new Response("not found", { status: 404 })
  let period: { from: Date; to: Date }
  try {
    period = requested(url)
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 })
  }
  try {
    const graph = await collect({ ...period, ...roots })
    if (url.pathname === "/graph.json") {
      return Response.json(url.searchParams.get("blobs") === "0" ? keep(graph) : graph)
    }
    return new Response(await renderBoard(keep(graph), { live: true }), {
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
