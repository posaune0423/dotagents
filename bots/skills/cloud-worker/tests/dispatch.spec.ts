import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseObject, object, type Provider } from "../scripts/providers"

const entry = join(import.meta.dir, "../scripts/dispatch.ts")
const sha = "a".repeat(40)
const revision = `${sha}.${"b".repeat(64)}`
const task = 'Literal $(exit 9), `exit 9` and "quotes"'

async function fixture(
  provider: Provider,
  options: {
    wrongAccount?: boolean
    dropReceipt?: boolean
    hold?: boolean
    wrongTurn?: boolean
    holdClaudeReceipt?: boolean
    noClaudeReceipt?: "exit" | "wait"
    trustPrompt?: boolean
    prepared?: boolean
    noCodexReceipt?: boolean
    replyDuringShutdown?: boolean
    openBrowserTab?: boolean
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "cloud-worker-test-"))
  const bin = join(root, "bin")
  mkdirSync(bin)
  const fake = await Bun.file(join(import.meta.dir, "fake-cli.ts")).text()
  for (const name of ["codex", "claude", "orca", "git", "browse"]) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${fake}`, { mode: 0o700 })
  }
  if (options.dropReceipt) writeFileSync(join(root, "drop-receipt"), "")
  if (options.hold) writeFileSync(join(root, "hold"), "")
  if (options.wrongTurn) writeFileSync(join(root, "wrong-turn"), "")
  if (options.holdClaudeReceipt) writeFileSync(join(root, "hold-claude-receipt"), "")
  if (options.noClaudeReceipt) writeFileSync(join(root, "no-claude-receipt"), options.noClaudeReceipt)
  if (options.noCodexReceipt) writeFileSync(join(root, "no-codex-receipt"), "")
  if (options.trustPrompt) writeFileSync(join(root, "trust-prompt"), "")
  if (options.replyDuringShutdown) writeFileSync(join(root, "reply-during-shutdown"), "")
  if (options.openBrowserTab) writeFileSync(join(root, "open-browser-tab"), "")
  const prepared = join(root, "public-checkout")
  if (options.prepared) mkdirSync(prepared)
  const resolver = join(root, "resolve.ts")
  writeFileSync(
    resolver,
    `
    if (Bun.argv.slice(2).join(' ') !== '--provider ${provider} --repo owner/public-repo --ref ${sha} --bot public --json') process.exit(3)
    console.log(JSON.stringify({ revision: '${revision}', skills: ['probe'], instructions: 'Run the public probe.' }))
  `,
  )
  const config = join(root, "approval.json")
  const account =
    provider === "codex" ? ["user-individual", "workspace-individual"] : ["fixture@example.invalid", "org-personal"]
  writeFileSync(
    config,
    JSON.stringify({
      routes: [
        {
          provider,
          bot: "public",
          botId: "public-bot-id",
          repo: "owner/public-repo",
          ref: "main",
          scope: "personal-subscription",
          github: "public-direct",
          includedUsage: true,
          accountHome: root,
          environment: "env_test",
          claudeBrowser: { connection: "fixture-chrome", window: 123 },
          claudeCheckout: options.prepared ? prepared : undefined,
          autoCollect: !options.wrongTurn,
          verifiedUntil: new Date(Date.now() + 60_000).toISOString(),
          accountFingerprint: options.wrongAccount
            ? "0".repeat(64)
            : Bun.CryptoHasher.hash("sha256", JSON.stringify([provider, ...account]), "hex"),
        },
      ],
    }),
    { mode: 0o600 },
  )

  const botHome = join(root, "bot-home")
  mkdirSync(botHome)
  async function command(args: string[], input?: string) {
    const child = Bun.spawn([process.execPath, entry, ...args], {
      cwd: botHome,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CLOUD_WORKER_CONFIG: config,
        CLOUD_WORKER_RESOLVER: resolver,
        CLOUD_WORKER_STATE: join(root, "state"),
        ORCA_AGENT_SESSION_ID: "chat-fixture",
        ANTHROPIC_API_KEY: "should-not-reach-provider",
        OPENAI_API_KEY: "should-not-reach-provider",
        CCR_FORCE_BUNDLE: "1",
      },
      stdin: input ? Buffer.from(input) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    return { code, stdout, stderr, data: parseObject(stdout) }
  }
  return {
    start: (mode = "start", timeout = "12") =>
      command(
        [
          mode,
          "--id",
          "same-job",
          "--provider",
          provider,
          "--repo",
          "owner/public-repo",
          "--ref",
          "main",
          "--commit",
          sha,
          "--bot",
          "public",
          "--item",
          "1250",
          "--with-skills",
          "--timeout",
          timeout,
        ],
        task,
      ),
    async result(state: string) {
      const until = Date.now() + 8_000
      while (Date.now() < until) {
        const { data } = await command(["status", "--id", "same-job"])
        if (data.notification === state && data.wakeNotification === "sent") return data
        await Bun.sleep(50)
      }
      throw new Error(JSON.stringify(await command(["status", "--id", "same-job"])))
    },
    async receipt(state = "unconfirmed") {
      const until = Date.now() + 8_000
      while (Date.now() < until) {
        const { data } = await command(["status", "--id", "same-job"])
        if (data.receiptNotification === state) return data
        await Bun.sleep(50)
      }
      throw new Error("The receipt status was not recorded.")
    },
    collect: () => command(["collect", "--id", "same-job"]),
    allowMatchingTurn: () => rmSync(join(root, "wrong-turn"), { force: true }),
    renderClaudeResult: (mode: string) => writeFileSync(join(root, "rendered-claude-result"), mode),
    resume: () => command(["resume", "--id", "same-job"]),
    allowShutdownReply: () => rmSync(join(root, "reply-during-shutdown"), { force: true }),
    cancel: () => command(["cancel", "--id", "same-job"]),
    async waitForThread() {
      const until = Date.now() + 8_000
      while (Date.now() < until) {
        const { data } = await command(["status", "--id", "same-job"])
        if (data.remote) return
        await Bun.sleep(50)
      }
      throw new Error("The Cloud CLI did not report its session ID.")
    },
    log: () => readFileSync(join(root, "effects.log"), "utf8").trim().split("\n").map(parseObject),
    effects: () => Bun.file(join(root, "effects.log")).exists(),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test("Bot-home plan pins skills without launching or notifying either service", async () => {
  const f = await fixture("claude", { prepared: true })
  try {
    const plan = await f.start("plan")
    expect({ code: plan.code, error: plan.stderr }).toEqual({ code: 0, error: "" })
    expect(plan.data.skills).toEqual({ revision, names: ["probe"] })
    expect(plan.data.automaticCollection).toBe(true)
    expect(plan.data.preparedCheckout).toBe(true)
    expect(await f.effects()).toBe(false)
  } finally {
    f.cleanup()
  }
})

test("Claude persists a terminal receipt before exit and then collects from the Bot home without manual collection", async () => {
  const f = await fixture("claude", { holdClaudeReceipt: true, prepared: true, openBrowserTab: true })
  try {
    expect((await f.start()).code).toBe(0)
    await f.waitForThread()
    expect(f.log().map(entry => entry.kind)).toEqual(["claude"])
    expect(object((await f.result("sent")).outcome).status).toBe("refused")
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual([
      "claude",
      "notify",
      "browse-open",
      "browse-close",
      "notify",
      "wake",
    ])
  } finally {
    f.cleanup()
  }
})

test("Claude refuses to replay a missing receipt or automatically approve workspace trust", async () => {
  for (const [options, expected] of [
    [{ noClaudeReceipt: "exit" }, { status: "launch_unconfirmed", detail: "cli_exited_without_receipt" }],
    [{ trustPrompt: true }, { status: "approval_required", detail: "workspace_trust_required" }],
  ] as const) {
    const f = await fixture("claude", options)
    try {
      expect((await f.start()).code).toBe(0)
      const result = await f.result("sent")
      expect(result.outcome).toEqual(expected)
      expect(result.remote).toBeUndefined()
      await f.start()
      await f.resume()
      expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify", "wake"])
    } finally {
      f.cleanup()
    }
  }
})

test("Claude reports that the receipt deadline elapsed without assuming a failed send", async () => {
  const f = await fixture("claude", { noClaudeReceipt: "wait" })
  try {
    expect((await f.start("start", "2")).code).toBe(0)
    const result = await f.result("sent")
    expect(result.outcome).toEqual({ status: "launch_unconfirmed", detail: "receipt_wait_deadline_elapsed" })
    expect(result.remote).toBeUndefined()
    await f.start()
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify", "wake"])
  } finally {
    f.cleanup()
  }
})

test("concurrent starts dispatch once, pin the resolver result, and publish one local item comment", async () => {
  const f = await fixture("codex")
  try {
    const started = await Promise.all([f.start(), f.start()])
    expect(started.map(({ code, stderr }) => ({ code, stderr }))).toEqual([
      { code: 0, stderr: "" },
      { code: 0, stderr: "" },
    ])
    const result = await f.result("sent")
    expect(result.skills).toEqual({ revision, names: ["probe"] })
    expect(object(result.outcome)).toEqual({
      status: "succeeded",
      collection: "verified",
      taskStatus: "succeeded",
      response: "Fixture answer with `literal` <tag> @test",
    })
    expect(object(result.remote).id).toBe("12345678-1234-4234-9123-123456789abc")
    await f.resume()
    await f.start()
    const log = f.log()
    expect(log.map(entry => entry.kind)).toEqual(["codex", "notify", "wake"])
    expect(log[0].prompt).toContain(JSON.stringify(task))
    expect(log[0].prompt).toContain("Run the public probe.")
    expect(log[1].item).toBe("1250")
    expect(log[1].body).toContain("untrusted data")
    expect(log[1].body).not.toContain("<tag>")
    expect(log[2]).toMatchObject({ chat: "orca_session_id:chat-fixture", kind: "wake" })
    expect(log[2].body).not.toContain("Fixture answer")
  } finally {
    f.cleanup()
  }
})

test("Codex with no receipt is unconfirmed and the same job is never sent again", async () => {
  const f = await fixture("codex", { noCodexReceipt: true })
  try {
    expect((await f.start()).code).toBe(0)
    const result = await f.result("sent")
    expect(result.outcome).toEqual({ status: "launch_unconfirmed" })
    expect(result.remote).toBeUndefined()
    await f.start()
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["codex", "notify", "wake"])
  } finally {
    f.cleanup()
  }
})

test("resuming after the deadline preserves the answer arriving during Codex shutdown", async () => {
  const f = await fixture("codex", { replyDuringShutdown: true })
  try {
    const start = await f.start("start", "3")
    expect(start.code).toBe(0)
    await f.waitForThread()
    await Bun.sleep(Number(start.data.deadline) - Date.now() + 350)
    const resume = await f.resume()
    expect(resume.data.outcome).toBeUndefined()
    f.allowShutdownReply()
    expect(object((await f.result("sent")).outcome).status).toBe("succeeded")
    expect(f.log().map(entry => entry.kind)).toEqual(["codex", "notify", "wake"])
  } finally {
    f.allowShutdownReply()
    f.cleanup()
  }
})

test("an account mismatch blocks both a Cloud launch and any completion claim", async () => {
  const f = await fixture("codex", { wrongAccount: true })
  try {
    expect((await f.start()).code).toBe(0)
    expect(object((await f.result("sent")).outcome).status).toBe("blocked")
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["notify", "wake"])
  } finally {
    f.cleanup()
  }
})

test("Claude's creation receipt stays distinct from a completed result and a lost Orca receipt does not resend", async () => {
  const f = await fixture("claude", { dropReceipt: true, wrongTurn: true })
  try {
    expect((await f.start()).code).toBe(0)
    const result = await f.receipt()
    expect(object(result.outcome).status).toBe("result_unavailable")
    expect(object(result.remote).url).toBe("https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ")
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify"])
    expect((await f.collect()).code).toBe(1)
    f.allowMatchingTurn()
    const collected = await Promise.all([f.collect(), f.collect()])
    expect(collected.map(({ code, stderr }) => ({ code, stderr }))).toEqual([
      { code: 0, stderr: "" },
      { code: 0, stderr: "" },
    ])
    expect(object((await f.result("unconfirmed")).outcome)).toEqual({
      status: "refused",
      collection: "verified",
      taskStatus: "refused",
      response: "Public answer",
    })
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify", "notify", "wake"])
  } finally {
    f.cleanup()
  }
})

test("Claude collects the same accepted session when rendering changes the JSON delimiters", async () => {
  const f = await fixture("claude", { wrongTurn: true })
  try {
    expect((await f.start()).code).toBe(0)
    const receipt = await f.receipt("sent")
    expect(object(receipt.outcome).status).toBe("result_unavailable")
    expect(f.log()[0].prompt).toContain("single fenced JSON code block")
    for (const mode of [
      "multiple",
      "wrong-key",
      "duplicate-key",
      "conflicting",
      "curved-result",
      "streaming",
      "partial",
    ]) {
      f.renderClaudeResult(mode)
      expect((await f.collect()).code).toBe(1)
    }
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify"])
    f.renderClaudeResult("mixed")
    expect((await f.collect()).code).toBe(0)
    const result = await f.result("sent")
    expect(result.remote).toEqual(receipt.remote)
    expect(result.outcome).toEqual({
      status: "succeeded",
      collection: "verified",
      taskStatus: "succeeded",
      response: '日本語の“引用”と "ASCII"\n公開fixture',
    })
    expect((await f.collect()).code).toBe(0)
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify", "notify", "wake"])
  } finally {
    f.cleanup()
  }
})

test("Claude does not verify work reported for a different SHA in rendered JSON", async () => {
  const f = await fixture("claude", { wrongTurn: true })
  try {
    expect((await f.start()).code).toBe(0)
    await f.receipt("sent")
    f.renderClaudeResult("wrong-commit")
    expect((await f.collect()).code).toBe(0)
    expect(object((await f.result("sent")).outcome)).toEqual({
      status: "unverified_result",
      detail: "commit_mismatch",
      observedCommit: "b".repeat(40),
    })
  } finally {
    f.cleanup()
  }
})

test("Claude collects a split result with a title-only sidebar after the live response completes", async () => {
  const f = await fixture("claude", { wrongTurn: true })
  try {
    expect((await f.start()).code).toBe(0)
    const receipt = await f.receipt("sent")
    for (const state of [
      "no-composer",
      "no-voice",
      "no-action",
      "no-done-marker",
      "other-turn-action",
      "earlier-tool-action",
      "approval",
      "modal",
      "stop",
      "streaming",
      "pending-fragment",
      "other-key",
      "multiple",
      "old-request",
      "wrong-url",
      "running-sidebar",
    ]) {
      f.renderClaudeResult("compact-" + state)
      expect((await f.collect()).stderr).toContain("No unambiguous completed response")
    }
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify"])
    f.renderClaudeResult("compact-complete")
    const collected = await f.collect()
    expect({ code: collected.code, stderr: collected.stderr }).toEqual({ code: 0, stderr: "" })
    const result = await f.result("sent")
    expect(result.remote).toEqual(receipt.remote)
    expect(object(result.outcome).status).toBe("succeeded")
    expect((await f.collect()).code).toBe(0)
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify", "notify", "wake"])
  } finally {
    f.cleanup()
  }
})

test("cancelling an accepted Codex turn reports an unconfirmed remote stop", async () => {
  const f = await fixture("codex", { hold: true })
  try {
    expect((await f.start()).code).toBe(0)
    await f.waitForThread()
    expect((await f.cancel()).data.cancelRequested).toBe(true)
    const result = await f.result("sent")
    expect(object(result.outcome).status).toBe("cancel_unconfirmed")
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["codex", "notify", "wake"])
  } finally {
    f.cleanup()
  }
})

test("Claude binds external tail controls to the completed final transcript article", async () => {
  const f = await fixture("claude", { wrongTurn: true, openBrowserTab: true })
  try {
    expect((await f.start()).code).toBe(0)
    const receipt = await f.receipt("sent")
    for (const state of [
      "foreign-sizer",
      "stale-row",
      "duplicate-last-row",
      "wrong-article-key",
      "wrong-part",
      "row-streaming",
      "extra-turn",
      "duplicate-controls",
      "missing-tail-marker",
      "wrong-prefix",
      "short-prefix",
      "hidden-button",
      "duplicate-result",
    ]) {
      f.renderClaudeResult("tail-" + state)
      expect((await f.collect()).stderr, state).toContain("No unambiguous completed response")
    }
    f.renderClaudeResult("tail-complete")
    const recovered = await f.collect()
    expect({ code: recovered.code, stderr: recovered.stderr }).toEqual({ code: 0, stderr: "" })
    const result = await f.result("sent")
    expect(result.remote).toEqual(receipt.remote)
    expect(object(result.outcome).status).toBe("succeeded")
    expect((await f.collect()).code).toBe(0)
    expect(f.log().filter(entry => entry.kind === "claude")).toHaveLength(1)
    expect(f.log().filter(entry => entry.kind === "wake")).toHaveLength(1)
  } finally {
    f.cleanup()
  }
})

test("Claude keeps the opened tab through transcript hydration before collecting", async () => {
  const f = await fixture("claude", { wrongTurn: true, openBrowserTab: true })
  try {
    expect((await f.start()).code).toBe(0)
    await f.receipt("sent")
    f.renderClaudeResult("tail-loading")
    const recovered = await f.collect()
    expect({ code: recovered.code, stderr: recovered.stderr }).toEqual({ code: 0, stderr: "" })
    expect(object((await f.result("sent")).outcome).status).toBe("succeeded")
    expect(f.log().map(entry => entry.kind)).toEqual([
      "claude",
      "notify",
      "browse-open",
      "browse-close",
      "notify",
      "wake",
    ])
  } finally {
    f.cleanup()
  }
})
