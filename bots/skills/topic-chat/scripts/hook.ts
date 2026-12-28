import { spawnSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, sep } from "node:path"
import { readIdentity, record } from "./orca"
import { commandTargets, hosts, type Host } from "./policy"

export function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'"
}

function systemUsername(): string | undefined {
  // Bun's userInfo reads USER, which launchers may leave unset or replace.
  const id = Bun.which("/usr/bin/id") ?? Bun.which("/run/current-system/sw/bin/id")
  if (!id) return
  const result = spawnSync(id, ["-un"], { encoding: "utf8", env: {}, timeout: 750 })
  if (result.status === 0) return result.stdout.trim() || undefined
}

/** Use a profile launcher that survives Nix GC and mise upgrades. */
export function stableBun(
  execPath = process.execPath,
  executable = (path: string) => Bun.which(path) !== null,
  { home = homedir(), stateHome = process.env.XDG_STATE_HOME, username = systemUsername } = {},
): string {
  const managed =
    execPath.startsWith("/nix/store/") ||
    execPath.includes(`${sep}installs${sep}bun${sep}`) ||
    execPath.includes(`${sep}mise${sep}shims${sep}`)
  if (!managed) return execPath
  const state = stateHome && isAbsolute(stateHome) ? stateHome : join(home, ".local/state")
  const existing = [
    join(state, "nix/profile/bin/bun"),
    join(home, ".nix-profile/bin/bun"),
    "/run/current-system/sw/bin/bun",
  ].find(executable)
  if (existing) return existing
  const user = username()
  const candidates = ["/nix/var/nix/profiles/default/bin/bun"]
  if (user) candidates.unshift(join("/etc/profiles/per-user", user, "bin/bun"))
  return candidates.find(executable) ?? "bun"
}

export function cliCommand(home: string): string {
  return [stableBun(), join(import.meta.dir, "topic-chat.ts"), "--home", home].map(shellQuote).join(" ")
}

function guidance(home: string) {
  return (
    "In a new owner chat or an existing discussion thread with an automatic title, name the current chat before starting work: " +
    cliCommand(home) +
    " rename --title '<topic>'. Keep replies and item follow-ups in their original chat."
  )
}

const aliases = {
  item: "item-add",
  worker: "worker-start",
  automation: "automation create|edit",
  open: "open",
  rename: "rename",
}

const followupContexts: Partial<Record<keyof typeof aliases, string>> = {
  item: "In a chat that already has its topic",
  worker: "In a chat that already has its topic, or with --item in the chat that owns the existing item",
  rename: "To name the current topic, thread, or fixed automation chat",
}

async function main(host: Host, home: string) {
  const raw = record(JSON.parse(await Bun.stdin.text()))
  const agy = host === "antigravity"
  const event = agy ? raw.hookEventName : raw.hook_event_name
  if (typeof raw.cwd !== "string" || realpathSync(raw.cwd) !== realpathSync(home)) {
    if (agy) console.log("{}")
    return
  }

  if (event === (agy ? "SessionStart" : "UserPromptSubmit")) {
    const hint = guidance(home)
    console.log(
      JSON.stringify(
        agy
          ? { injectSteps: [{ systemMessage: { systemMessage: hint } }] }
          : { hookSpecificOutput: { hookEventName: event, additionalContext: hint } },
      ),
    )
    return
  }

  if (event !== "PreToolUse") return
  const tool = agy ? record(raw.toolCall) : raw
  if ((agy ? tool.name : tool.tool_name) !== (agy ? "run_command" : "Bash")) return
  const input = record(agy ? tool.args : tool.tool_input)
  const command = agy ? input.CommandLine : input.command
  if (typeof command !== "string") throw new Error("shell command not present in hook input")

  const executable = process.env.ORCA_CLI_COMMAND
  let targets = commandTargets(command, undefined, executable)
  let reason: string | undefined
  if (targets.length) {
    try {
      targets = commandTargets(command, readIdentity(home), executable)
    } catch {
      reason =
        "topic-chat cannot verify bot.json. Fix the bot home configuration before running protected Orca commands."
    }
    if (!reason && targets.length) {
      const cli = cliCommand(home)
      const followups: string[] = []
      const otherAliases: string[] = []
      for (const target of targets) {
        const context = followupContexts[target]
        if (context) followups.push(`${context}, use ${cli} ${aliases[target]}.`)
        else otherAliases.push(aliases[target])
      }
      if (followups.length) {
        followups.unshift(
          `For new work from Home Chat or an independent run, use ${cli} open --title '<topic>' --brief '<file>'.`,
        )
      }
      if (otherAliases.length) {
        followups.push(
          `Use ${cli} ${otherAliases.join(" or ")} so topic-chat can verify the destination before changing Orca.`,
        )
      }
      reason = followups.join(" ")
    }
  }
  if (agy) {
    console.log(JSON.stringify(reason ? { decision: "deny", reason } : {}))
  } else if (reason) {
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    )
  }
}

if (import.meta.main) {
  const [host, home, marker] = process.argv.slice(2)
  try {
    if (!hosts.includes(host as Host) || !home || marker !== "--dotagents-topic-chat") {
      throw new Error("invalid hook invocation")
    }
    await main(host as Host, home)
  } catch {
    console.error(
      "topic-chat hook could not read its input or configuration. Check the installation in references/setup.md.",
    )
    process.exitCode = 1
  }
}
