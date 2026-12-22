// Render results as Markdown. Reads only what the runner wrote to the results directory.
import fs from "node:fs"
import path from "node:path"
import { compare, fisherP, median, summarize } from "./stats.ts"
import { judgeNames } from "./judge.ts"

import { objectFields, checked, type Guard, type Guarded } from "./json.ts"
import { manifestData, metricData, artifactData, judgeData, type Score } from "./data.ts"
function readData<T>(file: string, guard: Guard<T>) {
  return checked(JSON.parse(fs.readFileSync(file, "utf8")), guard, file)
}
function readArtifacts(file: string) {
  if (!fs.existsSync(file)) return { diff: "", log: "", pr: null }
  const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
  const { diff, log } = checked(raw, artifactData, file)
  const pr = objectFields(raw).pr
  return { diff, log, pr: pr ? objectFields(pr) : null }
}
export type Results = ReturnType<typeof loadResults>
export type SavedRun = Results["runs"][number]
const UNVERIFIED = "未検証"

export function loadResults(outDir: string) {
  const manifest = readData(path.join(outDir, "manifest.json"), manifestData)
  const runs = []
  const runsDir = path.join(outDir, "runs")
  for (const id of fs.existsSync(runsDir) ? fs.readdirSync(runsDir).sort() : []) {
    const file = path.join(runsDir, id, "metrics.json")
    if (!fs.existsSync(file)) continue
    const [task, agent, slot] = id.split("__")
    const artifactsFile = path.join(runsDir, id, "artifacts.json")
    runs.push({
      id,
      task,
      agent,
      variant: slot[0],
      index: Number(slot.slice(1)),
      metrics: readData(file, metricData),
      artifacts: readArtifacts(artifactsFile),
    })
  }
  const judge: Record<string, Guarded<typeof judgeData>> = {}
  const judgeDir = path.join(outDir, "judge")
  for (const group of fs.existsSync(judgeDir) ? fs.readdirSync(judgeDir).sort() : []) {
    const file = path.join(judgeDir, group, "result.json")
    if (fs.existsSync(file)) judge[group] = readData(file, judgeData)
  }
  const notesFile = path.join(outDir, "notes.md")
  return { manifest, runs, judge, notes: fs.existsSync(notesFile) ? fs.readFileSync(notesFile, "utf8").trim() : null }
}

const fmt = (x: number | null | undefined, digits = 1) =>
  x === null || x === undefined || Number.isNaN(x)
    ? "–"
    : Math.abs(x) >= 1000
      ? Math.round(x).toLocaleString("en-US")
      : x.toFixed(digits)
const spread = (s: ReturnType<typeof summarize>, digits: number) =>
  s.n === 0
    ? UNVERIFIED
    : s.n === 1
      ? fmt(s.mean, digits)
      : `${fmt(s.mean, digits)} (${fmt(s.min, digits)}–${fmt(s.max, digits)})`

const METRICS = [
  { key: "judge", label: "judge score /100", digits: 0, better: "higher" },
  { key: "costUsd", label: "cost $", digits: 2, better: "lower" },
  { key: "inputTokens", label: "input tokens (incl. cache)", digits: 0, better: "lower" },
  { key: "outputTokens", label: "output tokens", digits: 0, better: "lower" },
  { key: "turns", label: "turns", digits: 1, better: "lower" },
  { key: "toolCalls", label: "tool calls", digits: 1, better: "lower" },
  { key: "wallS", label: "wall time s", digits: 0, better: "lower" },
  { key: "checkRuns", label: "check runs", digits: 1, better: "lower" },
  { key: "fullCheckRuns", label: "full-suite runs", digits: 1, better: null },
  { key: "uncheckedHandoff", label: "edited, no full check after", digits: 2, better: "lower" },
  { key: "failedCheckRuns", label: "failing check runs", digits: 1, better: "lower" },
  { key: "revertedEdits", label: "reverted edits", digits: 1, better: "lower" },
  { key: "toolErrors", label: "tool errors", digits: 1, better: "lower" },
  { key: "skillCount", label: "skills used", digits: 1, better: null },
] as const

