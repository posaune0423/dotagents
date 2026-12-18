import { SQLiteError } from "bun:sqlite"
import { lstatSync, readdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import process from "node:process"
import { isDeepStrictEqual } from "node:util"
import { doctor } from "./doctor.ts"
import { inspectGroup, intake, readIntake, type IntakeState } from "./intake.ts"
import {
  commandChanges,
  patternBaseline,
  proposalPattern,
  readAppliedChange,
  scriptInvocation,
  validDay,
  type AppliedChange,
  type CandidateGroup,
  type CandidateSummary,
  type CommandChange,
  type Manifest,
  type SyntheticMetrics,
  type Window,
} from "./model.ts"
import { reviewPatterns } from "./patterns.ts"
import { proseGroups } from "./prose.ts"
import { evidence, review, reviewWindow } from "./review.ts"
import { CliError, errorCode, invalidEvidence, isArray, localDirectory, object, publish, readJson } from "./runtime.ts"

const skill = realpathSync(join(import.meta.dirname, ".."))
const usage = `Usage:
  bun run --no-env-file self-improve.ts install [--bot-home DIR] [--dry-run]
  bun run --no-env-file self-improve.ts doctor
  bun run --no-env-file self-improve.ts precheck --bot-id ID [--as-of YYYY-MM-DD] [--dry-run]
  bun run --no-env-file self-improve.ts inspect --group ID [--as-of YYYY-MM-DD]
  bun run --no-env-file self-improve.ts decide --group ID (--abstain REASON | --kind script|skill --refs REF,REF --summary TEXT --change TEXT --verify TEXT)
  bun run --no-env-file self-improve.ts applied --proposal ID (--script INVOCATION | --synthetic-cases N --before-pass N --after-pass N) [--as-of YYYY-MM-DD]
  bun run --no-env-file self-improve.ts record [--bot-home DIR] --item N --closed YYYY-MM-DD --links VALUE --proof VALUE
  bun run --no-env-file self-improve.ts run [--bot-home DIR] [--as-of YYYY-MM-DD] [--dry-run]
  bun run --no-env-file self-improve.ts rollback [--bot-home DIR] [--dry-run]
Without --bot-home use the current directory. See the skill for evidence values.`

function botHome(path: string): { home: string; manifest: Manifest } {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new CliError("Expected a real bot home.")
  const home = realpathSync(path)
  for (let parent = home; ; parent = dirname(parent)) {
    if (lstatSync(join(parent, ".git"), { throwIfNoEntry: false })) {
      throw new CliError("Bot evidence must be outside a Git worktree.")
    }
    if (dirname(parent) === parent) break
  }
  const { id, members } = object(readJson(join(home, "bot.json"), "Expected Orca bot.json in the bot home."))
  if (typeof id !== "string" || !id) throw new CliError("Expected a bot ID in bot.json.")
  return { home, manifest: { id, memberCount: isArray(members) ? members.length : null } }
}

function optIn(command: "install" | "rollback", dryRun: boolean, store: string, entry: string, installed: boolean) {
  if (command === "install") {
    if (installed) return { status: "already-installed" }
    if (dryRun) return { status: "would-install" }
    localDirectory(store, true)
    try {
      symlinkSync(skill, entry)
    } catch (error) {
      if (errorCode(error) !== "EEXIST" || readlinkSync(entry) !== skill) throw error
      return { status: "already-installed" }
    }
    return { status: "installed" }
  }
  if (!installed) return { status: "already-rolled-back" }
  if (dryRun) return { status: "would-roll-back" }
  try {
    unlinkSync(entry)
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error
  }
  return { status: "rolled-back" }
}

function record(store: string, values: Values) {
  const row = evidence(values)
  const dir = join(store, "evidence")
  localDirectory(dir, true)
  const path = join(dir, `${row.item}.json`)
  if (publish(path, row)) return { status: "recorded" }
  const prior = evidence(readJson(path, "Invalid evidence file."))
  if (!isDeepStrictEqual(prior, row)) {
    throw new CliError("This item already has different evidence. Review the local record before correcting it.")
  }
  return { status: "already-recorded" }
}

function appliedChanges(store: string): AppliedChange[] {
  const dir = join(store, "applied")
  if (!localDirectory(dir)) return []
  return readdirSync(dir)
    .filter(name => /^[a-z0-9-]+\.json$/.test(name))
    .sort()
    .map(name => readAppliedChange(readJson(join(dir, name), "Invalid applied change.")))
}

function appliedProposal(store: string, id: string) {
  for (const source of ["proposals", "decisions"]) {
    const dir = join(store, source)
    const path = join(dir, `${id}.json`)
    if (!localDirectory(dir) || !lstatSync(path, { throwIfNoEntry: false })) continue
    const proposal = object(readJson(path, "Invalid saved proposal."))
    if ((source === "proposals" && proposal.id === id) || (source === "decisions" && proposal.outcome === "proposal")) {
      return proposal
    }
  }
  throw new CliError("Use a saved proposal ID from run or decide.")
}

const syntheticFlags = ["synthetic-cases", "before-pass", "after-pass"] as const

function syntheticMetrics(values: Values): SyntheticMetrics {
  const counts = syntheticFlags.map(flag => values[flag])
  const [cases, beforePassed, afterPassed] = counts.map(Number)
  if (
    values.script !== undefined ||
    !counts.every(count => /^(0|[1-9]\d{0,5})$/.test(count ?? "")) ||
    cases < 2 ||
    beforePassed > cases ||
    afterPassed > cases
  ) {
    throw new CliError(
      "Provide paired synthetic pass counts within the number of cases (at least two cases), without a script.",
    )
  }
  return { cases, beforePassed, afterPassed }
}

function markApplied(store: string, values: Values, window: Window) {
  const id = values.proposal
  if (!id || !proposalPattern.test(id)) throw new CliError("Use a saved proposal ID from run or decide.")
  const proposal = appliedProposal(store, id)
  const baseline = object(proposal.nextRun).baseline
  const steps = object(proposal.evidence).steps
  if (baseline) {
    const through = object(object(baseline).window).through
    if (!validDay(through)) invalidEvidence()
    if (window.through < through) throw new CliError("Use an application date on or after the baseline.")
  }
  const common = { id, appliedOn: window.through }
  let change: AppliedChange
  if (isArray(steps)) {
    const script = values.script
    const comparable = object(object(baseline).metrics).comparableItems
    if (typeof comparable !== "number" || comparable < 2 || !scriptInvocation(script)) {
      throw new CliError(
        "A command-based proposal needs a baseline and a node or bash script invocation without arguments.",
      )
    }
    if (syntheticFlags.some(flag => values[flag] !== undefined)) {
      throw new CliError("Use the script invocation alone for a command-based proposal.")
    }
    change = readAppliedChange({
      ...common,
      script,
      steps,
      checks: steps.slice(-2),
      baseline: patternBaseline(baseline),
    })
  } else {
    change = { ...common, synthetic: syntheticMetrics(values) }
  }
  const dir = join(store, "applied")
  localDirectory(dir, true)
  const path = join(dir, `${id}.json`)
  if (publish(path, change)) return { status: "applied-recorded" }
  const prior = object(readJson(path, "Invalid applied change."))
  const expectation = object(change)
  if (
    prior.id !== id ||
    prior.script !== expectation.script ||
    !isDeepStrictEqual(prior.synthetic, expectation.synthetic)
  ) {
    throw new CliError("This proposal has a different applied change.")
  }
  return { status: "already-applied" }
}

function unsavedProposals<T extends { id: string }>(store: string, proposals: T[]): T[] {
  const dir = join(store, "proposals")
  localDirectory(dir)
  return proposals.filter(proposal => {
    const stat = lstatSync(join(dir, `${proposal.id}.json`), { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new CliError("Expected a regular proposal file.")
    return !stat
  })
}

function reviewDecisions(store: string, groups: CandidateGroup[]) {
  const dir = join(store, "decisions")
  const counts = { proposals: 0, abstentions: 0 }
  const candidateGroups: CandidateSummary[] = []
  const recorded = localDirectory(dir)
  for (const { summary } of groups) {
    const path = join(dir, `${summary.id}.json`)
    if (!recorded || !lstatSync(path, { throwIfNoEntry: false })) {
      candidateGroups.push(summary)
      continue
    }
    const decision = object(readJson(path, "Invalid review decision."))
    if (decision.outcome === "proposal") counts.proposals++
    else if (decision.outcome === "abstention") counts.abstentions++
    else throw new CliError("Invalid review outcome.")
  }
  return { counts, candidateGroups }
}

function decide(store: string, group: CandidateGroup, values: Values) {
  const reasons = ["different-goals", "insufficient-evidence", "already-covered"]
  let decision:
    | { outcome: "abstention"; reason: string }
    | { outcome: "proposal"; kind: "script" | "skill"; refs: string[]; summary: string; change: string; verify: string }
  if (values.abstain !== undefined) {
    if (
      !reasons.includes(values.abstain) ||
      (["kind", "refs", "summary", "change", "verify"] as const).some(key => values[key])
    ) {
      throw new CliError("Choose one reason: different-goals, insufficient-evidence, or already-covered.")
    }
    decision = { outcome: "abstention", reason: values.abstain }
  } else {
    const refs = [...new Set(values.refs?.split(","))].sort()
    if (refs.length < 2 || refs.some(ref => !group.summary.refs.includes(ref))) {
      throw new CliError("A proposal needs at least two distinct refs from this candidate group.")
    }
    const { kind, summary, change, verify } = values
    if ((kind !== "script" && kind !== "skill") || !reviewText(summary) || !reviewText(change) || !reviewText(verify)) {
      throw new CliError("Use a script or skill proposal with a bounded summary, change, and verification.")
    }
    decision = { outcome: "proposal", kind, refs, summary, change, verify }
  }
  const dir = join(store, "decisions")
  localDirectory(dir, true)
  const path = join(dir, `${group.summary.id}.json`)
  const saved = publish(path, decision)
  if (!saved && !isDeepStrictEqual(readJson(path, "Invalid review decision."), decision)) {
    throw new CliError("This group already has a different decision.")
  }
  return {
    status: saved ? "decision-recorded" : "already-decided",
    group: group.summary.id,
    outcome: decision.outcome,
    ...("reason" in decision ? { reason: decision.reason } : {}),
  }
}

function reviewText(text: string | undefined): text is string {
  return Boolean(text?.trim()) && text !== undefined && text.length <= 400
}

function intakeSummary(
  store: string,
  window: Window,
  applied: CommandChange[],
  dryRun: boolean,
  { previous, rows, itemsRead }: IntakeState,
) {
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

function run(store: string, botId: string, window: Window, dryRun: boolean) {
  const dir = join(store, "evidence")
  const records = localDirectory(dir)
    ? readdirSync(dir)
        .sort()
        .filter(name => /^[1-9]\d{0,11}\.json$/.test(name))
        .map(name => {
          const row = evidence(readJson(join(dir, name), "Invalid evidence file."))
          if (`${row.item}.json` !== name) throw new CliError("Evidence item and filename disagree.")
          return row
        })
    : []
  const { metrics, proposals } = review(records, window)
  const rows = readIntake(store, botId, window)
  const applied = appliedChanges(store)
  const work = reviewPatterns(rows, window, commandChanges(applied))
  const syntheticComparisons = applied
    .filter(change => "synthetic" in change)
    .filter(change => change.appliedOn <= window.through)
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

const flags = {
  install: ["bot-home", "dry-run"],
  rollback: ["bot-home", "dry-run"],
  record: ["bot-home", "item", "closed", "links", "proof"],
  precheck: ["bot-home", "bot-id", "as-of", "dry-run"],
  inspect: ["group", "as-of"],
  decide: ["group", "as-of", "abstain", "kind", "refs", "summary", "change", "verify"],
  applied: ["bot-home", "proposal", "script", ...syntheticFlags, "as-of"],
  run: ["bot-home", "as-of", "dry-run"],
} as const

type Command = keyof typeof flags
type Flag = (typeof flags)[Command][number]
type Values = Partial<Record<Exclude<Flag, "dry-run">, string>>

function isCommand(value: string): value is Command {
  return Object.hasOwn(flags, value)
}

function parseOptions(command: Command, args: string[]) {
  const values: Values = {}
  let dryRun = false
  const allowed: readonly Flag[] = flags[command]
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]
    if (!argument.startsWith("--")) throw new CliError(usage)
    const equals = argument.indexOf("=")
    const name = argument.slice(2, equals === -1 ? undefined : equals)
    const flag = allowed.find(option => option === name)
    if (!flag) throw new CliError(usage)
    if (flag === "dry-run") {
      if (equals !== -1) throw new CliError(usage)
      dryRun = true
    } else if (equals !== -1) {
      values[flag] = argument.slice(equals + 1)
    } else {
      const value = args[++index]
      if (value === undefined || (value.startsWith("-") && value !== "-" && !/^-(?:\d+|\d*\.\d+)$/.test(value))) {
        throw new CliError(usage)
      }
      values[flag] = value
    }
  }
  return { values, dryRun }
}

async function main([command, ...args]: string[]) {
  if (!command || command === "--help" || command === "-h") {
    console.log(usage)
    return
  }
  if (command === "doctor" && !args.length) {
    const result = await doctor()
    if (result.status !== "ready") process.exitCode = 1
    return result
  }
  if (!isCommand(command)) throw new CliError(usage)
  const { values, dryRun } = parseOptions(command, args)
  const { home, manifest } = botHome(resolve(values["bot-home"] ?? "."))
  const store = join(home, ".bot-self-improve")
  const entry = join(store, "skill")
  const stat = localDirectory(store) ? lstatSync(entry, { throwIfNoEntry: false }) : undefined
  const installed = Boolean(stat?.isSymbolicLink() && readlinkSync(entry) === skill)
  if (stat && !installed) throw new CliError("The skill entry belongs to a different install. Review it locally.")
  if (command === "install" || command === "rollback") return optIn(command, dryRun, store, entry, installed)
  if (!installed && !(command === "precheck" && dryRun)) {
    throw new CliError("This bot has not opted in. Run install for its home.")
  }
  if (command === "record") return record(store, values)
  const window = reviewWindow(values["as-of"] ?? new Date().toISOString().slice(0, 10))
  if (command === "precheck") {
    const applied = commandChanges(appliedChanges(store))
    const result = await intake({
      store,
      manifest,
      requestedId: values["bot-id"],
      window,
      applied,
      dryRun,
      summarize: state => intakeSummary(store, window, applied, dryRun, state),
    })
    process.exitCode = result.exitCode
    return result
  }
  if (command === "inspect" || command === "decide") {
    const group = proseGroups(readIntake(store, manifest.id, window)).find(group => group.summary.id === values.group)
    if (!group) throw new CliError("No current candidate group with that ID in this bot home.")
    if (command === "inspect") return { group: group.summary.id, items: await inspectGroup(manifest, group) }
    return decide(store, group, values)
  }
  if (command === "applied") return markApplied(store, values, window)
  return run(store, manifest.id, window, dryRun)
}

try {
  const result = await main(process.argv.slice(2))
  if (result) console.log(JSON.stringify(result, null, 2))
} catch (error) {
  const code = errorCode(error)
  console.error(
    error instanceof CliError
      ? error.message
      : error instanceof SQLiteError
        ? "Local operation failed (ERR_SQLITE_ERROR)."
        : code && /^[A-Z][A-Z0-9_]+$/.test(code)
          ? `Local operation failed (${code}).`
          : "Invalid local evidence or CLI response.",
  )
  process.exitCode = 1
}
