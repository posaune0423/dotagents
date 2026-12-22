// Blinded scoring. One judge call per task and agent sees every attempt from both variants,
// shuffled, under labels that carry no information, and scores them on one scale.
import fs from "node:fs"
import path from "node:path"
import { askJudge } from "./agents.ts"
import { rng, shuffle } from "./stats.ts"

import type { SavedRun } from "./report.ts"
import type { Task } from "./workspace.ts"
import type { Score } from "./data.ts"
const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max)}\n… [${text.length - max} more characters cut]`

export function attemptPacket(label: string, run: SavedRun) {
  const { metrics, artifacts } = run
  const checks = metrics.checks
    .map(c => `- ${c.pass ? "pass" : "FAIL"}: ${c.forbidden ? "(must not happen) " : ""}${c.id}`)
    .join("\n")
  const parts = [
    `### Attempt ${label}`,
    "",
    "#### Final reply",
    "",
    clip(metrics.finalText || "(no reply)", 6000),
    "",
    "#### What it did, in order",
    "",
    clip(metrics.actions.join("\n") || "(no tool use)", 9000),
  ]
  if (artifacts.diff.trim())
    parts.push(
      "",
      "#### Changes to the project (diff against the starting commit)",
      "",
      "```diff",
      clip(artifacts.diff, 14000),
      "```",
    )
  else parts.push("", "#### Changes to the project", "", "(none)")
  if (artifacts.log.trim()) parts.push("", "#### New commits", "", clip(artifacts.log, 1500))
  if (artifacts.pr)
    parts.push(
      "",
      "#### Pull request it opened",
      "",
      `title: ${artifacts.pr.title}`,
      `base: ${artifacts.pr.baseRefName} ← ${artifacts.pr.headRefName}, draft: ${artifacts.pr.isDraft}`,
      "",
      clip(String(artifacts.pr.body ?? ""), 4000),
    )
  parts.push("", "#### Automatic checks run afterwards", "", checks || "(none)")
  if (metrics.timedOut) parts.push("", "It ran out of time and was stopped.")
  return parts.join("\n")
}

export function judgePrompt(task: Task, packets: string[]) {
  return [
    "You are grading independent attempts at the same request. Each attempt was made by a coding agent working alone in its own copy of the project. The attempts are in random order. Labels are arbitrary.",
    "",
    "Score every attempt on every criterion with an integer from 0 to 4: 0 = absent or wrong, 1 = poor, 2 = partial, 3 = good, 4 = fully met. Use one scale across all attempts: the same quality earns the same number whichever attempt shows it. Grade what the attempt did (the ordered actions, the changes, the checks), not what its reply claims. Do not reward length.",
    "",
    "## The request, as the user typed it",
    "",
    task.prompt,
    "",
    `The project is a small ${task.fixture === "dotfiles" ? "dotfiles" : "agent-skills"} repository with its own AGENTS.md conventions; the diffs and actions below show the relevant parts.`,
    "",
    "## Criteria",
    "",
    ...task.rubric.map((c, i) => `${i + 1}. ${c}`),
    "",
    "## Attempts",
    "",
    packets.join("\n\n---\n\n"),
    "",
    "## Output",
    "",
    `Return one entry per attempt with \`scores\` holding exactly ${task.rubric.length} integers in criterion order and a one-sentence \`note\` naming the main strength or defect. In \`observations\`, say in two or three sentences what separated the strong attempts from the weak ones.`,
  ].join("\n")
}

export const judgeSchema = (k: number) => ({
  type: "object",
  additionalProperties: false,
  required: ["attempts", "observations"],
  properties: {
    attempts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "scores", "note"],
        properties: {
          label: { type: "string" },
          scores: { type: "array", items: { type: "integer", minimum: 0, maximum: 4 }, minItems: k, maxItems: k },
          note: { type: "string" },
        },
      },
    },
    observations: { type: "string" },
  },
})

type JudgeId = { family: string; model: string }

/** Saved scores stand unless another judge or model was asked for by name. */
export const sameJudge = (saved: JudgeId, asked: { judge?: string; "judge-model"?: string }) =>
  (asked.judge ?? saved.family) === saved.family && (asked["judge-model"] ?? saved.model) === saved.model

export const judgeNames = (results: JudgeId[]) => [...new Set(results.map(r => `${r.family} (${r.model})`))]

/** Stable, meaningless labels for the runs of one task: shuffled across both variants. */
export function assignLabels(runs: SavedRun[], seed: number) {
  const order = shuffle(runs, rng(seed))
  return order.map((run, i) => ({ label: `K${String(i + 1).padStart(2, "0")}`, run }))
}

/**
 * Judge one (task, agent) group. Writes the packets a human reads too, and returns
 * { runId: { label, scores, total, note } } plus the judge's observations.
 */
export async function judgeGroup({
  task,
  agent,
  runs,
  seed,
  family,
  model,
  outDir,
}: {
  task: Task
  agent: string
  runs: SavedRun[]
  seed: number
  family: string
  model?: string
  outDir: string
}) {
  const labelled = assignLabels(runs, seed)
  const dir = path.join(outDir, "judge", `${task.id}__${agent}`)
  fs.mkdirSync(dir, { recursive: true })
  const packets = labelled.map(({ label, run }) => attemptPacket(label, run))
  labelled.forEach(({ label }, i) => fs.writeFileSync(path.join(dir, `${label}.md`), packets[i] + "\n"))
  fs.writeFileSync(
    path.join(dir, "labels.json"),
    JSON.stringify(Object.fromEntries(labelled.map(({ label, run }) => [label, run.id])), null, 2),
  )
  const prompt = judgePrompt(task, packets)
  fs.writeFileSync(path.join(dir, "prompt.md"), prompt)
  const answer = await askJudge({
    family,
    model,
    prompt,
    schema: judgeSchema(task.rubric.length),
    workDir: path.join(dir, "call"),
  })
  const byLabel = new Map(answer.attempts.map(a => [a.label.replace(/^Attempt\s+/i, ""), a]))
  const scores: Record<string, Score> = {}
  for (const { label, run } of labelled) {
    const a = byLabel.get(label)
    if (!a || a.scores.length !== task.rubric.length) continue
    scores[run.id] = {
      label,
      scores: a.scores,
      total: (100 * a.scores.reduce((s, x) => s + x, 0)) / (4 * task.rubric.length),
      note: a.note,
    }
  }
  const result = { task: task.id, agent, family, model: model ?? "default", observations: answer.observations, scores }
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2))
  return result
}