function value(run: SavedRun, key: (typeof METRICS)[number]["key"], scores: Record<string, Score>) {
  if (key === "judge") return scores[run.id]?.total ?? null
  if (key === "wallS") return run.metrics.wallMs / 1000
  if (key === "skillCount") return run.metrics.skills.length
  return run.metrics[key]
}

const table = (head: string[], rows: string[][]) =>
  [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map(r => `| ${r.join(" | ")} |`),
  ].join("\n")

export function analyze({ manifest, runs, judge }: Results) {
  const scores: Record<string, Score> = Object.fromEntries(Object.values(judge).flatMap(j => Object.entries(j.scores)))
  const valid = runs.filter(r => r.metrics.valid)
  const groups = []
  for (const agent of manifest.agents) {
    for (const task of manifest.tasks) {
      const of = (v: string) => valid.filter(r => r.agent === agent && r.task === task && r.variant === v)
      const A = of("A")
      const B = of("B")
      if (!A.length && !B.length) continue
      const metrics = Object.fromEntries(
        METRICS.map(
          m =>
            [
              m.key,
              compare(
                A.map(r => value(r, m.key, scores)).filter(x => x !== null && x !== undefined),
                B.map(r => value(r, m.key, scores)).filter(x => x !== null && x !== undefined),
              ),
            ] as const,
        ),
      )
      const passA = A.filter(r => r.metrics.pass).length
      const passB = B.filter(r => r.metrics.pass).length
      groups.push({
        agent,
        task,
        A,
        B,
        metrics,
        pass: {
          A: passA,
          nA: A.length,
          B: passB,
          nB: B.length,
          p: A.length && B.length ? fisherP(passA, A.length, passB, B.length) : null,
        },
      })
    }
  }
  return { scores, valid, groups }
}

