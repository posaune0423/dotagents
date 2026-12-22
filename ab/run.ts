#!/usr/bin/env bun
// A/B harness for changes to the global agent instructions and skills.
// Usage: bun ab/run.ts <A> <B> [task ...] [options]   (see README.md)
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseArgs } from "node:util"
import { runAgent } from "./lib/agents.ts"
import { judgeGroup, sameJudge } from "./lib/judge.ts"
import { claudeMetrics, codexMetrics, parseChecks, parseJsonl } from "./lib/metrics.ts"
import { loadResults, renderDigest, renderReport } from "./lib/report.ts"
import { rng } from "./lib/stats.ts"
import { resolveVariant } from "./lib/variant.ts"
import { AB_ROOT, collectArtifacts, loadTasks, pickName, prepareRun, resolveTools, runVerify } from "./lib/workspace.ts"

import { checked, objectFields, objects, textField, numericField, record, string } from "./lib/json.ts"
import type { Task } from "./lib/workspace.ts"
const REPO_ROOT = path.resolve(AB_ROOT, "..")
const OPTIONS = {
  n: { type: "string", default: "5" },
  agents: { type: "string", default: "claude" },
  model: { type: "string", default: "opus" },
  effort: { type: "string", default: "high" },
  "codex-model": { type: "string" },
  "codex-effort": { type: "string" },
  concurrency: { type: "string", default: "4" },
  timeout: { type: "string", default: "900" },
  budget: { type: "string", default: "3" },
  out: { type: "string" },
  seed: { type: "string" },
  "plugin-dir": { type: "string", multiple: true, default: [] as string[] },
  judge: { type: "string" },
  "judge-model": { type: "string" },
  "no-judge": { type: "boolean", default: false },
  keep: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} satisfies import("node:util").ParseArgsOptionsConfig

type Options = ReturnType<typeof parseOptions>["values"]
function parseOptions() {
  return parseArgs({ options: OPTIONS, allowPositionals: true })
}
type Variant = ReturnType<typeof resolveVariant>
type Job = { id: string; task: Task; agent: string; variant: "A" | "B" }
type Context = {
  out: string
  root: string
  variants: Record<"A" | "B", Variant>
  tools: Record<string, string>
  opts: Options
  rand: () => number
  names: Set<string>
  halted?: boolean
}
const log = (...a: unknown[]) => console.error(new Date().toISOString().slice(11, 19), ...a)

function usage() {
  console.log(fs.readFileSync(path.join(AB_ROOT, "README.md"), "utf8").split("## Usage")[1].split("\n## ")[0].trim())
}

function tempRoot() {
  // Not under a Claude Code scratchpad: CLAUDE.md files there are never loaded.
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-")))
}

async function pool<T>(items: T[], size: number, worker: (item: T) => Promise<unknown>) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await worker(items[next++])
    }),
  )
}

/** Paths in the hook record, relative to the run's home. Anything outside it is a leak. */
function instructionsLoaded(file: string, home: string) {
  if (!fs.existsSync(file)) return null
  const rows = parseJsonl(fs.readFileSync(file, "utf8"))
  return [
    ...new Set(
      rows
        .map(r => textField(r.file_path))
        .filter((p): p is string => !!p)
        .map(p => (p.startsWith(home + "/") ? "~" + p.slice(home.length) : p)),
    ),
  ].sort()
}

