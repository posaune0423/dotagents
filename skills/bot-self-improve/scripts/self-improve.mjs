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
import { inspectGroup, intake, readIntake } from "./intake.mjs"
import { reviewPatterns, scriptInvocation } from "./patterns.mjs"
import { proseGroups } from "./prose.mjs"
import { evidence, review, reviewWindow } from "./review.mjs"

const skill = realpathSync(join(import.meta.dirname, ".."))
const usage = `Usage:
  node self-improve.mjs install [--bot-home DIR] [--dry-run]
  node self-improve.mjs doctor
  node self-improve.mjs precheck --bot-id ID [--as-of YYYY-MM-DD] [--dry-run]
  node self-improve.mjs inspect --group ID [--as-of YYYY-MM-DD]
  node self-improve.mjs decide --group ID (--abstain REASON | --kind script|skill --refs REF,REF --summary TEXT --change TEXT --verify TEXT)
  node self-improve.mjs applied --proposal ID (--script "node path.mjs" | --synthetic-cases N --before-pass N --after-pass N) [--as-of YYYY-MM-DD]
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

function appliedProposal(store, id) {
  for (const source of ["proposals", "decisions"]) {
    const dir = join(store, source)
    const path = join(dir, `${id}.json`)
    if (!localDirectory(dir) || !lstatSync(path, { throwIfNoEntry: false })) continue
    const proposal = readJson(path, "Invalid saved proposal.")
    if ((source === "proposals" && proposal.id === id) || (source === "decisions" && proposal.outcome === "proposal")) {
      return proposal
    }
  }
  throw new Error("Use a saved proposal ID from run or decide.")
}

function syntheticMetrics(values) {
  const counts = [values["synthetic-cases"], values["before-pass"], values["after-pass"]]
  const [cases, beforePassed, afterPassed] = counts.map(Number)
  if (
    values.script !== undefined ||
    !counts.every(count => /^(0|[1-9]\d{0,5})$/.test(count ?? "")) ||
    cases < 2 ||
    beforePassed > cases ||
    afterPassed > cases
  ) {
    throw new Error(
      "Provide paired synthetic pass counts within the number of cases (at least two cases), without a script.",
    )
  }
  return { cases, beforePassed, afterPassed }
}

function markApplied(store, values, window) {
  const id = values.proposal
  if (!/^[a-z0-9-]{1,128}$/.test(id ?? "")) throw new Error("Use a saved proposal ID from run or decide.")
  const proposal = appliedProposal(store, id)
  const baseline = proposal.nextRun?.baseline
  const steps = proposal.evidence?.steps
  if (baseline && window.through < baseline.window.through) {
    throw new Error("Use an application date on or after the baseline.")
  }
  const change = { id, appliedOn: window.through }
  if (Array.isArray(steps)) {
    if (!(baseline?.metrics?.comparableItems >= 2) || !scriptInvocation(values.script)) {
      throw new Error(
        "A command-based proposal needs a baseline and a node or bash script invocation without arguments.",
      )
    }
    if (["synthetic-cases", "before-pass", "after-pass"].some(flag => values[flag] !== undefined)) {
      throw new Error("Use the script invocation alone for a command-based proposal.")
    }
    Object.assign(change, { script: values.script, steps, checks: steps.slice(-2), baseline })
  } else {
    change.synthetic = syntheticMetrics(values)
  }
  const dir = join(store, "applied")
  localDirectory(dir, true)
  const path = join(dir, `${id}.json`)
  if (publish(path, change)) return { status: "applied-recorded" }
  const prior = readJson(path, "Invalid applied change.")
  if (
    prior.id !== id ||
    prior.script !== change.script ||
    JSON.stringify(prior.synthetic) !== JSON.stringify(change.synthetic)
  ) {
    throw new Error("This proposal has a different applied change.")
  }
  return { status: "already-applied" }
}

function unsavedProposals(store, proposals) {
  const dir = join(store, "proposals")
  localDirectory(dir)
  return proposals.filter(proposal => {
    const stat = lstatSync(join(dir, `${proposal.id}.json`), { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new Error("Expected a regular proposal file.")
    return !stat
  })
}

function reviewDecisions(store, groups) {
  const dir = join(store, "decisions")
  const counts = { proposals: 0, abstentions: 0 }
  const candidateGroups = []
  const recorded = localDirectory(dir)
  for (const { summary } of groups) {
    const path = join(dir, `${summary.id}.json`)
    if (!recorded || !lstatSync(path, { throwIfNoEntry: false })) {
      candidateGroups.push(summary)
      continue
    }
    const decision = readJson(path, "Invalid review decision.")
    if (decision.outcome === "proposal") counts.proposals++
    else if (decision.outcome === "abstention") counts.abstentions++
    else throw new Error("Invalid review outcome.")
  }
  return { counts, candidateGroups }
}

function decide(store, group, values) {
  const reasons = ["different-goals", "insufficient-evidence", "already-covered"]
  let decision
  if (values.abstain !== undefined) {
    if (!reasons.includes(values.abstain) || ["kind", "refs", "summary", "change", "verify"].some(key => values[key])) {
      throw new Error("Choose one reason: different-goals, insufficient-evidence, or already-covered.")
    }
    decision = { outcome: "abstention", reason: values.abstain }
  } else {
    const refs = [...new Set(values.refs?.split(","))].sort()
    if (refs.length < 2 || refs.some(ref => !group.summary.refs.includes(ref))) {
      throw new Error("A proposal needs at least two distinct refs from this candidate group.")
    }
    const { kind, summary, change, verify } = values
    if (
      !["script", "skill"].includes(kind) ||
      ![summary, change, verify].every(text => text?.trim() && text.length <= 400)
    ) {
      throw new Error("Use a script or skill proposal with a bounded summary, change, and verification.")
    }
    decision = { outcome: "proposal", kind, refs, summary, change, verify }
  }
  const dir = join(store, "decisions")
  localDirectory(dir, true)
  const path = join(dir, `${group.summary.id}.json`)
  const saved = publish(path, decision)
  if (!saved && JSON.stringify(readJson(path, "Invalid review decision.")) !== JSON.stringify(decision)) {
    throw new Error("This group already has a different decision.")
  }
  return {
    status: saved ? "decision-recorded" : "already-decided",
    group: group.summary.id,
    outcome: decision.outcome,
    ...(decision.reason ? { reason: decision.reason } : {}),
  }
}

function intakeSummary(store, window, applied, dryRun, { previous, rows, itemsRead }) {
  const groups = proseGroups(rows)
  const oldGroups = new Set(proseGroups(previous).map(group => group.summary.id))
  const decisions = reviewDecisions(store, groups)
  const prior = reviewPatterns(
    previous.filter(row => row.closed >= window.since && row.closed <= window.through),
    window,
    applied,
  )
  const current = reviewPatterns(rows, window, applied)
  const drafts = unsavedProposals(store, current.proposals)
  const oldMatches = new Map(prior.proposals.map(draft => [draft.id, draft.evidence.matchingItems]))
  const oldComparisons = new Map(prior.comparisons.map(comparison => [comparison.proposal, comparison.after.metrics]))
  const actionable =
    decisions.candidateGroups.some(group => !oldGroups.has(group.id)) ||
    drafts.some(draft => draft.evidence.matchingItems !== oldMatches.get(draft.id)) ||
    current.comparisons.some(comparison => {
      const priorMetrics = oldComparisons.get(comparison.proposal)
      const { manualItems, scriptItems } = comparison.after.metrics
      return (
        comparison.status === "review-comparison" &&
        (manualItems !== priorMetrics?.manualItems || scriptItems !== priorMetrics?.scriptItems)
      )
    })
  const exitCode = actionable ? 0 : 3
  return {
    status: actionable ? (dryRun ? "would-intake" : "ready") : "no-op",
    itemsRead,
    ...current.intake,
    candidateGroupCount: groups.length,
    candidateGroups: groups.map(group => group.summary),
    commandDrafts: drafts.length,
    ...decisions.counts,
    exitCode,
  }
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
  const rows = readIntake(store, botId, window)
  const applied = appliedChanges(store)
  const work = reviewPatterns(
    rows,
    window,
    applied.filter(change => !change.synthetic),
  )
  const syntheticComparisons = applied
    .filter(change => change.synthetic && change.appliedOn <= window.through)
    .map(({ id, appliedOn, synthetic }) => ({
      proposal: id,
      status: "review-synthetic-comparison",
      appliedOn,
      ...synthetic,
    }))
  const decisions = reviewDecisions(store, proseGroups(rows))
  const out = join(store, "proposals")
  const pending = unsavedProposals(store, [...proposals, ...work.proposals])
  const emitted = dryRun
    ? pending
    : pending.filter(proposal => {
        localDirectory(out, true)
        return publish(join(out, `${proposal.id}.json`), proposal)
      })
  return {
    status: emitted.length
      ? dryRun
        ? "would-propose"
        : "proposed"
      : decisions.candidateGroups.length
        ? "review-needed"
        : "no-op",
    window,
    metrics,
    intake: work.intake,
    comparisons: [...work.comparisons, ...syntheticComparisons],
    proposals: emitted,
    candidateGroups: decisions.candidateGroups,
    reviewDecisions: decisions.counts,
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
    inspect: ["group", "as-of"],
    decide: ["group", "as-of", "abstain", "kind", "refs", "summary", "change", "verify"],
    applied: ["bot-home", "proposal", "script", "synthetic-cases", "before-pass", "after-pass", "as-of"],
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
  if (!installed && !(command === "precheck" && values["dry-run"])) {
    throw new Error("This bot has not opted in. Run install for its home.")
  }
  if (command === "record") return record(store, values)
  const window = reviewWindow(values["as-of"] ?? new Date().toISOString().slice(0, 10))
  if (command === "precheck") {
    const applied = appliedChanges(store).filter(change => !change.synthetic)
    const dryRun = values["dry-run"]
    const result = intake(store, manifest, values["bot-id"], window, applied, dryRun, state =>
      intakeSummary(store, window, applied, dryRun, state),
    )
    process.exitCode = result.exitCode
    return result
  }
  if (command === "inspect" || command === "decide") {
    const group = proseGroups(readIntake(store, manifest.id, window)).find(group => group.summary.id === values.group)
    if (!group) throw new Error("No current candidate group with that ID in this bot home.")
    if (command === "inspect") return { group: group.summary.id, items: inspectGroup(manifest, group) }
    return decide(store, group, values)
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
