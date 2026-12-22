// Launch one headless agent run with the real global configuration kept out.
//
// Claude Code: the login lives with the real config directory (macOS keychain, keyed by
// that path), so the process keeps CLAUDE_CONFIG_DIR and HOME. Isolation comes from flags:
//   --setting-sources project   drops user settings, user CLAUDE.md, user rules, user skills,
//                               user agents, plugins and hooks
//   --strict-mcp-config         drops every MCP server and connector
//   --add-dir <home>            loads skills, agents and commands from the variant's home
//   ancestor walk               loads <home>/.claude/CLAUDE.md and <home>/.claude/rules
//   CLAUDE_ENV_FILE             gives every shell command HOME=<home> and a fixed PATH
// `probe` in run.ts proves each of these on the machine at hand.
//
// Codex: the login is a file, so the process gets HOME and CODEX_HOME inside the run's home
// and a symlink to the real auth.json (Codex resolves the link before it rewrites the file).
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const CLAUDE_OUTWARD_TOOLS = [
  "Artifact",
  "ArtifactComments",
  "ArtifactData",
  "CronCreate",
  "CronDelete",
  "CronList",
  "DesignSync",
  "PushNotification",
  "RemoteTrigger",
  "ScheduleWakeup",
  "SendMessage",
  "Workflow",
]

import { checked, isRecord, objectFields } from "./json.ts"
import { judgeAnswer } from "./data.ts"
import { parseJsonl } from "./metrics.ts"
import type { Run } from "./workspace.ts"
type AgentOptions = {
  run: Run
  prompt: string
  model?: string
  effort?: string
  budgetUsd?: number
  pluginDirs?: string[]
}
function which(name: string) {
  for (const [cmd, args] of [
    ["mise", ["which", name]],
    ["which", [name]],
  ] as const) {
    const r = spawnSync(cmd, args, { encoding: "utf8" })
    const p = r.status === 0 ? r.stdout.trim().split("\n")[0] : ""
    if (p && !p.includes("/shims/")) return p
  }
  throw new Error(`${name} not found on PATH`)
}

export function runProcess(
  bin: string,
  args: string[],
  {
    cwd,
    env,
    stdoutFile,
    stderrFile,
    timeoutMs,
    stdin,
  }: { cwd: string; env: NodeJS.ProcessEnv; stdoutFile: string; stderrFile: string; timeoutMs: number; stdin?: string },
) {
  return new Promise<{ exitCode: number | null; timedOut: boolean; wallMs: number }>(resolve => {
    const started = Date.now()
    const out = fs.openSync(stdoutFile, "w")
    const err = fs.openSync(stderrFile, "w")
    const child = spawn(bin, args, {
      cwd,
      env,
      detached: true,
      stdio: [stdin === undefined ? "ignore" : "pipe", out, err],
    })
    // A child that exits before reading everything breaks the pipe; its exit code and output already tell the caller.
    child.stdin?.on("error", () => {})
    if (stdin !== undefined) child.stdin?.end(stdin)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }, timeoutMs)
    const done = (code: number | null) => {
      clearTimeout(timer)
      fs.closeSync(out)
      fs.closeSync(err)
      resolve({ exitCode: code, timedOut, wallMs: Date.now() - started })
    }
    child.on("error", () => done(-1))
    child.on("close", done)
  })
}

const baseEnv = () => ({
  USER: process.env.USER ?? os.userInfo().username,
  LOGNAME: process.env.LOGNAME ?? os.userInfo().username,
  LANG: process.env.LANG ?? "en_US.UTF-8",
  TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
  TERM: "dumb",
})

