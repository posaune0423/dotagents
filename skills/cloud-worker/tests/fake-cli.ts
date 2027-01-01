import { appendFileSync, existsSync } from "node:fs"
import { basename, join } from "node:path"
import { createInterface } from "node:readline"
import { isatty } from "node:tty"

const kind = basename(Bun.main)
const args = Bun.argv.slice(2)
const root = join(import.meta.dir, "..")
const commit = "a".repeat(40)
const log = (entry: object) => appendFileSync(join(root, "effects.log"), JSON.stringify(entry) + "\n")
const emit = (value: object) => console.log(JSON.stringify(value))

if (kind === "orca") {
  if (args[0] === "agent" && args[1] === "show") {
    emit({ ok: true, result: { kind: "chat", orcaSessionId: args[2].replace(/^orca_session_id:/, "") } })
  } else if (args[0] === "agent" && args[1] === "send") {
    log({ kind: "wake", chat: args[2], body: args[3] })
    emit({ ok: true, result: { requestId: "wake-once" } })
  } else if (args[2] === "show") {
    emit({
      ok: true,
      result: {
        item: { number: 1250, uid: "item-id", owner: { botId: "public-bot-id" }, chat: { id: "chat-fixture" } },
      },
    })
  } else if (args[2] === "comment") {
    log({ kind: "notify", item: args[3], body: await Bun.stdin.text() })
    if (existsSync(join(root, "drop-receipt"))) process.exit(21)
    emit({ ok: true })
  } else process.exit(22)
} else if (kind === "browse") {
  const url = "https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ"
  if (args[0] === "status") {
    emit({ extension: { browsers: [{ id: "fixture-chrome", connected: true }] } })
  } else if (args[0] === "tabs") {
    emit({ tabs: [{ browser: "fixture-chrome", window: 123, tab: 456, url }] })
  } else if (args[0] === "execute" && args[2] === "456") {
    const script = args.at(-1) ?? ""
    const target = JSON.parse(script.slice(script.lastIndexOf(', {"url":') + 2, -2))
    if (target.url !== url) process.exit(27)
    emit({
      url,
      state: "completed",
      answer: {
        repo: "owner/public-repo",
        commit,
        resultKey: existsSync(join(root, "wrong-turn")) ? "unrelated" : target.resultKey,
        result: "Public answer",
        taskStatus: "refused",
      },
    })
  } else process.exit(27)
} else if (kind === "git") {
  if (args.includes("ls-remote")) console.log(`${commit}\trefs/heads/main`)
  else if (args.includes("--show-toplevel")) console.log(process.cwd())
  else if (args.includes("get-url")) console.log("https://github.com/owner/public-repo.git")
  else if (args.includes("symbolic-ref")) console.log("refs/heads/main")
  else if (args.includes("status")) process.exit(0)
  else if (args.includes("rev-parse")) console.log(commit)
  else if (!args.includes("clone")) process.exit(23)
} else if (["codex", "claude"].includes(kind)) {
  if (process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.CCR_FORCE_BUNDLE) process.exit(24)
  if (args[0] === "--version") console.log(kind === "codex" ? "codex-cli 0.180.0" : "2.1.358 (Claude Code)")
  else if (args[0] === "app-server") {
    const lines = createInterface({ input: process.stdin })
    for await (const line of lines) {
      const request = JSON.parse(line)
      if (request.method === "initialize") emit({ id: 0, result: {} })
      if (request.method === "account/read") {
        emit({
          id: 1,
          result: {
            userId: "user-individual",
            account: { type: "chatgpt", planType: "plus" },
            workspaceRouting: { chatgptAccountId: "workspace-individual" },
          },
        })
        break
      }
    }
    lines.close()
  } else if (args[0] === "auth") {
    emit({
      loggedIn: true,
      apiProvider: "firstParty",
      authMethod: "claude.ai",
      subscriptionType: "max",
      email: "fixture@example.invalid",
      orgId: "org-personal",
    })
  } else if (kind === "codex" && args[0] === "exec" && args.includes("--cloud") && args.includes("--json")) {
    log({ kind: "codex", prompt: await Bun.stdin.text() })
    emit({ type: "thread.started", thread_id: "12345678-1234-4234-9123-123456789abc" })
    emit({ type: "turn.started" })
    if (existsSync(join(root, "hold"))) await Bun.sleep(12000)
    emit({
      type: "item.completed",
      item: {
        type: "agent_message",
        phase: "final_answer",
        text: JSON.stringify({
          repo: "owner/public-repo",
          commit,
          taskStatus: "succeeded",
          result: "Fixture answer with `literal` <tag> @test",
        }),
      },
    })
    emit({ type: "turn.completed" })
  } else if (kind === "claude" && args.at(-2) === "--cloud" && process.env.CLAUDE_CODE_DISABLE_FEATURE_FLAGS === "1") {
    if (!isatty(0) || !isatty(1)) process.exit(28)
    log({ kind: "claude", prompt: args.at(-1) })
    if (existsSync(join(root, "no-claude-receipt"))) {
      console.log("Learn more")
      process.exit(1)
    }
    if (existsSync(join(root, "trust-prompt"))) {
      console.log("Yes, I trust this folder")
      await Bun.sleep(10_000)
      process.exit(29)
    }
    console.log("View: https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ?from=cli")
    if (existsSync(join(root, "hold-claude-receipt"))) await Bun.sleep(1_100)
  } else process.exit(25)
} else process.exit(26)