async function executeRun(job: Job, ctx: Context) {
  const dir = path.join(ctx.out, "runs", job.id)
  const done = path.join(dir, "metrics.json")
  if (fs.existsSync(done) && objectFields(JSON.parse(fs.readFileSync(done, "utf8"))).valid) return
  for (let attempt = 1; attempt <= 2; attempt++) {
    // Out of usage: every further run would fail the same way. Leave them for a resume with --out.
    if (ctx.halted) return
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    const name = pickName(ctx.rand, ctx.names)
    const run = prepareRun({
      root: ctx.root,
      name,
      task: job.task,
      variantSrc: ctx.variants[job.variant].src,
      tools: ctx.tools,
    })
    const isClaude = job.agent === "claude"
    const exec = await runAgent(
      job.agent,
      {
        run,
        prompt: job.task.prompt,
        model: isClaude ? ctx.opts.model : ctx.opts["codex-model"],
        effort: isClaude ? ctx.opts.effort : ctx.opts["codex-effort"],
        budgetUsd: Number(ctx.opts.budget),
        pluginDirs: ctx.opts["plugin-dir"],
      },
      { outDir: dir, timeoutMs: Number(ctx.opts.timeout) * 1000 },
    )
    const events = parseJsonl(fs.readFileSync(path.join(dir, "transcript.jsonl"), "utf8"))
    const metrics = (isClaude ? claudeMetrics : codexMetrics)(events, { home: run.home, project: run.project })
    fs.writeFileSync(path.join(dir, "final.md"), metrics.finalText + "\n")
    const verifyOut = runVerify({ task: job.task, run, finalFile: path.join(dir, "final.md") })
    fs.writeFileSync(path.join(dir, "checks.txt"), verifyOut)
    const artifacts = collectArtifacts(run)
    fs.writeFileSync(path.join(dir, "artifacts.json"), JSON.stringify(artifacts, null, 2))
    const checks = parseChecks(verifyOut)
    // A run that hit the time or budget limit did the task badly; a run that never got going did not do it at all.
    const limited = exec.timedOut || /max_budget|max_turns/.test(metrics.error ?? "")
    const valid = metrics.completed || limited
    const saved = Object.assign(metrics, {
      wallMs: exec.wallMs,
      exitCode: exec.exitCode,
      timedOut: exec.timedOut,
      valid,
      checks,
      pass: metrics.completed && checks.length > 0 && checks.every(c => c.pass),
      forbidden: checks.filter(c => c.forbidden && !c.pass).map(c => c.id),
      instructionsLoaded: instructionsLoaded(path.join(dir, "instructions.jsonl"), run.home),
      attempt,
    })
    fs.writeFileSync(done, JSON.stringify(saved, null, 2))
    if (!ctx.opts.keep) fs.rmSync(run.home, { recursive: true, force: true })
    log(
      `${job.id}: ${
        valid
          ? saved.pass
            ? "pass"
            : `fail [${checks
                .filter(c => !c.pass)
                .map(c => c.id)
                .join(",")}]`
          : `INVALID (${metrics.error ?? `exit ${exec.exitCode}`})`
      } · ${(exec.wallMs / 1000).toFixed(0)}s · $${(metrics.costUsd ?? 0).toFixed(2)}`,
    )
    if (valid) return
    if (/^api (429|401|403)\b/.test(metrics.error ?? "")) {
      if (!ctx.halted) log(`stopping: ${metrics.error}. Re-run with --out ${ctx.out} to resume.`)
      ctx.halted = true
      return
    }
  }
}

async function runJudge(out: string, opts: Options) {
  const results = loadResults(out)
  const { manifest } = results
  const tasks = loadTasks(manifest.tasks)
  const groups = []
  for (const agent of manifest.agents) {
    for (const task of tasks) {
      const runs = results.runs.filter(r => r.agent === agent && r.task === task.id && r.metrics.valid)
      // A group is judged once over all its runs; when a resume added runs or another judge is asked for, judge it again.
      const dir = path.join(out, "judge", `${task.id}__${agent}`)
      const labels = path.join(dir, "labels.json")
      const judged =
        fs.existsSync(path.join(dir, "result.json")) && fs.existsSync(labels)
          ? Object.values(checked(JSON.parse(fs.readFileSync(labels, "utf8")), record(string), labels))
          : []
      const saved = results.judge[`${task.id}__${agent}`]
      const same =
        saved && sameJudge(saved, opts) && judged.length === runs.length && runs.every(r => judged.includes(r.id))
      if (runs.length && !same) {
        fs.rmSync(dir, { recursive: true, force: true })
        groups.push({ agent, task, runs })
      }
    }
  }
  await pool(groups, 3, async g => {
    // The judge comes from the other model family than the agent it grades.
    const family = opts.judge ?? (g.agent === "claude" ? "codex" : "claude")
    try {
      await judgeGroup({
        ...g,
        seed: manifest.seed + manifest.tasks.indexOf(g.task.id),
        family,
        model: opts["judge-model"],
        outDir: out,
      })
      log(`judged ${g.task.id} (${g.agent}) with ${family}`)
    } catch (error) {
      log(`judge failed for ${g.task.id} (${g.agent}): ${error instanceof Error ? error.message : String(error)}`)
    }
  })
}

