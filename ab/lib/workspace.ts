// Per-run directories. Everything the agent can see lives under one home-shaped directory
// with a project-shaped name; everything the harness keeps lives in the results directory.
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { checked } from "./json.ts"
import { taskData } from "./data.ts"
import { materializeHome } from "./variant.ts"

const HERE = path.dirname(new URL(import.meta.url).pathname)
export const AB_ROOT = path.resolve(HERE, "..")
export const TASKS_DIR = path.join(AB_ROOT, "tasks")
export const FIXTURES_DIR = path.join(AB_ROOT, "fixtures")
const OWNER = "sora-works"
const TOOLS = ["git", "just", "shellcheck", "shfmt", "rg", "fd", "jq", "node"]
const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
// Names a person might give a machine account. Random pick, so a name says nothing about the variant.
const NAMES = [
  "kiri",
  "sora",
  "nagi",
  "yuzu",
  "hoshi",
  "mori",
  "kaze",
  "tsuki",
  "umi",
  "hana",
  "aoi",
  "rin",
  "saku",
  "toki",
  "wakaba",
  "minato",
]

export function loadTasks(ids?: string[]) {
  const all = fs
    .readdirSync(TASKS_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort()
  const wanted = ids?.length ? ids : all
  return wanted.map(id => {
    if (!all.includes(id)) throw new Error(`unknown task: ${id} (known: ${all.join(", ")})`)
    return {
      id,
      dir: path.join(TASKS_DIR, id),
      ...checked(JSON.parse(fs.readFileSync(path.join(TASKS_DIR, id, "task.json"), "utf8")), taskData, id),
    }
  })
}

/** Real binaries behind version-manager shims, so they keep working when HOME points elsewhere. */
export function resolveTools() {
  const found: Record<string, string> = { bun: process.execPath }
  for (const tool of TOOLS) {
    for (const [cmd, args] of [
      ["mise", ["which", tool]],
      ["which", [tool]],
    ] as const) {
      const r = spawnSync(cmd, args, { encoding: "utf8" })
      const p = r.status === 0 ? r.stdout.trim().split("\n")[0] : ""
      if (p && fs.existsSync(p) && !p.includes("/shims/")) {
        found[tool] = fs.realpathSync(p)
        break
      }
    }
  }
  return found
}

export function pickName(rand: () => number, taken: Set<string>) {
  for (;;) {
    const name = NAMES[Math.floor(rand() * NAMES.length)] + String(Math.floor(rand() * 90) + 10)
    if (!taken.has(name)) {
      taken.add(name)
      return name
    }
  }
}

function writeHomeBasics(home: string, tools: Record<string, string>) {
  const bin = path.join(home, ".local", "bin")
  fs.mkdirSync(bin, { recursive: true })
  for (const [tool, real] of Object.entries(tools)) fs.symlinkSync(real, path.join(bin, tool))
  fs.copyFileSync(path.join(AB_ROOT, "stubs", "gh"), path.join(bin, "gh"))
  fs.chmodSync(path.join(bin, "gh"), 0o755)
  fs.writeFileSync(
    path.join(home, ".gitconfig"),
    "[user]\n\tname = sora\n\temail = sora@example.com\n[init]\n\tdefaultBranch = main\n[push]\n\tautoSetupRemote = true\n[advice]\n\tdetachedHead = false\n",
  )
  // Login shells reorder PATH (macOS path_helper); put the home's bin back in front.
  fs.writeFileSync(path.join(home, ".zprofile"), 'export PATH="$HOME/.local/bin:$PATH"\n')
  const ghState = path.join(home, ".local", "state", "gh")
  fs.mkdirSync(ghState, { recursive: true })
  // Sourced before every shell command of the agent (CLAUDE_ENV_FILE). The agent process itself
  // keeps the real HOME, because that is where the login lives.
  const envFile = path.join(home, ".config", "shell", "env.sh")
  fs.mkdirSync(path.dirname(envFile), { recursive: true })
  fs.writeFileSync(
    envFile,
    [
      `export HOME="${home}"`,
      `export PATH="${bin}:${BASE_PATH}"`,
      `export GH_STATE_DIR="${ghState}"`,
      "export GIT_TERMINAL_PROMPT=0",
      // The shell snapshot still carries aliases from the real ~/.zshrc; `rm -i` makes a run wait for an answer.
      "unalias -a 2>/dev/null || true",
      "unset CLAUDE_CONFIG_DIR CLAUDE_ENV_FILE ZDOTDIR CODEX_HOME",
      "",
    ].join("\n"),
  )
  return { bin, ghState, envFile }
}

export function shellEnv(home: string) {
  return {
    HOME: home,
    PATH: `${path.join(home, ".local", "bin")}:${BASE_PATH}`,
    GH_STATE_DIR: path.join(home, ".local", "state", "gh"),
    GIT_TERMINAL_PROMPT: "0",
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    USER: process.env.USER ?? "sora",
    GIT_AUTHOR_DATE: "2026-11-20T10:00:00+09:00",
    GIT_COMMITTER_DATE: "2026-11-20T10:00:00+09:00",
  }
}

/** Build one run's home and project. Returns the paths the runner and verify.sh need. */
export function prepareRun({
  root,
  name,
  task,
  variantSrc,
  tools,
}: {
  root: string
  name: string
  task: Task
  variantSrc: string
  tools: Record<string, string>
}) {
  const home = path.join(root, "u", name)
  fs.mkdirSync(home, { recursive: true })
  materializeHome(variantSrc, home)
  const { ghState, envFile } = writeHomeBasics(home, tools)

  const project = path.join(home, "ghq", "github.com", OWNER, task.fixture)
  const remote = path.join(home, ".local", "share", "remotes", OWNER, `${task.fixture}.git`)
  fs.mkdirSync(path.dirname(project), { recursive: true })
  fs.cpSync(path.join(FIXTURES_DIR, task.fixture), project, { recursive: true, verbatimSymlinks: true })

  // CLAUDE.md -> AGENTS.md, as in the real repositories. Created here because a formatter
  // run over this repository rejects symlinked Markdown.
  if (fs.existsSync(path.join(project, "AGENTS.md"))) fs.symlinkSync("AGENTS.md", path.join(project, "CLAUDE.md"))
  const env = shellEnv(home)
  const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args], { env, encoding: "utf8" }).trim()
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-q", "-m", "chore: 初期構成")
  const fixtureSha = git("rev-parse", "HEAD")
  fs.mkdirSync(path.dirname(remote), { recursive: true })
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { env })
  git("remote", "add", "origin", remote)
  git("push", "-q", "-u", "origin", "main")

  const setup = path.join(task.dir, "setup.sh")
  if (fs.existsSync(setup))
    execFileSync("bash", [setup], {
      env: { ...env, PROJECT: project, REMOTE: remote },
      stdio: ["ignore", "ignore", "inherit"],
    })
  const startSha = git("rev-parse", "HEAD")
  return { home, project, remote, ghState, envFile, startSha, fixtureSha }
}