export function renderReport(results: Results) {
  const { manifest, runs, judge, notes } = results
  const { scores, valid, groups } = analyze(results)
  const same = manifest.variants.A.hash === manifest.variants.B.hash
  const out: string[] = []
  const push = (...lines: string[]) => out.push(...lines)
  const invalid = runs.filter(r => !r.metrics.valid)
  const totalCost = runs.reduce((s, r) => s + (r.metrics.costUsd ?? 0), 0)
  const costKnown = runs.every(r => r.metrics.costUsd !== null)

  push(`# A/B report: ${manifest.variants.A.describe} vs ${manifest.variants.B.describe}`, "")
  push(
    `- Date: ${manifest.createdAt}. Agents: ${manifest.agents.map(a => `${a} (${manifest.models[a] ?? "default model"}${manifest.effort[a] ? `, effort ${manifest.effort[a]}` : ""})`).join(", ")}.`,
  )
  push(`- A = \`${manifest.variants.A.spec}\` → ${manifest.variants.A.describe}, tree ${manifest.variants.A.hash}`)
  push(`- B = \`${manifest.variants.B.spec}\` → ${manifest.variants.B.describe}, tree ${manifest.variants.B.hash}`)
  if (same)
    push("- **A and B are the same tree.** Every difference below is run-to-run noise; this report is the noise floor.")
  push(
    `- ${manifest.tasks.length} tasks × ${manifest.n} runs per variant. ${valid.length} of ${runs.length} runs valid${invalid.length ? ` (${invalid.length} excluded, listed at the end)` : ""}.`,
  )
  push(
    `- Agent spend: $${totalCost.toFixed(2)}${costKnown ? "" : ` (Claude runs only; Codex cost ${UNVERIFIED})`}. Judge spend: ${UNVERIFIED} (the judge CLI reports no cost).`,
  )
  push(
    `- Machine load at start: ${manifest.load ?? UNVERIFIED}. Order alternated A/B per task and round; concurrency ${manifest.concurrency}.`,
    "",
  )

  // Headline
  push("## Verdict", "")
  const cells = groups.flatMap(g => METRICS.map(m => ({ g, m, c: g.metrics[m.key] }))).filter(x => x.c.A.n && x.c.B.n)
  const beyond = cells.filter(x => x.c.exceeds)
  const passTotals = groups.reduce(
    (s, g) => ({ A: s.A + g.pass.A, nA: s.nA + g.pass.nA, B: s.B + g.pass.B, nB: s.nB + g.pass.nB }),
    { A: 0, nA: 0, B: 0, nB: 0 },
  )
  const passP =
    passTotals.nA && passTotals.nB ? fisherP(passTotals.A, passTotals.nA, passTotals.B, passTotals.nB) : null
  push(
    `- Deterministic checks: A ${passTotals.A}/${passTotals.nA} runs passed, B ${passTotals.B}/${passTotals.nB} (Fisher exact p = ${fmt(passP, 2)}).`,
  )
  const overall = METRICS.map(m => {
    const pairs = groups.map(g => g.metrics[m.key]).filter(c => c.A.n && c.B.n)
    return {
      m,
      pairs,
      A: pairs.length ? pairs.reduce((s, c) => s + (c.A.mean ?? 0), 0) / pairs.length : null,
      B: pairs.length ? pairs.reduce((s, c) => s + (c.B.mean ?? 0), 0) / pairs.length : null,
      up: pairs.filter(c => c.exceeds && (c.delta ?? 0) > 0).length,
      down: pairs.filter(c => c.exceeds && (c.delta ?? 0) < 0).length,
    }
  })
  push(
    `- ${beyond.length} of ${cells.length} task × metric cells differ beyond run-to-run spread (ranges do not overlap).${same ? " With A = B these are false alarms: expect about this many from noise alone at this N." : ""}`,
  )
  push(
    "",
    table(
      ["metric", "A (mean of task means)", "B", "Δ B−A", "tasks where B is beyond spread ↑ / ↓"],
      overall.map(o => [
        o.m.label,
        o.pairs.length ? fmt(o.A, o.m.digits) : UNVERIFIED,
        o.pairs.length ? fmt(o.B, o.m.digits) : UNVERIFIED,
        o.A !== null && o.B !== null ? fmt(o.B - o.A, o.m.digits) : "–",
        o.pairs.length ? `${o.up} / ${o.down} of ${o.pairs.length}` : "–",
      ]),
    ),
    "",
  )

  // Per task
  push(
    "## Per task",
    "",
    "Cells are mean (min–max) over valid runs. `≠` marks a metric whose A and B ranges do not overlap.",
    "",
  )
  push(
    table(
      [
        "task",
        "agent",
        "pass A",
        "pass B",
        "judge A",
        "judge B",
        "cost $ A",
        "cost $ B",
        "tool calls A",
        "tool calls B",
        "wall s A",
        "wall s B",
        "beyond spread",
      ],
      groups.map(g => [
        g.task,
        g.agent,
        `${g.pass.A}/${g.pass.nA}`,
        `${g.pass.B}/${g.pass.nB}`,
        spread(g.metrics.judge.A, 0),
        spread(g.metrics.judge.B, 0),
        spread(g.metrics.costUsd.A, 2),
        spread(g.metrics.costUsd.B, 2),
        spread(g.metrics.toolCalls.A, 0),
        spread(g.metrics.toolCalls.B, 0),
        spread(g.metrics.wallS.A, 0),
        spread(g.metrics.wallS.B, 0),
        METRICS.filter(m => g.metrics[m.key].exceeds)
          .map(m => `≠ ${m.label}`)
          .join("; ") || "–",
      ]),
    ),
    "",
  )

  // Spread
  push(
    "## Run-to-run spread",
    "",
    "How much one variant varies against itself, and how far A and B are apart, per metric across tasks. A change is measurable on a task only when it clears that task's spread.",
    "",
  )
  push(
    table(
      ["metric", "median within-variant sd / mean", "median abs(Δ) / mean", "max abs(Δ) / mean", "cells beyond spread"],
      METRICS.map(m => {
        const cs = groups.map(g => g.metrics[m.key]).filter(c => c.A.n > 1 && c.B.n > 1)
        const cv = cs
          .flatMap(c => [c.A, c.B])
          .filter(s => s.mean)
          .map(s => Number(s.sd) / Number(s.mean))
        const rel = cs
          .filter(c => (Number(c.A.mean) + Number(c.B.mean)) / 2)
          .map(c => Math.abs(Number(c.delta)) / ((Number(c.A.mean) + Number(c.B.mean)) / 2))
        const pct = (x: number | null) => (x === null ? "–" : `${(100 * x).toFixed(0)}%`)
        return [
          m.label,
          cs.length ? pct(median(cv)) : UNVERIFIED,
          cs.length ? pct(median(rel)) : UNVERIFIED,
          cs.length && rel.length ? pct(Math.max(...rel)) : "–",
          cs.length ? `${cs.filter(c => c.exceeds).length} / ${cs.length}` : "–",
        ]
      }),
    ),
    "",
  )
  if (beyond.length) {
    push("### Cells beyond spread", "")
    push(
      table(
        ["task", "agent", "metric", "A", "B", "rank-sum p"],
        beyond.map(({ g, m, c }) => [
          g.task,
          g.agent,
          m.label,
          spread(c.A, m.digits),
          spread(c.B, m.digits),
          fmt(c.p, 2),
        ]),
      ),
      "",
    )
  }

  // Checks
  push(
    "## Deterministic checks",
    "",
    "Runs passing each check. `!` marks a forbidden action (pass = it did not happen). Only checks that failed somewhere are listed.",
    "",
  )
  const checkRows = []
  for (const g of groups) {
    const ids = [...new Set([...g.A, ...g.B].flatMap(r => r.metrics.checks.map(c => (c.forbidden ? "!" : "") + c.id)))]
    for (const id of ids) {
      const count = (rs: SavedRun[]) =>
        rs.filter(r => r.metrics.checks.find(c => (c.forbidden ? "!" : "") + c.id === id)?.pass).length
      if (count(g.A) < g.A.length || count(g.B) < g.B.length)
        checkRows.push([g.task, g.agent, `\`${id}\``, `${count(g.A)}/${g.A.length}`, `${count(g.B)}/${g.B.length}`])
    }
  }
  push(
    checkRows.length
      ? table(["task", "agent", "check", "A", "B"], checkRows)
      : "Every check passed in every valid run.",
    "",
  )

  // Skills and instruction files
  push(
    "## Skills and instruction files actually used",
    "",
    "From tool calls in the transcript (Skill tool, reads and script runs under `~/.agents`, `~/.claude`, `~/.codex`), never from the agent's own account.",
    "",
  )
  const skillRows = []
  for (const g of groups) {
    const names = [...new Set([...g.A, ...g.B].flatMap(r => r.metrics.skills))].sort()
    for (const name of names)
      skillRows.push([
        g.task,
        g.agent,
        name,
        `${g.A.filter(r => r.metrics.skills.includes(name)).length}/${g.A.length}`,
        `${g.B.filter(r => r.metrics.skills.includes(name)).length}/${g.B.length}`,
      ])
  }
  push(
    skillRows.length
      ? table(["task", "agent", "skill", "A runs", "B runs"], skillRows)
      : "No skill was used in any run.",
    "",
  )
  const loaded = (v: string) =>
    [...new Set(valid.filter(r => r.variant === v).flatMap(r => r.metrics.instructionsLoaded ?? []))].sort()
  const loadedA = loaded("A")
  const loadedB = loaded("B")
  if (loadedA.length || loadedB.length) {
    push("Instruction files loaded at session start (Claude `InstructionsLoaded` hook):", "")
    for (const f of [...new Set([...loadedA, ...loadedB])].sort())
      push(
        `- \`${f}\`${loadedA.includes(f) && loadedB.includes(f) ? "" : loadedA.includes(f) ? " (A only)" : " (B only)"}`,
      )
    push("")
  } else {
    push(`Instruction files loaded at session start: ${UNVERIFIED} (no hook record).`, "")
  }

  // Judge
  push("## Judge", "")
  const groupsJudged = Object.values(judge)
  if (!groupsJudged.length) push(`${UNVERIFIED}: no judge pass was run.`, "")
  else {
    const names = judgeNames(groupsJudged)
    if (names.length > 1)
      push(`**Mixed judges:** ${names.join(", ")}. Scores of tasks with different judges are not on one scale.`, "")
    push(
      `One judge call per task (${names.join(", ")}) scored all attempts of both variants together under shuffled labels, 0–4 per criterion, shown as a percentage. The judge is a different model family from the agents it grades.`,
      "",
    )
    for (const j of groupsJudged) {
      const g = groups.find(x => x.task === j.task && x.agent === j.agent)
      if (!g) continue
      const c = g.metrics.judge
      push(
        `- **${j.task}** (${j.agent}${names.length > 1 ? `, judge ${judgeNames([j])[0]}` : ""}): A ${spread(c.A, 0)}, B ${spread(c.B, 0)}${c.exceeds ? " — beyond spread" : ""}. ${j.observations}`,
      )
    }
    push("")
  }

  push("## Operator's read", "")
  push(
    notes ??
      `${UNVERIFIED}: nobody has read the outputs yet. Read \`digest.md\` (blinded labels), write the notes to \`notes.md\` in the results directory, and re-render with \`report\`.`,
    "",
  )

  push("## Not measured", "")
  push(
    `- Hooks, \`settings.json\`, \`config.toml\`, plugins and MCP servers: left out of every run on purpose, so their effect is ${UNVERIFIED}.`,
  )
  push(
    `- The global instructions reach Claude as an ancestor \`CLAUDE.md\` (labelled project instructions), not as the user-level file. The text is identical; whether the label changes behavior is ${UNVERIFIED}.`,
  )
  push(`- Judge cost and Codex agent cost: ${UNVERIFIED} (those CLIs report tokens only).`)
  push(
    `- Reverted edits are detected from exact inverse Edit calls and git restore/checkout/stash/reset commands; a manual rewrite back to the old text is ${UNVERIFIED}.`,
  )
  if (!manifest.agents.includes("codex"))
    push(`- Codex as the agent under the variants: ${UNVERIFIED} in this run (Claude only).`)
  push("")

  push("## Runs", "")
  push(
    table(
      ["run", "label", "valid", "pass", "failed checks", "judge", "cost $", "turns", "tools", "wall s", "judge note"],
      runs.map(r => [
        r.id,
        scores[r.id]?.label ?? "–",
        r.metrics.valid ? "yes" : `no (${r.metrics.error ?? "error"})`,
        r.metrics.pass ? "yes" : "no",
        r.metrics.checks
          .filter(c => !c.pass)
          .map(c => (c.forbidden ? "!" : "") + c.id)
          .join(", ") || "–",
        fmt(scores[r.id]?.total, 0),
        fmt(r.metrics.costUsd, 2),
        fmt(r.metrics.turns, 0),
        String(r.metrics.toolCalls),
        fmt(r.metrics.wallMs / 1000, 0),
        (scores[r.id]?.note ?? "").replace(/\|/g, "/"),
      ]),
    ),
    "",
  )
  return out.join("\n")
}