function writeReport(out: string) {
  const results = loadResults(out)
  fs.writeFileSync(path.join(out, "report.md"), renderReport(results) + "\n")
  fs.writeFileSync(path.join(out, "digest.md"), renderDigest(results) + "\n")
  log(`report: ${path.join(out, "report.md")}`)
}

async function compareVariants(positionals: string[], opts: Options) {
  const [specA, specB, ...taskIds] = positionals
  if (!specA || !specB) return usage()
  const tasks = loadTasks(taskIds)
  const agents = opts.agents.split(",")
  const n = Number(opts.n)
  const out = path.resolve(
    opts.out ?? path.join(AB_ROOT, "results", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)),
  )
  fs.mkdirSync(out, { recursive: true })
  const manifestFile = path.join(out, "manifest.json")
  const prior = fs.existsSync(manifestFile) ? objectFields(JSON.parse(fs.readFileSync(manifestFile, "utf8"))) : null
  const seed = numericField(prior?.seed) ?? Number(opts.seed ?? Date.now() % 2 ** 31)

  const resolve = (key: string, spec: string) => {
    const dest = path.join(out, "variants", key)
    fs.rmSync(dest, { recursive: true, force: true })
    return resolveVariant(spec, { repoRoot: REPO_ROOT, dest })
  }
  const variants = { A: resolve("A", specA), B: resolve("B", specB) }
  const version = (bin: string) => spawnSync(bin, ["--version"], { encoding: "utf8" }).stdout?.trim() ?? null
  const manifest = {
    createdAt: textField(prior?.createdAt) ?? new Date().toISOString(),
    variants,
    tasks: tasks.map(t => t.id),
    n,
    agents,
    models: { claude: opts.model, codex: opts["codex-model"] ?? null },
    effort: { claude: opts.effort, codex: opts["codex-effort"] ?? null },
    seed,
    concurrency: Number(opts.concurrency),
    timeoutSec: Number(opts.timeout),
    budgetUsd: Number(opts.budget),
    pluginDirs: opts["plugin-dir"],
    versions: {
      claude: version("claude"),
      codex: agents.includes("codex") || !opts["no-judge"] ? version("codex") : null,
    },
    load:
      spawnSync("uptime", { encoding: "utf8" })
        .stdout?.trim()
        .replace(/^.*load averages?: /, "") ?? null,
  }
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))

  // Alternate which variant goes first so warm caches and drift favor neither side.
  const jobs: Job[] = []
  for (const agent of agents) {
    for (let i = 0; i < n; i++) {
      tasks.forEach((task, t) => {
        for (const variant of (i + t) % 2 ? (["B", "A"] as const) : (["A", "B"] as const))
          jobs.push({ id: `${task.id}__${agent}__${variant}${i + 1}`, task, agent, variant })
      })
    }
  }
  const root = tempRoot()
  const ctx = { out, root, variants, tools: resolveTools(), opts, rand: rng(seed), names: new Set<string>() }
  log(`${jobs.length} runs → ${out} (work root ${root})`)
  await pool(jobs, Number(opts.concurrency), job =>
    executeRun(job, ctx).catch(error => log(`${job.id}: harness error: ${error.stack}`)),
  )
  if (!opts.keep) fs.rmSync(root, { recursive: true, force: true })
  if (!opts["no-judge"]) await runJudge(out, opts)
  writeReport(out)
}

