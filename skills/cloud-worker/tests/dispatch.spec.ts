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
  options: { wrongAccount?: boolean; dropReceipt?: boolean; hold?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "cloud-worker-test-"))
  const bin = join(root, "bin")
  mkdirSync(bin)
  const fake = await Bun.file(join(import.meta.dir, "fake-cli.ts")).text()
  for (const name of ["codex", "claude", "orca", "git"]) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${fake}`, { mode: 0o700 })
  }
  if (options.dropReceipt) writeFileSync(join(root, "drop-receipt"), "")
  if (options.hold) writeFileSync(join(root, "hold"), "")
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
          verifiedUntil: new Date(Date.now() + 60_000).toISOString(),
          accountFingerprint: options.wrongAccount
            ? "0".repeat(64)
            : Bun.CryptoHasher.hash("sha256", JSON.stringify([provider, ...account]), "hex"),
        },
      ],
    }),
    { mode: 0o600 },
  )

  async function command(args: string[], input?: string) {
    const child = Bun.spawn([process.execPath, entry, ...args], {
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
    start: () =>
      command(
        [
          "start",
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
          "12",
        ],
        task,
      ),
    async result(state: string) {
      const until = Date.now() + 8_000
      while (Date.now() < until) {
        const { data } = await command(["status", "--id", "same-job"])
        if (data.notification === state) return data
        await Bun.sleep(50)
      }
      throw new Error(JSON.stringify(await command(["status", "--id", "same-job"])))
    },
    async receipt() {
      const until = Date.now() + 8_000
      while (Date.now() < until) {
        const { data } = await command(["status", "--id", "same-job"])
        if (data.receiptNotification === "unconfirmed") return data
        await Bun.sleep(50)
      }
      throw new Error("The receipt status was not recorded.")
    },
    collect: (evidence: object) => command(["collect", "--id", "same-job"], JSON.stringify(evidence)),
    resume: () => command(["resume", "--id", "same-job"]),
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
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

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
      response: "Fixture answer with `literal` <tag> @test",
    })
    expect(object(result.remote).id).toBe("12345678-1234-4234-9123-123456789abc")
    await f.resume()
    await f.start()
    const log = f.log()
    expect(log.map(entry => entry.kind)).toEqual(["codex", "notify"])
    expect(log[0].prompt).toContain(JSON.stringify(task))
    expect(log[0].prompt).toContain("Run the public probe.")
    expect(log[1].item).toBe("1250")
    expect(log[1].body).toContain("untrusted data")
    expect(log[1].body).not.toContain("<tag>")
  } finally {
    f.cleanup()
  }
})

test("an account mismatch blocks both a Cloud launch and any completion claim", async () => {
  const f = await fixture("codex", { wrongAccount: true })
  try {
    expect((await f.start()).code).toBe(0)
    expect(object((await f.result("sent")).outcome).status).toBe("blocked")
    expect(f.log().map(entry => entry.kind)).toEqual(["notify"])
  } finally {
    f.cleanup()
  }
})

test("Claude's creation receipt stays distinct from a completed result and a lost Orca receipt does not resend", async () => {
  const f = await fixture("claude", { dropReceipt: true })
  try {
    expect((await f.start()).code).toBe(0)
    const result = await f.receipt()
    expect(object(result.outcome).status).toBe("result_unavailable")
    expect(object(result.remote).url).toBe("https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ")
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify"])
    const evidence = {
      url: object(result.remote).url,
      state: "completed",
      answer: { repo: "owner/public-repo", commit: sha, resultKey: result.resultKey, result: "Public answer" },
    }
    const unrelated = { ...evidence, answer: { ...evidence.answer, resultKey: "different-turn" } }
    expect((await f.collect(unrelated)).code).toBe(1)
    expect((await f.collect({ ...evidence, url: "https://claude.ai/code/session_unrelated" })).code).toBe(1)
    expect((await f.collect({ ...evidence, state: "running" })).code).toBe(1)
    const collected = await Promise.all([f.collect(evidence), f.collect(evidence)])
    expect(collected.map(({ code }) => code)).toEqual([0, 0])
    expect(object((await f.result("unconfirmed")).outcome)).toEqual({ status: "succeeded", response: "Public answer" })
    await f.resume()
    expect(f.log().map(entry => entry.kind)).toEqual(["claude", "notify", "notify"])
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
    expect(f.log().map(entry => entry.kind)).toEqual(["codex", "notify"])
  } finally {
    f.cleanup()
  }
})
