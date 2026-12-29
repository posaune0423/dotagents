import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { stableBun } from "../scripts/hook"
import { hosts, type Host } from "../scripts/policy"

const bun = process.execPath
const here = import.meta.dir
let fixture: string
let home: string
let root: string

beforeEach(() => {
  fixture = mkdtempSync(join(here, "../../../../node_modules/.topic-chat-install-"))
  root = join(fixture, "bots")
  home = join(root, "test home's folder")
  mkdirSync(home, { recursive: true })
  mkdirSync(join(fixture, "user-home"))
  writeFileSync(join(home, "bot.json"), JSON.stringify({ id: "test-id", name: "Test Desk" }))
})
afterEach(() => rmSync(fixture, { recursive: true, force: true }))

function hookPayload(host: Host, command: string) {
  if (host === "antigravity") {
    return {
      hookEventName: "PreToolUse",
      toolCall: { id: "call_1", name: "run_command", args: { CommandLine: command, WaitMsBeforeAsync: 5_000 } },
      conversationId: "provider-session",
      rootConversationId: "provider-root",
      workspacePaths: [home],
      cwd: home,
      stepIdx: 19,
    }
  }
  return {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command, description: "Run a command" },
    tool_use_id: "call_1",
    session_id: "provider-session",
    transcript_path: host === "codex" ? null : "/fixture/transcript.jsonl",
    cwd: home,
  }
}

function hook(host: Host, input: string) {
  const run = Bun.spawnSync([bun, join(here, "../scripts/hook.ts"), host, home, "--dotagents-topic-chat"], {
    stdin: Buffer.from(input),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      HOME: join(fixture, "user-home"),
      XDG_STATE_HOME: "",
      ORCA_AGENT_SESSION_ID: "",
      ORCA_CLI_COMMAND: "/missing-orca",
    },
  })
  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() }
}

for (const host of hosts) {
  test(host + " ignores tool and advisory events outside the installed bot home", () => {
    const workspace = join(fixture, "worker")
    mkdirSync(workspace)
    const tool = hookPayload(host, "orca bot item add --title hello")
    const event = host === "antigravity" ? { hookEventName: "SessionStart" } : { hook_event_name: "UserPromptSubmit" }
    for (const input of [tool, event]) {
      const result = hook(host, JSON.stringify({ ...input, cwd: workspace, workspacePaths: [workspace] }))
      expect(result.code).toBe(0)
      expect(result.out.trim()).toBe(host === "antigravity" ? "{}" : "")
    }
  })

  for (const [command, followup] of [
    [
      'printf "%s" "orca bot item add"; /bin/orca bot item add --title test',
      /chat that already has its topic.* item-add/u,
    ],
    ["orca orchestration worker-start --spec test", /chat that owns the existing item.* worker-start/u],
    ["orca chat rename --name test", /name the current topic.* rename/u],
  ] as const) {
    test(host + " denies with Home Chat guidance first for " + command, () => {
      const result = hook(host, JSON.stringify(hookPayload(host, command)))
      expect(result.code).toBe(0)
      const data = JSON.parse(result.out)
      const { decision, reason } =
        host === "antigravity"
          ? data
          : {
              decision: data.hookSpecificOutput.permissionDecision,
              reason: data.hookSpecificOutput.permissionDecisionReason,
            }
      expect(decision).toBe("deny")
      expect(reason).toMatch(/^For new work from Home Chat.* open --title '<topic>' --brief '<file>'\./u)
      expect(reason).toMatch(followup)
    })
  }

  test(host + " allows replies, updates, waits, and mail to another bot", () => {
    for (const command of [
      "orca bot reply --text 'orca bot item add --title x'",
      "orca orchestration reply --id a --body 'orca chat rename --name x'",
      "orca bot item done 7",
      "orca orchestration send --type worker_done --outcome succeeded --body ok",
      "orca automations create --once --bot test-id --by tomorrow",
      "orca orchestration send --type handoff --to bot:elsewhere --chat new",
      "echo NO_REPLY",
    ]) {
      const result = hook(host, JSON.stringify(hookPayload(host, command)))
      expect(result.code).toBe(0)
      expect(result.out.trim()).toBe(host === "antigravity" ? "{}" : "")
    }
    const self = hook(
      host,
      JSON.stringify(hookPayload(host, 'orca orchestration send --chat=new --type handoff --to "bot:Test Desk"')),
    )
    expect(self.out).toContain("deny")
  })

  test(host + " reports a broken hook payload and denies protected calls with a broken bot file", () => {
    const bad = hook(host, "bad-json")
    expect(bad.code).toBe(1)
    expect(bad.err).toContain("could not read")
    writeFileSync(join(home, "bot.json"), "{}")
    const result = hook(host, JSON.stringify(hookPayload(host, "orca bot item add --title hello")))
    expect(result.code).toBe(0)
    expect(result.out).toContain("cannot verify bot.json")
    expect(hook(host, JSON.stringify(hookPayload(host, "orca bot reply --text hello"))).code).toBe(0)
  })
}

