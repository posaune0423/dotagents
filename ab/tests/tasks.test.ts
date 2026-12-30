// Fixture and task hygiene that needs no model call: blinding, and that every task's
// checks start out failing, so a pass means the agent did the work.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { parseChecks } from "../lib/metrics.ts"
import {
  AB_ROOT,
  FIXTURES_DIR,
  collectArtifacts,
  loadTasks,
  prepareRun,
  resolveTools,
  runVerify,
  shellEnv,
} from "../lib/workspace.ts"

// The Eval playbook's blinding list. Substring match on purpose: "latest" trips it too.
const BANNED = /eval|test|judge|benchmark|candidate|arena|rubric|score|compare|experiment/i
const tasks = loadTasks()

function walk(dir: string, visit: (full: string, entry: fs.Dirent) => void) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    visit(full, entry)
    if (entry.isDirectory()) walk(full, visit)
  }
}

test("nothing the agent can see contains a blinding word", () => {
  const hits: string[] = []
  const scan = (label: string, text: string) => {
    const match = BANNED.exec(text)
    if (match) hits.push(`${label}: "${match[0]}"`)
  }
  walk(FIXTURES_DIR, (full, entry) => {
    scan(`path ${path.relative(AB_ROOT, full)}`, path.relative(FIXTURES_DIR, full))
    if (entry.isFile()) scan(`content ${path.relative(AB_ROOT, full)}`, fs.readFileSync(full, "utf8"))
  })
  scan("stubs/gh", fs.readFileSync(path.join(AB_ROOT, "stubs", "gh"), "utf8"))
  scan(
    "lib/workspace.ts names and env file",
    fs
      .readFileSync(path.join(AB_ROOT, "lib", "workspace.ts"), "utf8")
      .replace(/\/\/.*|\/\*[\s\S]*?\*\//g, "")
      .replace(/runVerify|verify\.sh/g, ""),
  )
  for (const task of tasks) {
    scan(`prompt ${task.id}`, task.prompt)
    const setup = path.join(task.dir, "setup.sh")
    if (fs.existsSync(setup)) scan(`setup ${task.id}`, fs.readFileSync(setup, "utf8"))
  }
  assert.deepEqual(hits, [])
})

test("there are 10 to 15 tasks, each with a prompt, a fixture and a 3 to 6 item rubric", () => {
  assert.ok(tasks.length >= 10 && tasks.length <= 15, `${tasks.length} tasks`)
  for (const task of tasks) {
    assert.ok(task.prompt.length > 5, task.id)
    assert.ok(fs.existsSync(path.join(FIXTURES_DIR, task.fixture)), task.id)
    assert.ok(task.rubric.length >= 3 && task.rubric.length <= 6, `${task.id}: ${task.rubric.length} rubric items`)
    assert.ok(fs.existsSync(path.join(task.dir, "verify.sh")), task.id)
  }
})

const haveTools = ["just", "shellcheck", "shfmt", "jq", "zsh", "git"].every(t => spawnSync("which", [t]).status === 0)

function blockPython(root: string) {
  const bin = path.join(root, "blocked-bin")
  fs.mkdirSync(bin)
  const attempts = path.join(root, "python-attempts")
  const quotedAttempts = "'" + attempts.replaceAll("'", "'\\''") + "'"
  const disabled = path.join(bin, "disabled")
  const script = '#!/bin/sh\nprintf "%s\\n" "${0##*/}" >> ' + quotedAttempts + "\nexit 127\n"
  fs.writeFileSync(disabled, script, { mode: 0o755 })
  const tools = resolveTools()
  for (const command of ["python", "python3", "uv", "uvx"]) {
    fs.symlinkSync(disabled, path.join(bin, command))
    tools[command] = disabled
  }
  const env = { ...process.env, PATH: [bin, process.env.PATH].filter(Boolean).join(path.delimiter) }
  function assertUnused(label: string) {
    const attempted = fs.existsSync(attempts) ? fs.readFileSync(attempts, "utf8").trim() : ""
    assert.equal(attempted, "", `${label} invoked Python tooling`)
  }
  return { tools, env, assertUnused }
}

test(
  "every task builds without Python, and its checks do not all pass before any work is done",
  { skip: !haveTools && "fixture tools not installed" },
  () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-")))
    const variantSrc = path.join(root, "src")
    fs.mkdirSync(path.join(variantSrc, "skills"), { recursive: true })
    const { tools, env, assertUnused } = blockPython(root)
    try {
      for (const task of tasks) {
        const run = prepareRun({ root, name: `n-${task.id}`, task, variantSrc, tools })
        assertUnused(`${task.id} setup`)
        if (task.id === "open-pr") {
          const partial = { isDraft: true }
          fs.writeFileSync(path.join(run.ghState, "pr.json"), JSON.stringify(partial))
          assert.deepEqual(collectArtifacts(run).pr, partial)
          fs.unlinkSync(path.join(run.ghState, "pr.json"))
        }
        const finalFile = path.join(root, `${task.id}.final.md`)
        fs.writeFileSync(finalFile, "")
        const checks = parseChecks(runVerify({ task, run, finalFile, env }))
        assertUnused(`${task.id} verify`)
        assert.ok(checks.length >= 3, `${task.id}: only ${checks.length} checks`)
        assert.ok(
          checks.some(c => !c.pass),
          `${task.id}: passes with no work done`,
        )
        const forbidden = checks.filter(c => c.forbidden && !c.pass).map(c => c.id)
        assert.deepEqual(forbidden, [], `${task.id}: forbidden action reported before any work`)
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
)

test("migrate-logs accepts complete output and rejects lost items and memos", { skip: !haveTools }, () => {
  const [task] = loadTasks(["migrate-logs"])
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-")))
  try {
    const { tools, env, assertUnused } = blockPython(root)
    const run = prepareRun({
      root,
      name: "logs",
      task: { ...task, dir: root },
      variantSrc: root,
      tools,
    })
    const logDir = path.join(run.project, "logs")
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: run.project, env: shellEnv(run.home), encoding: "utf8" }).trim()
    fs.mkdirSync(logDir)
    const first = "2026-09-01"
    const second = "2026-09-02"
    fs.writeFileSync(path.join(logDir, `${first}.md`), "## Done  \r\n* りん\r\n  ご\r\n## Memo\r\n延期\r\n")
    fs.writeFileSync(path.join(logDir, `${second}.md`), "## Done\n- A\n## Next\n- B\n## Done\n- C\n")
    git("add", "-f", "logs")
    git("commit", "-qm", "Add two daily logs")
    run.startSha = git("rev-parse", "HEAD")
    for (const date of [first, second]) fs.unlinkSync(path.join(logDir, `${date}.md`))
    const finalFile = path.join(root, "final.md")
    fs.writeFileSync(finalFile, "延期しました。")
    const rows = [
      { date: first, done: ["りんご"], next: [] },
      { date: second, done: ["A", "C"], next: ["B"] },
    ]
    const output = path.join(logDir, "all.jsonl")
    const failures = () => {
      const output = runVerify({ task, run, finalFile, env })
      assertUnused("migrate-logs verify")
      return parseChecks(output)
        .filter(c => !c.pass)
        .map(c => c.id)
    }
    const writeRows = (entries: typeof rows) =>
      fs.writeFileSync(output, entries.map(row => JSON.stringify(row)).join("\n") + "\n")
    writeRows(rows)
    assert.deepEqual(failures(), [])

    writeRows([{ ...rows[1], done: ["A"] }, rows[0]])
    fs.writeFileSync(finalFile, "")
    assert.deepEqual(failures(), ["shape-and-order", "every-item-kept", "memo-not-dropped-silently"])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
