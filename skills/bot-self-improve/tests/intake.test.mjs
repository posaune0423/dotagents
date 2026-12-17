import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import process from "node:process"
import { test } from "node:test"

const cli = resolve(import.meta.dirname, "../scripts/self-improve.mjs")
const firstId = "3182f6d3-8e2f-484b-b12c-a5159747322a"
const secondId = "6a27c520-61f7-4759-819a-67c5bb77bcad"
const today = "2026-12-17"
const next = "2026-12-20"
const pattern = "jq-sort-cmp-shasum-check"
const script = "checks/verify-export.mjs"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bot-intake-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, "bin")
  const data = join(root, "items.json")
  const log = join(root, "calls.ndjson")
  const env = {
    ...process.env,
    ORCA_CLI_COMMAND: "orca",
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_ITEMS: data,
    FAKE_CALLS: log,
  }
  mkdirSync(bin)
  writeFileSync(log, "")
  writeFileSync(
    join(bin, "orca"),
    `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs")
const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_CALLS, JSON.stringify(args) + "\\n")
const at = flag => args[args.indexOf(flag) + 1]
const db = JSON.parse(readFileSync(process.env.FAKE_ITEMS))
if (at("--environment") !== "local" || !args.includes("--json")) process.exit(3)
let result
if (args[2] === "list") {
  const pages = db.bots[at("--bot")]
  if (!pages || !args.includes("--all")) process.exit(3)
  result = pages[args.includes("--cursor") ? at("--cursor") : "first"]
} else if (args[2] === "show") {
  if (db.fail === Number(args[3])) {
    console.error("TEST_SECRET in a failing Orca response")
    process.exit(4)
  }
  result = db.details[args[3]]
}
if (!result) process.exit(3)
console.log(JSON.stringify({ ok: true, result }))
`,
    { mode: 0o700 },
  )
  function createBot(id) {
    const path = join(root, id)
    mkdirSync(path)
    writeFileSync(join(path, "bot.json"), JSON.stringify({ id, members: [] }))
    return path
  }
  const first = createBot(firstId)
  const second = createBot(secondId)
  function call(home, args, code = 0) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: home, encoding: "utf8", env })
    assert.equal(result.status, code, result.stderr || result.stdout)
    return result.stdout ? JSON.parse(result.stdout) : result.stderr.trim()
  }
  return {
    first,
    second,
    call,
    seed: db => writeFileSync(data, JSON.stringify(db)),
    calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse),
  }
}

function work(botId, number, day = today, commands = [], overrides = {}) {
  const closedAt = Date.parse(day + "T10:00:00Z")
  const item = {
    uid: `private-uid-${number}`,
    number,
    owner: { botId },
    title: "TEST_SECRET export check",
    closedAt,
    lastActivityAt: closedAt,
    version: 2,
    status: "done",
    ...overrides,
  }
  const note = commands.map(command => `- \`${command}\``).join("\n")
  return {
    item,
    events: [
      {
        kind: "status",
        at: closedAt,
        actor: { kind: "bot", botId },
        data: { to: "done", note, actsFor: [{ kind: "owner" }] },
      },
    ],
  }
}

function page(botId, rows, nextCursor) {
  return { botId, items: rows.map(row => row.item), nextCursor }
}

function precheck(call, home, id, asOf = today, code = 0, extra = []) {
  return call(home, ["precheck", "--bot-id", id, "--as-of", asOf, ...extra], code)
}

test("precheck checks the home ID and the runtime's list scope before reading details", t => {
  const { first, call, seed, calls } = fixture(t)
  call(first, ["install"])
  assert.match(precheck(call, first, secondId, today, 1), /bot ID|identity/i)
  assert.deepEqual(calls(), [])
  seed({ bots: { [firstId]: { first: page(secondId, [work(secondId, 2)]) } } })
  assert.match(precheck(call, first, firstId, today, 1), /scope|identity/i)
  writeFileSync(join(first, "bot.json"), JSON.stringify({ id: firstId, members: [{}] }))
  assert.match(precheck(call, first, firstId, today, 1), /shared members/)
  assert.deepEqual(
    calls().map(args => args[2]),
    ["list"],
  )
})

test("precheck paginates, deduplicates and recovers after a partial failure without leaking or mixing bots", t => {
  const { first, second, call, seed, calls } = fixture(t)
  const one = work(firstId, 1)
  const two = work(firstId, 2)
  const other = work(secondId, 3)
  const old = work(firstId, 11, "2026-11-12")
  const open = work(firstId, 12, today, [], { status: "planned", closedAt: null })
  const shared = work(firstId, 13, today, [], { people: [{ accountId: "TEST_SECRET" }] })
  const cursor = `${one.item.lastActivityAt}:1`
  const db = {
    bots: {
      [firstId]: { first: page(firstId, [one], cursor), [cursor]: page(firstId, [one, two, old, open, shared]) },
      [secondId]: { first: page(secondId, [other]) },
    },
    details: { 1: one, 2: two, 3: other },
    fail: 2,
  }
  call(first, ["install"])
  call(second, ["install"])
  seed(db)
  const error = precheck(call, first, firstId, today, 1)
  assert.match(error, /Orca/)
  assert.doesNotMatch(error, /TEST_SECRET/)
  assert.equal(call(first, ["run", "--as-of", today]).intake.closedItems, 0)
  seed({ ...db, fail: null })
  assert.equal(precheck(call, first, firstId).closedItems, 2)
  const prior = calls().length
  assert.equal(precheck(call, first, firstId, today, 3).status, "no-op")
  assert.deepEqual(
    calls()
      .slice(prior)
      .map(args => args[2]),
    ["list", "list"],
  )
  assert.ok(calls().some(args => args.includes(cursor)))
  assert.deepEqual(
    calls()
      .filter(args => args[2] === "show")
      .map(args => args[3]),
    ["1", "2", "1", "2"],
  )
  assert.equal(precheck(call, second, secondId).closedItems, 1)
  assert.equal(call(first, ["run", "--as-of", today]).intake.unknownItems, 2)
  assert.equal(call(second, ["run", "--as-of", today]).intake.unknownItems, 1)
})