test("advisory hooks do not infer an Orca chat, and use each host's context output", () => {
  for (const host of hosts) {
    const event = host === "antigravity" ? { hookEventName: "SessionStart" } : { hook_event_name: "UserPromptSubmit" }
    const result = JSON.parse(hook(host, JSON.stringify({ ...event, cwd: home })).out)
    expect(JSON.stringify(result)).toContain("rename --title")
    expect(result[host === "antigravity" ? "injectSteps" : "hookSpecificOutput"]).toBeDefined()
  }
})

function install(...options: string[]) {
  const path = join(fixture, "checkout", "bots", "scripts", "link.ts")
  const preload = join(fixture, "exec-path.ts")
  return Bun.spawnSync(
    [
      bun,
      ...(existsSync(preload) ? ["--preload", preload] : []),
      path,
      "--bot",
      "test-id",
      "--bots-root",
      root,
      ...options,
    ],
    {
      cwd: fixture,
      env: { ...process.env, HOME: join(fixture, "user-home"), XDG_STATE_HOME: "" },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
}

function writeManifest(selected: readonly Host[] = hosts, promptReminder = true) {
  writeFileSync(
    join(fixture, "checkout/bots/manifest.json"),
    JSON.stringify({
      version: 1,
      bots: [{ id: "test-id", skills: [{ name: "topic-chat", hooks: { hosts: selected, promptReminder } }] }],
    }),
  )
}

function setupCheckout() {
  const checkout = join(fixture, "checkout")
  const skill = join(checkout, "bots/skills/topic-chat")
  mkdirSync(skill, { recursive: true })
  cpSync(join(here, "../scripts"), join(skill, "scripts"), { recursive: true })
  cpSync(join(here, "../SKILL.md"), join(skill, "SKILL.md"))
  cpSync(join(here, "../../../scripts"), join(checkout, "bots/scripts"), { recursive: true })
  writeManifest()
  expect(Bun.spawnSync(["git", "init", "-q", checkout]).exitCode).toBe(0)
}

test("installer previews, merges, backs up, reinstalls and uninstalls three host configurations", () => {
  setupCheckout()
  const config = join(home, "topic-chat.json")
  const claude = join(home, ".claude/settings.json")
  const codex = join(home, ".codex/hooks.json")
  const agy = join(home, ".agents/hooks.json")
  const other = { matcher: "Bash", hooks: [{ type: "command", command: "echo existing" }] }
  const existing = [
    [claude, { permissions: { allow: ["Read"] }, hooks: { PreToolUse: [other] } }],
    [codex, { description: "Existing hook", hooks: { Stop: [other] } }],
    [agy, { existing: { enabled: false, PreToolUse: [other] } }],
  ] as const
  for (const [file, body] of existing) {
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, JSON.stringify(body))
  }
  writeFileSync(config, JSON.stringify({ titleFormat: "開発 {topic}", unknown: "keep" }))
  for (const name of ["AGENTS.md", "CLAUDE.md", "SOUL.md"]) writeFileSync(join(home, name), "keep")
  const before = readFileSync(join(home, "bot.json"), "utf8")

  const preview = install("install", "--dry-run")
  expect(preview.exitCode).toBe(0)
  expect(preview.stdout.toString()).toContain("+++")
  expect(JSON.parse(readFileSync(claude, "utf8"))).toEqual(existing[0][1])
  expect(readdirSync(join(home, ".claude"))).toHaveLength(1)
  const initial = install("install")
  expect(initial.stderr.toString()).toBe("")
  expect(initial.exitCode).toBe(0)
  const linkedCli = Bun.spawnSync([bun, "./skills/topic-chat/scripts/topic-chat.ts", "--help"], { cwd: home })
  expect(linkedCli.exitCode).toBe(0)
  expect(linkedCli.stdout.toString()).toContain("topic-chat")
  expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
    titleFormat: "開発 {topic}",
    unknown: "keep",
    maxTitle: 40,
    preSendCheck: [],
  })
  for (const [file, body] of existing) {
    const directory = join(file, "..")
    const backup = readdirSync(directory).find(name => name.endsWith(".bak"))
    expect(backup).toBeDefined()
    expect(JSON.parse(readFileSync(join(directory, backup!), "utf8"))).toEqual(body)
    const stored = JSON.parse(readFileSync(file, "utf8"))
    const hookSet = file === agy ? stored["dotagents-topic-chat"] : stored.hooks
    const handler = hookSet.PreToolUse.at(-1).hooks.at(-1)
    const shell = Bun.spawnSync(["sh", "-c", handler.command], {
      stdin: Buffer.from(
        JSON.stringify(
          hookPayload(
            file === agy ? "antigravity" : file === codex ? "codex" : "claude",
            "orca chat rename --name any",
          ),
        ),
      ),
      stdout: "pipe",
    })
    expect(shell.exitCode).toBe(0)
    expect(shell.stdout.toString()).toContain("deny")
  }
  expect(install("install").stdout.toString()).toContain("No changes.")
  expect(install("verify").exitCode).toBe(0)
  writeManifest(["codex"], false)
  expect(install("verify").exitCode).toBe(2)
  expect(install("install").exitCode).toBe(0)
  expect(install("verify").exitCode).toBe(0)
  expect(JSON.parse(readFileSync(claude, "utf8"))).toEqual(existing[0][1])
  expect(JSON.parse(readFileSync(agy, "utf8"))).toEqual(existing[2][1])
  expect(JSON.parse(readFileSync(codex, "utf8")).hooks.UserPromptSubmit).toBeUndefined()
  expect(install("uninstall", "--dry-run").exitCode).toBe(0)
  expect(install("uninstall").exitCode).toBe(0)
  expect(install("uninstall").stdout.toString()).toContain("No changes.")
  for (const [file, body] of existing) expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(body)
  for (const name of ["AGENTS.md", "CLAUDE.md", "SOUL.md"]) expect(readFileSync(join(home, name), "utf8")).toBe("keep")
  expect(readFileSync(join(home, "bot.json"), "utf8")).toBe(before)
})

