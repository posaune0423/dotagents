import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"
import { doctor } from "./doctor.mjs"
import { intake, readIntake } from "./intake.mjs"
import { reviewPatterns, scriptInvocation } from "./patterns.mjs"
import { evidence, review, reviewWindow } from "./review.mjs"

const skill = realpathSync(join(import.meta.dirname, ".."))
const usage = `Usage:
  node self-improve.mjs install [--bot-home DIR] [--dry-run]
  node self-improve.mjs doctor
  node self-improve.mjs precheck --bot-id ID [--as-of YYYY-MM-DD] [--dry-run]
  node self-improve.mjs applied --proposal ID --script "node path.mjs" [--as-of YYYY-MM-DD]
  node self-improve.mjs record [--bot-home DIR] --item N --closed YYYY-MM-DD --links VALUE --proof VALUE
  node self-improve.mjs run [--bot-home DIR] [--as-of YYYY-MM-DD] [--dry-run]
  node self-improve.mjs rollback [--bot-home DIR] [--dry-run]
Without --bot-home use the current directory. See the skill for evidence values.`

function readJson(path, error) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 64 * 1024) throw new Error()
    return JSON.parse(readFileSync(fd, "utf8"))
  } catch {
    throw new Error(error)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function localDirectory(path, create = false) {
  if (create) {
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
  }
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error("Expected a real directory owned by the current user with mode 0700.")
  }
  return true
}

function botHome(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Expected a real bot home.")
  const home = realpathSync(path)
  for (let parent = home; ; parent = dirname(parent)) {
    if (lstatSync(join(parent, ".git"), { throwIfNoEntry: false })) {
      throw new Error("Bot evidence must be outside a Git worktree.")
    }
    if (dirname(parent) === parent) break
  }
  const manifest = readJson(join(home, "bot.json"), "Expected Orca bot.json in the bot home.")
  if (typeof manifest?.id !== "string" || !manifest.id) throw new Error("Expected a bot ID in bot.json.")
  return { home, manifest }
}

