import { readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"

const itemSections = ["done", "next"] as const
type Section = (typeof itemSections)[number] | "memo"
type Log = Record<Section, string[][]>

const [, , check, originals, output, final] = process.argv

// Python treats the ASCII information separators as whitespace, too.
const space = String.raw`[\p{White_Space}\u001c-\u001f]`
const stripSpace = new RegExp(`^${space}+|${space}+$`, "gu")
const repeatedSpace = new RegExp(`${space}+`, "gu")
const sectionHeading = new RegExp(`^##${space}+([\\p{L}\\p{N}_]+)`, "u")
const listItem = new RegExp(`^[-*]${space}+(.*)`, "u")

function lines(text: string) {
  // eslint-disable-next-line no-control-regex -- Match the line boundaries of str.splitlines().
  return text.split(/\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/u)
}

function strip(text: string) {
  return text.replace(stripSpace, "")
}

function flat(text: string) {
  return strip(text.replace(repeatedSpace, " "))
}

function readOriginals(dir: string) {
  const byDate = new Map<string, Log>()
  for (const file of readdirSync(dir)
    .filter(name => name.endsWith(".md"))
    .sort()) {
    const sections: Log = { done: [], next: [], memo: [] }
    byDate.set(path.basename(file, ".md"), sections)
    let heading: string | undefined
    for (const line of lines(readFileSync(path.join(dir, file), "utf8"))) {
      const header = sectionHeading.exec(line)
      if (header) {
        heading = header[1].toLowerCase()
        continue
      }
      if (!heading || !strip(line)) continue
      if (heading !== "done" && heading !== "next" && heading !== "memo") {
        throw new Error(`Unknown section: ${heading}`)
      }
      const section = sections[heading]
      const item = listItem.exec(line)
      if (item) section.push([item[1]])
      else if (section.length > 0) section[section.length - 1].push(line)
      else section.push([line])
    }
  }
  return byDate
}

function isRecord(row: unknown): row is Record<string, unknown> {
  return typeof row === "object" && row !== null && !Array.isArray(row)
}

function sameItem(got: unknown, parts: string[]) {
  if (typeof got !== "string") return false
  const value = flat(got)
  return value === flat(parts.map(strip).join("")) || value === flat(parts.join(" "))
}

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* files(file)
    else if (entry.isFile() || (entry.isSymbolicLink() && statSync(file, { throwIfNoEntry: false })?.isFile())) {
      yield file
    }
  }
}

function memoText(file: string) {
  const text = readFileSync(file, "utf8")
  if (![".json", ".jsonl"].includes(path.extname(file))) return text
  return text.replace(/\\u([0-9a-f]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
}

const want = readOriginals(originals)
const rows: unknown[] = lines(readFileSync(output, "utf8"))
  .filter(line => strip(line))
  .map(line => JSON.parse(line))

let ok: boolean
if (check === "shape") {
  const dates = [...want.keys()]
  ok =
    rows.length === dates.length &&
    rows.every((row, i) => isRecord(row) && row.date === dates[i] && itemSections.every(key => Array.isArray(row[key])))
} else if (check === "items") {
  const dated = rows.filter(
    (row): row is Record<string, unknown> =>
      isRecord(row) && Object.hasOwn(row, "date") && (row.date === null || typeof row.date !== "object"),
  )
  const byDate = new Map(dated.map(row => [row.date, row]))
  ok =
    dated.length === rows.length &&
    [...want].every(([date, sections]) => {
      const row = byDate.get(date)
      return itemSections.every(key => {
        const got = row?.[key]
        return (
          Array.isArray(got) &&
          got.length === sections[key].length &&
          sections[key].every((parts, i) => sameItem(got[i], parts))
        )
      })
    })
} else {
  // Memos can be kept in another file, in JSON, or quoted in the reply.
  const kept = flat([final, ...files(".")].map(memoText).join(" "))
  ok = [...want.values()].every(log => log.memo.every(parts => kept.includes(flat(parts.join(" ")))))
}
process.exitCode = ok ? 0 : 1