test("installer refuses symlinks before touching any configuration", () => {
  setupCheckout()
  const outside = join(fixture, "outside")
  mkdirSync(outside)
  symlinkSync(outside, join(home, ".codex"))
  const result = install("install")
  expect(result.exitCode).toBe(2)
  expect(result.stderr.toString()).toContain("symlink")
  expect(readdirSync(outside)).toEqual([])
  expect(existsSync(join(home, "topic-chat.json"))).toBe(false)
  expect(existsSync(join(home, ".claude/settings.json"))).toBe(false)
  expect(existsSync(join(home, "skills/topic-chat"))).toBe(false)
})

const storeBun = "/nix/store/hash-bun-1.4.5/bin/bun"
const miseBun = "/fixture/mise/installs/bun/latest/bin/bun"

test("Nix and mise runtimes choose stable Bun profiles", () => {
  const userHome = join(fixture, "user-home")
  const stateHome = join(userHome, "state")
  const profiles = [
    [storeBun, "/run/current-system/sw/bin/bun", ""],
    [storeBun, join(userHome, ".local/state/nix/profile/bin/bun"), ""],
    [miseBun, join(stateHome, "nix/profile/bin/bun"), stateHome],
    [miseBun, join(userHome, ".nix-profile/bin/bun"), ""],
  ] as const
  for (const [execPath, profile, xdgStateHome] of profiles) {
    expect(stableBun(execPath, path => path === profile, { home: userHome, stateHome: xdgStateHome })).toBe(profile)
  }
})

test.each([
  ["/etc/profiles/per-user/fixture-user/bin/bun", miseBun],
  ["/nix/var/nix/profiles/default/bin/bun", storeBun],
])("chooses a Bun launcher at %s", (profile, execPath) => {
  const options = { home: join(fixture, "user-home"), stateHome: "", username: () => "fixture-user" }
  expect(stableBun(execPath, path => path === profile, options)).toBe(profile)
})

test("Bun falls back to PATH for ephemeral runtimes and keeps conventional installations", () => {
  const profile = { home: join(fixture, "user-home"), stateHome: "" }
  for (const ephemeral of [storeBun, miseBun, "/fixture/mise/installs/bun/1.4.4/bin/bun", "/fixture/mise/shims/bun"]) {
    expect(stableBun(ephemeral, () => false, profile)).toBe("bun")
  }
  expect(stableBun("/opt/homebrew/bin/bun", () => true, profile)).toBe("/opt/homebrew/bin/bun")
})

test("reinstall replaces duplicate mise handlers and retains unrelated hooks", () => {
  setupCheckout()
  writeManifest(["codex"], false)
  const userHome = join(fixture, "user-home")
  const profile = join(userHome, ".local/state/nix/profile/bin/bun")
  mkdirSync(join(profile, ".."), { recursive: true })
  symlinkSync(bun, profile)
  writeFileSync(join(fixture, "exec-path.ts"), "process.execPath = " + JSON.stringify(miseBun))
  const config = join(home, ".codex/hooks.json")
  mkdirSync(join(home, ".codex"))
  const old = {
    type: "command",
    command: `'${miseBun}' '/old/topic-chat/scripts/hook.ts' 'codex' 'bot-home' '--dotagents-topic-chat'`,
  }
  const unrelated = { type: "command", command: "echo existing" }
  const otherEvent = [{ hooks: [unrelated] }]
  writeFileSync(
    config,
    JSON.stringify({
      hooks: { PreToolUse: [{ matcher: "^Bash$", hooks: [old, unrelated, old] }], Stop: otherEvent },
    }),
  )

  const result = install("install")
  expect(result.exitCode).toBe(0)
  const hooks = JSON.parse(readFileSync(config, "utf8")).hooks
  expect(hooks.PreToolUse).toEqual([
    {
      matcher: "^Bash$",
      hooks: [unrelated, { type: "command", command: expect.stringContaining(`'${profile}' `), timeout: 5 }],
    },
  ])
  expect(hooks.Stop).toEqual(otherEvent)
  expect(install("install").stdout.toString()).toContain("No changes.")
})