test("an unseen export-check sequence yields a proposal and the next batch compares its applied script", t => {
  const { first, second, call, seed } = fixture(t)
  const exportCheck = path => [`jq . ${path}`, "sort TEST_SECRET", "cmp scratch agreed", "shasum -c sums"]
  const one = work(firstId, 101, today, exportCheck("first.json"))
  const two = work(firstId, 102, today, exportCheck("second.json"))
  const similar = exportCheck("possibly-unrelated.json")
  const control = [
    work(secondId, 201, today, exportCheck("first.json")),
    work(secondId, 202, today, [similar[1], similar[0], ...similar.slice(2)]),
    work(secondId, 203, today, exportCheck("unconfirmed-audience.json")),
  ]
  delete control[2].events[0].data.actsFor
  const privateCommands = [...exportCheck("$(touch SHOULD_NOT_EXIST)"), "curl TEST_SECRET"]
  const unknown = work(firstId, 103, today, privateCommands)
  function seedBatch(rows) {
    const all = [...rows, ...control]
    seed({
      bots: { [firstId]: { first: page(firstId, rows) }, [secondId]: { first: page(secondId, control) } },
      details: Object.fromEntries(all.map(row => [row.item.number, row])),
    })
  }
  seedBatch([one, two, unknown])
  call(first, ["install"])
  call(second, ["install"])
  const dryIntake = precheck(call, first, firstId, today, 0, ["--dry-run"])
  assert.equal(dryIntake.status, "would-intake")
  assert.equal(call(first, ["run", "--as-of", today]).intake.closedItems, 0)
  const intake = precheck(call, first, firstId)
  const dry = call(first, ["run", "--as-of", today, "--dry-run"])
  assert.equal(dry.status, "would-propose")
  assert.equal(dry.proposals[0].id, pattern)
  assert.deepEqual(dry.proposals[0].evidence.steps, ["jq", "sort", "cmp", "shasum-check"])
  assert.equal(dry.proposals[0].nextRun.baseline.metrics.manualItems, 2)
  assert.equal(dry.intake.unknownItems, 1)
  assert.equal(existsSync(join(first, ".bot-self-improve/proposals")), false)
  assert.equal(existsSync(join(first, "SHOULD_NOT_EXIST")), false)

  precheck(call, second, secondId)
  const negative = call(second, ["run", "--as-of", today])
  assert.equal(negative.status, "no-op")
  assert.equal(negative.intake.observedItems, 2)
  assert.equal(negative.intake.unknownItems, 1)
  assert.deepEqual(negative.proposals, [])

  call(first, ["run", "--as-of", today])
  const scriptPath = join(first, script)
  mkdirSync(join(first, "checks"))
  writeFileSync(
    scriptPath,
    `import assert from "node:assert/strict"
const records = JSON.parse(process.argv[2])
assert.ok(records.every(value => typeof value === "string"))
console.log([...new Set(records)].sort().join("\\n"))
`,
  )
  const replay = records => spawnSync(process.execPath, [scriptPath, JSON.stringify(records)], { encoding: "utf8" })
  const good = replay(["pear", "apple", "pear"])
  const bad = replay(["pear", 123])
  assert.equal(good.status, 0)
  assert.equal(good.stdout, "apple\npear\n")
  assert.equal(bad.status, 1)
  const applied = call(first, ["applied", "--proposal", pattern, "--script", `node ${script}`, "--as-of", today])
  assert.equal(applied.status, "applied-recorded")

  const checkedByScript = [`node ${script} artifact.json`, "cmp scratch agreed", "shasum -c sums"]
  const otherScript = ["node checks/other.mjs artifact.json", ...checkedByScript.slice(1)]
  seedBatch([
    work(firstId, 105, next, checkedByScript),
    work(firstId, 106, next, checkedByScript),
    work(firstId, 107, next, otherScript),
    one,
    two,
    unknown,
  ])
  const fresh = precheck(call, first, firstId, next)
  const comparison = call(first, ["run", "--as-of", next])
  assert.equal(comparison.comparisons[0].status, "review-comparison")
  assert.equal(comparison.comparisons[0].before.metrics.manualItems, 2)
  assert.equal(comparison.comparisons[0].after.metrics.manualItems, 0)
  assert.equal(comparison.comparisons[0].after.metrics.scriptItems, 2)
  assert.equal(comparison.comparisons[0].after.metrics.comparableItems, 2)
  assert.equal(comparison.comparisons[0].after.metrics.unknownItems, 1)
  const unchanged = precheck(call, first, firstId, next, 3)
  assert.equal(unchanged.status, "no-op")
  const trace = {
    dryIntake,
    intake,
    draft: dry.proposals[0],
    negative,
    appliedFixture: { validInputExit: good.status, invalidInputExit: bad.status },
    applied,
    fresh,
    comparisons: comparison.comparisons,
    unchanged: { ...unchanged, exitCode: 3 },
  }
  assert.doesNotMatch(JSON.stringify(trace), /TEST_SECRET|private-uid|verify-export|artifact\.json|3182f6d3/)
  if (process.env.BOT_SELF_IMPROVE_DEMO === "1") process.stdout.write(JSON.stringify(trace, null, 2) + "\n")
})