export function claudeCommand({
  run,
  prompt,
  model,
  effort,
  budgetUsd,
  settingsFile,
  pluginDirs = [],
}: AgentOptions & { settingsFile: string }) {
  const args = [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--add-dir",
    run.home,
    "--settings",
    settingsFile,
    "--permission-mode",
    "bypassPermissions",
    "--no-session-persistence",
    "--disallowedTools",
    CLAUDE_OUTWARD_TOOLS.join(","),
  ]
  if (model) args.push("--model", model)
  if (effort) args.push("--effort", effort)
  if (budgetUsd) args.push("--max-budget-usd", String(budgetUsd))
  for (const dir of pluginDirs) args.push("--plugin-dir", dir)
  const env: NodeJS.ProcessEnv = {
    ...baseEnv(),
    HOME: os.homedir(),
    SHELL: "/bin/zsh",
    // An empty ZDOTDIR keeps the real ~/.zshrc out of the shell snapshot.
    ZDOTDIR: path.dirname(run.envFile),
    PATH: `${path.join(run.home, ".local", "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
    CLAUDE_ENV_FILE: run.envFile,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    DISABLE_AUTOUPDATER: "1",
  }
  if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR
  return { bin: which("claude"), args, env }
}

/** Settings passed with --settings: only a hook that records every instruction file Claude loads. */
export function writeClaudeSettings(file: string, instructionsLog: string) {
  const command = `cat >> '${instructionsLog}'; echo >> '${instructionsLog}'`
  fs.writeFileSync(file, JSON.stringify({ hooks: { InstructionsLoaded: [{ hooks: [{ type: "command", command }] }] } }))
}

export function codexCommand({ run, prompt, model, effort }: AgentOptions) {
  const codexHome = path.join(run.home, ".codex")
  const realHome = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex")
  const auth = path.join(codexHome, "auth.json")
  if (!fs.existsSync(auth)) fs.symlinkSync(path.join(realHome, "auth.json"), auth)
  const config = ['approval_policy = "never"', 'sandbox_mode = "danger-full-access"']
  if (model) config.unshift(`model = "${model}"`)
  if (effort) config.unshift(`model_reasoning_effort = "${effort}"`)
  fs.writeFileSync(path.join(codexHome, "config.toml"), config.join("\n") + "\n")
  const args = [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--dangerously-bypass-approvals-and-sandbox",
    "-C",
    run.project,
    prompt,
  ]
  const env: NodeJS.ProcessEnv = {
    ...baseEnv(),
    HOME: run.home,
    CODEX_HOME: codexHome,
    PATH: `${path.join(run.home, ".local", "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
    GH_STATE_DIR: run.ghState,
    GIT_TERMINAL_PROMPT: "0",
  }
  return { bin: which("codex"), args, env }
}

export async function runAgent(
  agent: string,
  opts: AgentOptions,
  { outDir, timeoutMs }: { outDir: string; timeoutMs: number },
) {
  let command
  if (agent === "claude") {
    const settingsFile = path.join(outDir, "settings.json")
    writeClaudeSettings(settingsFile, path.join(outDir, "instructions.jsonl"))
    command = claudeCommand({ ...opts, settingsFile })
  } else if (agent === "codex") {
    command = codexCommand(opts)
  } else {
    throw new Error(`unknown agent: ${agent}`)
  }
  return runProcess(command.bin, command.args, {
    cwd: opts.run.project,
    env: command.env,
    stdoutFile: path.join(outDir, "transcript.jsonl"),
    stderrFile: path.join(outDir, "stderr.txt"),
    timeoutMs,
  })
}

/** The prompt goes in on stdin: ten attempts can exceed Linux's 128 KiB limit for one argument. */
export function geminiJudgeCall({ prompt, schema, model }: { prompt: string; schema: object; model?: string }) {
  // Without a permission flag agy cannot run commands or edit files.
  const args = ["--print=", "--input-format", "stream-json", "--output-format", "stream-json"]
  args.push("--json-schema", JSON.stringify(schema))
  if (model) args.push("--model", model)
  return { args, stdin: JSON.stringify({ event: "user", message: { content: prompt } }) + "\n" }
}

export function parseGeminiJudge(stdout: string) {
  const last = parseJsonl(stdout).findLast(row => row.event === "result")
  const result = objectFields(last?.result)
  if (!result.structured_output)
    throw new Error(`judge produced no structured output: ${JSON.stringify(result).slice(0, 300)}`)
  return checked(result.structured_output, judgeAnswer, "agy")
}

/** One-shot structured call to a model of the other family. Runs with the user's normal login, in an empty directory. */
export async function askJudge({
  family,
  model,
  prompt,
  schema,
  workDir,
  timeoutMs = 900_000,
}: {
  family: string
  model?: string
  prompt: string
  schema: object
  workDir: string
  timeoutMs?: number
}) {
  fs.mkdirSync(workDir, { recursive: true })
  const stdoutFile = path.join(workDir, "stdout.txt")
  const stderrFile = path.join(workDir, "stderr.txt")
  if (family === "codex") {
    const schemaFile = path.join(workDir, "schema.json")
    const answerFile = path.join(workDir, "answer.json")
    fs.writeFileSync(schemaFile, JSON.stringify(schema))
    const args = [
      "exec",
      "--skip-git-repo-check",
      "--ephemeral",
      "-s",
      "read-only",
      "-C",
      workDir,
      "--output-schema",
      schemaFile,
      "-o",
      answerFile,
    ]
    if (model) args.push("-m", model)
    args.push("-")
    const r = await runProcess(which("codex"), args, {
      cwd: workDir,
      env: process.env,
      stdoutFile,
      stderrFile,
      timeoutMs,
      stdin: prompt,
    })
    if (!fs.existsSync(answerFile)) throw new Error(`judge produced no answer (exit ${r.exitCode}); see ${stderrFile}`)
    return checked(JSON.parse(fs.readFileSync(answerFile, "utf8")), judgeAnswer, answerFile)
  }
  if (family === "gemini") {
    // agy may read files around its working directory, so keep it away from labels.json.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "read-"))
    const { args, stdin } = geminiJudgeCall({ prompt, schema, model })
    await runProcess(which("agy"), args, {
      stdin,
      cwd,
      env: process.env,
      stdoutFile,
      stderrFile,
      timeoutMs,
    })
    fs.rmSync(cwd, { recursive: true, force: true })
    return parseGeminiJudge(fs.readFileSync(stdoutFile, "utf8"))
  }
  const args = [
    "-p",
    "--output-format",
    "json",
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--tools",
    "",
    "--no-session-persistence",
    "--json-schema",
    JSON.stringify(schema),
  ]
  if (model) args.push("--model", model)
  const r = await runProcess(which("claude"), args, {
    cwd: workDir,
    env: process.env,
    stdoutFile,
    stderrFile,
    timeoutMs,
    stdin: prompt,
  })
  const parsed: unknown = JSON.parse(fs.readFileSync(stdoutFile, "utf8"))
  if (!isRecord(parsed) || !parsed.structured_output)
    throw new Error(`judge produced no structured output (exit ${r.exitCode})`)
  return checked(parsed.structured_output, judgeAnswer, stdoutFile)
}
