import { appendFileSync, readFileSync } from "node:fs"
import { object, parseJson } from "../scripts/runtime.ts"

const args = process.argv.slice(2)
const { FAKE_CALLS, FAKE_ITEMS, FAKE_CALLER_BOT } = process.env
if (!FAKE_CALLS || !FAKE_ITEMS || !FAKE_CALLER_BOT) process.exit(3)

appendFileSync(FAKE_CALLS, JSON.stringify(args) + "\n")
function value(flag: string) {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}
const db = object(parseJson(readFileSync(FAKE_ITEMS, "utf8")))
if (args[0] !== "bot" || args[1] !== "item" || value("--environment") !== "local" || !args.includes("--json")) {
  process.exit(3)
}

let result: unknown
if (args[2] === "list") {
  const bot = value("--bot") ?? (args.includes("--here") ? FAKE_CALLER_BOT : undefined)
  if (!args.includes("--all") || !bot) process.exit(3)
  result = object(object(db.bots)[bot])[value("--cursor") ?? "first"]
} else if (args[2] === "show") {
  if (db.fail === Number(args[3])) {
    console.error("TEST_SECRET in a failing Orca response")
    process.exit(1)
  }
  result = object(db.details)[args[3]]
}
if (!result) process.exit(3)
console.log(JSON.stringify({ ok: true, result }))
