import { integer, invalidEvidence, object, strings } from "./runtime.ts"

export const dayMs = 86_400_000
export const itemPattern = /^[1-9]\d{0,11}(?![\s\S])/
export const eventPattern = /^e[1-9]\d{0,14}(?![\s\S])/
export const proposalPattern = /^[a-z0-9-]{1,128}(?![\s\S])/
const keyPattern = /^[a-f0-9]{64}(?![\s\S])/
const shapePattern = /^[1-3]:(?:list|multiline|paragraph)(?![\s\S])/
const stepPattern =
  /^(?:jq|sort|uniq|cut|tr|head|tail|wc|rg|find|stat|cmp|diff|test|shasum-check|sha256sum-check|script:[a-z0-9-]{1,128})(?![\s\S])/

export function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?![\s\S])/.test(value) || value.startsWith("0000")) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

export function itemNumber(value: unknown): value is number {
  return integer(value) && value > 0 && value < 1e12
}

export function closedAt(value: unknown): value is number {
  return integer(value) && value > 0 && value <= 8.64e15
}

export function scriptInvocation(value: unknown): value is string {
  const script = /^(?:node [\w./-]+\.(?:mjs|cjs|js)|bash [\w./-]+\.sh)(?![\s\S])/
  return typeof value === "string" && value.length <= 240 && script.test(value)
}

export interface Manifest {
  id: string
  memberCount: number | null
}

export interface Window {
  since: string
  through: string
  days: 30
  timezone: "UTC"
}

interface PatternMetrics {
  closedItems: number
  unknownItems: number
  comparableItems: number
  manualItems: number
  scriptItems: number
}

interface PatternBaseline {
  window: Window
  metrics: PatternMetrics
}

export interface ProseEvidence {
  shape: string
  events: string[]
}

export interface ItemRevision {
  number: number
  version: number
  closedAt: number
  chat: { kind?: string }
}

interface IntakeBase {
  key: string
  version: number
  closed: string
  approved: string
  steps: string[] | null
}

export interface ProseRow extends IntakeBase, ItemRevision {
  steps: null
  prose: ProseEvidence
}

export type IntakeRow = ProseRow | (IntakeBase & { prose: null })

export interface CandidateSummary {
  id: string
  itemCount: number
  refs: string[]
}

export interface CandidateGroup {
  summary: CandidateSummary
  rows: ProseRow[]
}

export interface CommandChange {
  id: string
  appliedOn: string
  script: string
  steps: string[]
  checks: string[]
  baseline: PatternBaseline
}

export interface SyntheticMetrics {
  cases: number
  beforePassed: number
  afterPassed: number
}

export interface SyntheticChange {
  id: string
  appliedOn: string
  synthetic: SyntheticMetrics
}

export type AppliedChange = CommandChange | SyntheticChange
export const commandChanges = (changes: AppliedChange[]) => changes.filter(change => "script" in change)

function isCount(value: unknown): value is number {
  return integer(value) && value >= 0
}

function stepsList(value: unknown): value is string[] {
  return strings(value) && value.length >= 3 && value.length <= 8 && value.every(step => stepPattern.test(step))
}

export function readIntakeRow(value: unknown): IntakeRow {
  const { key, version, closed, approved, steps, prose, number, closedAt: timestamp, chat } = object(value)
  if (
    typeof key !== "string" ||
    !keyPattern.test(key) ||
    !integer(version) ||
    !validDay(closed) ||
    typeof approved !== "string" ||
    (approved !== "" && approved.split(",").some(id => !proposalPattern.test(id))) ||
    (steps !== null && !stepsList(steps))
  )
    invalidEvidence()
  const base = { key, version, closed, approved, steps }
  if (prose === null || prose === undefined) return { ...base, prose: null }
  const { shape, events } = object(prose)
  if (
    steps !== null ||
    typeof shape !== "string" ||
    !shapePattern.test(shape) ||
    !strings(events) ||
    events.length < 1 ||
    events.length > 2 ||
    events.some(event => !eventPattern.test(event)) ||
    !itemNumber(number) ||
    !closedAt(timestamp)
  )
    invalidEvidence()
  const { kind } = object(chat)
  return {
    ...base,
    steps: null,
    prose: { shape, events },
    number,
    closedAt: timestamp,
    chat: typeof kind === "string" ? { kind } : {},
  }
}

export function patternBaseline(value: unknown): PatternBaseline {
  const data = object(value)
  const { since, through, days, timezone } = object(data.window)
  const { closedItems, unknownItems, comparableItems, manualItems, scriptItems } = object(data.metrics)
  if (
    !validDay(since) ||
    !validDay(through) ||
    days !== 30 ||
    timezone !== "UTC" ||
    since > through ||
    !isCount(closedItems) ||
    !isCount(unknownItems) ||
    !isCount(comparableItems) ||
    comparableItems < 2 ||
    !isCount(manualItems) ||
    !isCount(scriptItems) ||
    manualItems + scriptItems !== comparableItems
  )
    invalidEvidence()
  return {
    window: { since, through, days, timezone },
    metrics: { closedItems, unknownItems, comparableItems, manualItems, scriptItems },
  }
}

export function readAppliedChange(value: unknown): AppliedChange {
  const { id, appliedOn, script, steps, checks, baseline, synthetic } = object(value)
  if (typeof id !== "string" || !proposalPattern.test(id) || !validDay(appliedOn)) invalidEvidence()
  if (synthetic !== undefined) {
    const { cases, beforePassed, afterPassed } = object(synthetic)
    if (
      !isCount(cases) ||
      cases < 2 ||
      !isCount(beforePassed) ||
      beforePassed > cases ||
      !isCount(afterPassed) ||
      afterPassed > cases
    )
      invalidEvidence()
    return { id, appliedOn, synthetic: { cases, beforePassed, afterPassed } }
  }
  if (
    !scriptInvocation(script) ||
    !stepsList(steps) ||
    !strings(checks) ||
    checks.length !== 2 ||
    checks[0] !== steps.at(-2) ||
    checks[1] !== steps.at(-1)
  )
    invalidEvidence()
  return { id, appliedOn, script, steps, checks, baseline: patternBaseline(baseline) }
}