function publish(path, value) {
  const temp = mkdtempSync(join(dirname(path), ".pending-"))
  const staged = join(temp, "record.json")
  try {
    writeFileSync(staged, JSON.stringify(value) + "\n", { mode: 0o600 })
    linkSync(staged, path)
    return true
  } catch (error) {
    if (error.code === "EEXIST") return false
    throw error
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function optIn(command, dryRun, store, entry, installed) {
  if (command === "install") {
    if (installed) return { status: "already-installed" }
    if (dryRun) return { status: "would-install" }
    localDirectory(store, true)
    try {
      symlinkSync(skill, entry)
    } catch (error) {
      if (error.code !== "EEXIST" || readlinkSync(entry) !== skill) throw error
      return { status: "already-installed" }
    }
    return { status: "installed" }
  }
  if (!installed) return { status: "already-rolled-back" }
  if (dryRun) return { status: "would-roll-back" }
  try {
    unlinkSync(entry)
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  return { status: "rolled-back" }
}

function record(store, values) {
  const row = evidence(values)
  const dir = join(store, "evidence")
  localDirectory(dir, true)
  const path = join(dir, `${row.item}.json`)
  if (publish(path, row)) return { status: "recorded" }
  const prior = evidence(readJson(path, "Invalid evidence file."))
  if (JSON.stringify(prior) !== JSON.stringify(row)) {
    throw new Error("This item already has different evidence. Review the local record before correcting it.")
  }
  return { status: "already-recorded" }
}

function appliedChanges(store) {
  const dir = join(store, "applied")
  if (!localDirectory(dir)) return []
  return readdirSync(dir)
    .filter(name => /^[a-z0-9-]+\.json$/.test(name))
    .sort()
    .map(name => readJson(join(dir, name), "Invalid applied change."))
}

function markApplied(store, values, window) {
  const id = values.proposal
  if (!/^[a-z0-9-]{1,128}$/.test(id ?? "") || !scriptInvocation(values.script)) {
    throw new Error("Use a saved proposal ID and a node or bash script invocation without arguments.")
  }
  const proposals = join(store, "proposals")
  localDirectory(proposals)
  const proposal = readJson(
    join(proposals, `${id}.json`),
    "Save the draft with run before recording an applied change.",
  )
  const baseline = proposal.nextRun?.baseline
  const steps = proposal.evidence?.steps
  if (proposal.id !== id || !Array.isArray(steps) || !(baseline?.metrics?.comparableItems >= 2)) {
    throw new Error("This proposal has no recorded workflow baseline.")
  }
  if (window.through < baseline.window.through) throw new Error("Use an application date on or after the baseline.")
  const dir = join(store, "applied")
  localDirectory(dir, true)
  const path = join(dir, `${id}.json`)
  const change = { id, script: values.script, steps, checks: steps.slice(-2), appliedOn: window.through, baseline }
  if (publish(path, change)) return { status: "applied-recorded" }
  const prior = readJson(path, "Invalid applied change.")
  if (prior.id !== id || prior.script !== change.script)
    throw new Error("This proposal has a different applied change.")
  return { status: "already-applied" }
}

function run(store, botId, window, dryRun) {
  const dir = join(store, "evidence")
  const records = localDirectory(dir)
    ? readdirSync(dir)
        .filter(name => /^[1-9]\d{0,11}\.json$/.test(name))
        .map(name => {
          const row = evidence(readJson(join(dir, name), "Invalid evidence file."))
          if (`${row.item}.json` !== name) throw new Error("Evidence item and filename disagree.")
          return row
        })
    : []
  const { metrics, proposals } = review(records, window)
  const work = reviewPatterns(readIntake(store, botId, window), window, appliedChanges(store))
  const out = join(store, "proposals")
  localDirectory(out)
  const pending = [...proposals, ...work.proposals].filter(proposal => {
    const stat = lstatSync(join(out, `${proposal.id}.json`), { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new Error("Expected a regular proposal file.")
    return !stat
  })
  const emitted = dryRun
    ? pending
    : pending.filter(proposal => {
        localDirectory(out, true)
        return publish(join(out, `${proposal.id}.json`), proposal)
      })
  return {
    status: emitted.length ? (dryRun ? "would-propose" : "proposed") : "no-op",
    window,
    metrics,
    intake: work.intake,
    comparisons: work.comparisons,
    proposals: emitted,
  }
}

function main([command, ...args]) {
  if (!command || command === "--help" || command === "-h") {
    console.log(usage)
    return
  }
  if (command === "doctor" && !args.length) {
    const result = doctor()
    if (result.status !== "ready") process.exitCode = 1
    return result
  }
  const flags = {
    install: ["bot-home", "dry-run"],
    rollback: ["bot-home", "dry-run"],
    record: ["bot-home", "item", "closed", "links", "proof"],
    precheck: ["bot-home", "bot-id", "as-of", "dry-run"],
    applied: ["bot-home", "proposal", "script", "as-of"],
    run: ["bot-home", "as-of", "dry-run"],
  }
  if (!Object.hasOwn(flags, command)) throw new Error(usage)
  const options = Object.fromEntries(
    flags[command].map(flag => [flag, { type: flag === "dry-run" ? "boolean" : "string" }]),
  )
  let values
  try {
    ;({ values } = parseArgs({ args, options }))
  } catch {
    throw new Error(usage)
  }
  const { home, manifest } = botHome(resolve(values["bot-home"] ?? "."))
  const store = join(home, ".bot-self-improve")
  const entry = join(store, "skill")
  const stat = localDirectory(store) ? lstatSync(entry, { throwIfNoEntry: false }) : undefined
  const installed = stat?.isSymbolicLink() && readlinkSync(entry) === skill
  if (stat && !installed) throw new Error("The skill entry belongs to a different install. Review it locally.")
  if (command === "install" || command === "rollback") return optIn(command, values["dry-run"], store, entry, installed)
  if (!installed) throw new Error("This bot has not opted in. Run install for its home.")
  if (command === "record") return record(store, values)
  const window = reviewWindow(values["as-of"] ?? new Date().toISOString().slice(0, 10))
  if (command === "precheck") {
    const result = intake(store, manifest, values["bot-id"], window, appliedChanges(store), values["dry-run"])
    if (result.status === "no-op") process.exitCode = 3
    return result
  }
  if (command === "applied") return markApplied(store, values, window)
  return run(store, manifest.id, window, values["dry-run"])
}

try {
  const result = main(process.argv.slice(2))
  if (result) console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.code ? `Local operation failed (${error.code}).` : error.message)
  process.exitCode = 1
}
