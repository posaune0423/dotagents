import type { CommandChange, IntakeRow, Window } from "./model.ts"
import { scriptInvocation } from "./model.ts"

const preparation = new Set(["jq", "sort", "uniq", "cut", "tr", "head", "tail", "wc", "rg", "find", "stat"])
const verification = new Set(["cmp", "diff", "test", "shasum-check", "sha256sum-check"])
export function observedSteps(note: unknown, applied: CommandChange[]) {
  if (typeof note !== "string" || note.length > 8192 || note.includes("```")) return null
  const commands = [...note.matchAll(/`([^`\n]+)`/g)].map(match => match[1].trim())
  if (commands.length < 3 || commands.length > 8) return null
  const steps = commands.map(command => {
    if (/[$();|&<>\\]/.test(command) || [...command].some(character => character.charCodeAt(0) < 32)) return null
    const [name, arg, path] = command.split(/ +/, 3)
    if (name === "node" || name === "bash") {
      return arg && scriptInvocation(`${name} ${arg}`) ? `${name} ${arg}` : null
    }
    if (["shasum", "sha256sum"].includes(name) && arg === "-c" && path) return `${name}-check`
    if ((preparation.has(name) || verification.has(name)) && arg) return name
    return null
  })
  const checks = steps.slice(-2)
  if (
    new Set(checks).size !== 2 ||
    !checks.every(step => step !== null) ||
    !checks.every(step => verification.has(step))
  )
    return null
  if (steps.every(step => step !== null) && steps.slice(0, -2).every(step => preparation.has(step))) return steps
  const changes = applied.filter(
    change => steps.length === 3 && steps[0] === change.script && sameShape(checks, change.checks),
  )
  return changes.length === 1 ? [`script:${changes[0].id}`, ...checks] : null
}

function sameShape(left: readonly (string | null)[], right: readonly string[]) {
  return left.length === right.length && left.every((step, index) => step === right[index])
}

function patternMetrics(rows: IntakeRow[], shape: string[], id: string) {
  const manualItems = rows.filter(row => row.steps && sameShape(row.steps, shape)).length
  const scriptItems = rows.filter(row => row.steps?.[0] === `script:${id}`).length
  return {
    closedItems: rows.length,
    unknownItems: rows.filter(row => row.steps === null).length,
    comparableItems: manualItems + scriptItems,
    manualItems,
    scriptItems,
  }
}

export function reviewPatterns(rows: IntakeRow[], window: Window, applied: CommandChange[]) {
  const intake = {
    closedItems: rows.length,
    observedItems: rows.filter(row => row.steps !== null).length,
    unknownItems: rows.filter(row => row.steps === null).length,
  }
  const groups = new Map<string, { steps: string[]; count: number }>()
  for (const { steps } of rows) {
    if (!steps || !preparation.has(steps[0])) continue
    const key = steps.join("-")
    const group = groups.get(key)
    if (group) group.count++
    else groups.set(key, { steps, count: 1 })
  }
  const proposals = [...groups].flatMap(([id, { steps, count }]) => {
    if (count < 2) return []
    return [
      {
        id,
        kind: "script",
        evidence: { steps, matchingItems: count, ...intake },
        edit: "Factor the shared preparation into one local script. If an existing script covers it, draft a skill step that calls it.",
        verify:
          "Review whether the tasks share the same goal and inputs. Replay normal and failing synthetic cases and require both original checks.",
        nextRun: {
          baseline: { window, metrics: patternMetrics(rows, steps, id) },
          measure: "Compare manual and approved script use on subsequent closed items that show the same checks.",
        },
      },
    ]
  })
  const comparisons = applied.map(change => {
    const before = change.baseline
    const afterRows = rows.filter(row => row.closed > change.appliedOn)
    const after = patternMetrics(afterRows, change.steps, change.id)
    const enough = after.comparableItems >= 2
    const beforeRate = before.metrics.manualItems / before.metrics.comparableItems
    const afterRate = enough ? after.manualItems / after.comparableItems : null
    return {
      proposal: change.id,
      status: enough ? "review-comparison" : "insufficient-observations",
      before,
      after: { sinceExclusive: change.appliedOn, within: window, metrics: after },
      manualShareDeltaPercentagePoints: afterRate === null ? null : 100 * (afterRate - beforeRate),
    }
  })
  return { intake, proposals, comparisons }
}