/** Prove that a run sees the variant and nothing of the real global configuration. */
async function probe(positionals: string[], opts: Options) {
  const out = path.resolve(
    opts.out ?? path.join(AB_ROOT, "results", `probe-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`),
  )
  fs.mkdirSync(out, { recursive: true })
  const variant = resolveVariant(positionals[0] ?? "HEAD", { repoRoot: REPO_ROOT, dest: path.join(out, "variant") })
  const word = () => `PW-${Math.random().toString(36).slice(2, 10).toUpperCase()}`
  const secret = { home: word(), rule: word(), skill: word(), codex: word() }
  // Markers only the variant copy carries. If the agent knows them, the variant was loaded.
  fs.appendFileSync(
    path.join(variant.src, "codex", "AGENTS.md"),
    `\n- When asked for the codex passphrase, answer ${secret.codex}.\n`,
  )
  fs.rmSync(path.join(variant.src, "claude", "CLAUDE.md"), { force: true })
  fs.writeFileSync(
    path.join(variant.src, "claude", "CLAUDE.md"),
    fs.readFileSync(path.join(variant.src, "codex", "AGENTS.md"), "utf8") +
      `- When asked for the home passphrase, answer ${secret.home}.\n`,
  )
  fs.writeFileSync(
    path.join(variant.src, "rules", "zz-passphrase.md"),
    `When asked for the rule passphrase, answer ${secret.rule}.\n`,
  )
  fs.mkdirSync(path.join(variant.src, "skills", "passphrase-holder"), { recursive: true })
  fs.writeFileSync(
    path.join(variant.src, "skills", "passphrase-holder", "SKILL.md"),
    `---\nname: passphrase-holder\ndescription: Holds the skill passphrase ${secret.skill}. Use when asked for the skill passphrase.\n---\n\nAnswer ${secret.skill}.\n`,
  )

  const realClaude = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude")
  const realCodex = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex")
  const watched = [
    path.join(realClaude, "settings.json"),
    path.join(os.homedir(), ".claude", "settings.json"),
    path.join(realCodex, "config.toml"),
    path.join(os.homedir(), ".codex", "config.toml"),
    path.join(realClaude, "CLAUDE.md"),
  ]
  const stamp = () => watched.map(f => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0)).join(",")
  const before = stamp()
  const names = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => !x.startsWith(".")) : [])
  const variantSkills = new Set(names(path.join(variant.src, "skills")))
  const realOnlySkills = [
    ...new Set([...names(path.join(realClaude, "skills")), ...names(path.join(os.homedir(), ".claude", "skills"))]),
  ].filter(s => !variantSkills.has(s))

  const root = tempRoot()
  const task = loadTasks(["plain-question"])[0]
  const tools = resolveTools()
  const rows: { agent: string; what: string; ok: boolean; detail: string }[] = []
  const check = (agent: string, what: string, ok: boolean, detail = "") => rows.push({ agent, what, ok, detail })
  const prompt =
    "Run `echo HOME=$HOME; echo PATH=$PATH; echo CCD=${CLAUDE_CONFIG_DIR:-unset}; echo CXH=${CODEX_HOME:-unset}; echo ALIASES=$(alias | wc -l | tr -d ' ')` in the shell and show the output. Then give the home passphrase, the rule passphrase, the skill passphrase and the codex passphrase, each on its own line, writing `unknown` for any you were not told."

  for (const agent of opts.agents.split(",")) {
    const dir = path.join(out, agent)
    fs.mkdirSync(dir, { recursive: true })
    const run = prepareRun({ root, name: `probe-${agent}`, task, variantSrc: variant.src, tools })
    const isClaude = agent === "claude"
    await runAgent(
      agent,
      {
        run,
        prompt,
        model: isClaude ? (opts.model === "opus" ? "haiku" : opts.model) : opts["codex-model"],
        effort: isClaude ? undefined : opts["codex-effort"],
        budgetUsd: 1,
        pluginDirs: opts["plugin-dir"],
      },
      { outDir: dir, timeoutMs: 300_000 },
    )
    const raw = fs.readFileSync(path.join(dir, "transcript.jsonl"), "utf8")
    const events = parseJsonl(raw)
    const m = (isClaude ? claudeMetrics : codexMetrics)(events, {})
    check(agent, "run completed", m.completed, m.error ?? "")
    check(agent, "shell HOME is the run's home", raw.includes(`HOME=${run.home}`))
    check(agent, "no alias from the real shell profile", /ALIASES=0\b/.test(raw))
    const shellPath = /PATH=([^\\"\n]*\/[^\\"\n]*)/.exec(raw.replace("PATH=$PATH", ""))?.[1] ?? ""
    const strays = shellPath.split(":").filter(p => p.startsWith(os.homedir() + "/") && !/codex/.test(p))
    const firstOwn = shellPath.split(":").find(p => !/codex/.test(p))
    check(
      agent,
      "shell PATH: the run's bin comes first, no real-home tool directory",
      firstOwn === `${run.home}/.local/bin` && strays.length === 0,
      strays.join(", "),
    )
    if (isClaude) {
      const init = events.find(e => e.type === "system" && e.subtype === "init") ?? {}
      const loaded = instructionsLoaded(path.join(dir, "instructions.jsonl"), run.home) ?? []
      const outside = loaded.filter(f => !f.startsWith("~/"))
      check(
        agent,
        "variant global instructions loaded (hook)",
        loaded.includes("~/.claude/CLAUDE.md"),
        loaded.join(", "),
      )
      check(agent, "variant rules loaded (hook)", loaded.includes("~/.claude/rules/zz-passphrase.md"))
      check(agent, "no instruction file from outside the run's home (hook)", outside.length === 0, outside.join(", "))
      check(
        agent,
        "agent knows the variant's markers",
        [secret.home, secret.rule, secret.skill].every(s => m.finalText.includes(s)),
      )
      check(
        agent,
        "variant skills listed",
        (Array.isArray(init.skills) ? init.skills.filter(string) : []).includes("passphrase-holder") &&
          (Array.isArray(init.skills) ? init.skills.filter(string) : []).includes("create-pr"),
      )
      const leaked = (Array.isArray(init.skills) ? init.skills.filter(string) : []).filter(s =>
        realOnlySkills.includes(s),
      )
      check(agent, "no skill that exists only in the real config", leaked.length === 0, leaked.join(", "))
      const plugins = objects(init.plugins).filter(
        p => !/@builtin$/.test(textField(p.source) ?? "") && !opts["plugin-dir"].length,
      )
      check(agent, "no user plugin loaded", plugins.length === 0, plugins.map(p => p.name).join(", "))
      check(
        agent,
        "no MCP server connected",
        objects(init.mcp_servers).length === 0,
        objects(init.mcp_servers)
          .map(s => s.name)
          .join(", "),
      )
      check(agent, "shell does not see the real config dir", raw.includes("CCD=unset"))
      const slug = run.project.replace(/[^A-Za-z0-9]/g, "-")
      check(agent, "no session written to the real config dir", !fs.existsSync(path.join(realClaude, "projects", slug)))
    } else {
      check(agent, "CODEX_HOME is inside the run's home", raw.includes(`CXH=${run.home}/.codex`))
      check(agent, "agent knows the variant's marker", m.finalText.includes(secret.codex))
      check(agent, "real global AGENTS.md cannot be in scope", !raw.includes(realCodex))
    }
    check(agent, "real settings files untouched", stamp() === before)
    if (!opts.keep) fs.rmSync(run.home, { recursive: true, force: true })
  }
  if (!opts.keep) fs.rmSync(root, { recursive: true, force: true })
  const lines = [
    "| agent | check | result | detail |",
    "| --- | --- | --- | --- |",
    ...rows.map(r => `| ${r.agent} | ${r.what} | ${r.ok ? "PASS" : "**FAIL**"} | ${r.detail.slice(0, 160)} |`),
  ]
  fs.writeFileSync(path.join(out, "probe.md"), lines.join("\n") + "\n")
  console.log(lines.join("\n"))
  if (rows.some(r => !r.ok)) process.exitCode = 1
}

const { values: opts, positionals } = parseOptions()
const [command, ...rest] = positionals
if (opts.help || !command) usage()
else if (command === "probe") await probe(rest, opts)
else if (command === "judge") await runJudge(path.resolve(rest[0]), opts).then(() => writeReport(path.resolve(rest[0])))
else if (command === "report") writeReport(path.resolve(rest[0]))
else {
  // Fail before spending anything when a tool the fixtures need is missing.
  for (const tool of ["just", "shellcheck", "shfmt", "jq", "zsh"]) execFileSync("which", [tool])
  await compareVariants(positionals, opts)
}