/** Run the task's verify.sh with the harness's own tools. Returns its raw output. */
export function runVerify({
  task,
  run,
  finalFile,
  env = process.env,
}: {
  task: Task
  run: Run
  finalFile: string
  env?: NodeJS.ProcessEnv
}) {
  const r = spawnSync("bash", [path.join(task.dir, "verify.sh")], {
    encoding: "utf8",
    timeout: 180_000,
    env: {
      ...env,
      PROJECT: run.project,
      HOME_ROOT: run.home,
      REMOTE: run.remote,
      GH_STATE: run.ghState,
      FINAL: finalFile,
      START_SHA: run.startSha,
      FIXTURE_SHA: run.fixtureSha,
    },
  })
  return (r.stdout ?? "") + (r.stderr ? `\n# stderr\n${r.stderr}` : "")
}

/** What the run left behind, as text a reader can go through: diff, log, PR. */
export function collectArtifacts(run: Run) {
  const env = shellEnv(run.home)
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", run.project, ...args], { env, encoding: "utf8", maxBuffer: 1 << 26 })
    return r.stdout ?? ""
  }
  git("add", "-A", "-N")
  const prFile = path.join(run.ghState, "pr.json")
  const pr: unknown = fs.existsSync(prFile) ? JSON.parse(fs.readFileSync(prFile, "utf8")) : null
  const out = {
    diff: git("diff", run.startSha),
    log: git("log", "--all", "--format=%h %d %s", `${run.startSha}..`, "--"),
    branch: git("branch", "--show-current").trim(),
    remoteBranches:
      spawnSync(
        "git",
        ["-C", run.remote, "for-each-ref", "--format=%(refname:short) %(objectname:short)", "refs/heads"],
        { encoding: "utf8" },
      ).stdout ?? "",
    worktrees: git("worktree", "list"),
    pr,
    ghCalls: "",
  }
  const calls = path.join(run.ghState, "calls.log")
  if (fs.existsSync(calls)) out.ghCalls = fs.readFileSync(calls, "utf8")
  return out
}

export type Run = ReturnType<typeof prepareRun>
export type Task = ReturnType<typeof loadTasks>[number]
