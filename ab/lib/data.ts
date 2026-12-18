import { array, boolean, nullable, number, optional, record, shape, string } from "./json.ts"
import type { Guarded } from "./json.ts"

export const taskData = shape({ fixture: string, prompt: string, rubric: array(string) })
export const pullRequest = shape({
  title: string,
  baseRefName: optional(string),
  headRefName: optional(string),
  isDraft: optional(boolean),
  body: optional(string),
})
export const artifactData = shape({ diff: string, log: string, pr: nullable(pullRequest) })
const variant = shape({ spec: string, describe: string, hash: string })
export const manifestData = shape({
  agents: array(string),
  tasks: array(string),
  seed: number,
  createdAt: string,
  variants: shape({ A: variant, B: variant }),
  models: record(nullable(string)),
  effort: record(nullable(string)),
  n: number,
  concurrency: number,
  load: optional(nullable(string)),
})
const measurement = optional(nullable(number))
export const metricData = shape({
  valid: boolean,
  pass: boolean,
  error: optional(nullable(string)),
  wallMs: number,
  checks: array(shape({ id: string, pass: boolean, forbidden: boolean })),
  costUsd: measurement,
  turns: measurement,
  inputTokens: measurement,
  outputTokens: measurement,
  toolCalls: number,
  toolErrors: number,
  failedCheckRuns: number,
  revertedEdits: number,
  skills: array(string),
  finalText: string,
  actions: array(string),
  instructionsLoaded: optional(nullable(array(string))),
  timedOut: optional(boolean),
})
export const judgeAnswer = shape({
  attempts: array(shape({ label: string, scores: array(number), note: string })),
  observations: string,
})
export const scoreData = shape({ label: string, scores: array(number), total: number, note: string })
export type Score = Guarded<typeof scoreData>
export const judgeData = shape({
  task: string,
  agent: string,
  family: string,
  model: string,
  observations: string,
  scores: record(scoreData),
})