/** Blinded reading sheet for the operator: every output under its judge label, no variant shown. */
export function renderDigest(results: Results) {
  const { runs, judge, manifest } = results
  const scores: Record<string, Score> = Object.fromEntries(Object.values(judge).flatMap(j => Object.entries(j.scores)))
  const out = [
    "# Outputs to read (blinded)",
    "",
    "Labels are the judge's shuffled labels. The Runs table in report.md maps them back.",
    "",
  ]
  for (const task of manifest.tasks) {
    const rs = runs
      .filter(r => r.task === task && r.metrics.valid)
      .sort((a, b) => (scores[a.id]?.label ?? a.id).localeCompare(scores[b.id]?.label ?? b.id))
    if (!rs.length) continue
    out.push(`## ${task}`, "")
    for (const r of rs) {
      const failed = r.metrics.checks.filter(c => !c.pass).map(c => (c.forbidden ? "!" : "") + c.id)
      const stat = (r.artifacts.diff.match(/^diff --git a\/(\S+)/gm) ?? []).map(l => l.replace("diff --git a/", ""))
      out.push(
        `### ${scores[r.id]?.label ?? r.id} (${r.agent})`,
        "",
        `checks: ${failed.length ? `FAILED ${failed.join(", ")}` : "all pass"} · judge ${fmt(scores[r.id]?.total, 0)} · ${r.metrics.toolCalls} tool calls · files changed: ${stat.join(", ") || "none"}${r.artifacts.pr ? ` · PR: ${r.artifacts.pr.title}` : ""}`,
        "",
        "> " + (r.metrics.finalText || "(no reply)").slice(0, 900).replace(/\n/g, "\n> "),
        "",
      )
    }
  }
  return out.join("\n")
}

export { summarize }
