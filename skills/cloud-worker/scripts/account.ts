import { isAbsolute } from "node:path"
import { object, parseObject, type Provider } from "./providers"

export type Account = { fingerprint: string; plan: string }

export function childEnvironment(provider?: Provider, accountHome?: string) {
  const env: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    LANG: "C.UTF-8",
    NO_COLOR: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  }
  if (provider === "codex") env.CODEX_HOME = accountHome
  if (provider === "claude") {
    env.CLAUDE_CONFIG_DIR = accountHome
    env.CLAUDE_CODE_DISABLE_FEATURE_FLAGS = "1"
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"
    env.CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL = "1"
  }
  return env
}

export async function capture(argv: string[], cwd: string, env = childEnvironment(), input?: Buffer) {
  const child = Bun.spawn(argv, {
    cwd,
    env,
    stdout: "pipe",
    stderr: "ignore",
    stdin: input ?? "ignore",
    timeout: 20_000,
    killSignal: "SIGKILL",
  })
  const [exitCode, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])
  if (exitCode !== 0) throw new Error("Command did not return a successful receipt.")
  return stdout
}

export async function* readLines(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let line = ""
  let overflow = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      const parts = decoder.decode(value, { stream: !done }).split("\n")
      for (const [index, part] of parts.entries()) {
        if (!overflow && line.length + part.length <= 2_000_000) line += part
        else overflow = true
        if (index === parts.length - 1) break
        yield overflow ? "" : line.trimEnd()
        line = ""
        overflow = false
      }
      if (done) break
    }
    if (line && !overflow) yield line.trimEnd()
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function codexAccount(cwd: string, env: ReturnType<typeof childEnvironment>) {
  const child = Bun.spawn(["codex", "app-server", "--listen", "stdio://", "--forced-login-method", "chatgpt"], {
    cwd,
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 15_000,
    killSignal: "SIGKILL",
  })
  try {
    child.stdin.write(
      JSON.stringify({
        id: 0,
        method: "initialize",
        params: { clientInfo: { name: "orca_cloud_worker", version: "1" }, capabilities: { experimentalApi: true } },
      }) + "\n",
    )
    child.stdin.flush()
    for await (const line of readLines(child.stdout)) {
      const message = parseObject(line)
      if (message.id === 0 && message.result) {
        child.stdin.write(
          '{"method":"initialized"}\n{"id":1,"method":"account/read","params":{"refreshToken":false}}\n',
        )
        child.stdin.flush()
      }
      if (message.id === 1) return object(message.result)
    }
    return {}
  } finally {
    child.kill("SIGKILL")
  }
}

const personalPlans: Record<Provider, RegExp> = { codex: /^(plus|pro.*|ultra)$/i, claude: /^(pro|max|ultra)$/i }

export async function accountIdentity(
  provider: Provider,
  accountHome: string,
  cwd: string,
  expectedWorkspace?: string,
): Promise<Account> {
  if (!isAbsolute(accountHome)) throw new Error("Use the absolute path of an existing personal CLI account home.")
  const env = childEnvironment(provider, accountHome)
  const version = (await capture([provider, "--version"], cwd, env)).trim()
  if (provider === "codex" ? version !== "codex-cli 0.180.0" : version !== "2.1.358 (Claude Code)") {
    throw new Error("The managed Cloud CLI version is unverified. See the skill's supported versions.")
  }
  let parts: unknown[]
  let plan: unknown
  if (provider === "codex") {
    const raw = await codexAccount(cwd, env)
    const account = object(raw.account)
    if (account.type !== "chatgpt") throw new Error("A saved ChatGPT login is required.")
    const workspace = object(raw.workspaceRouting).chatgptAccountId
    if (expectedWorkspace && workspace !== expectedWorkspace)
      throw new Error("The saved Cloud environment belongs to another workspace.")
    parts = [raw.userId, workspace]
    plan = account.planType
  } else {
    const raw = parseObject(await capture(["claude", "auth", "status", "--json"], cwd, env))
    if (raw.loggedIn !== true || raw.authMethod !== "claude.ai" || raw.apiProvider !== "firstParty") {
      throw new Error("A saved first-party Claude subscription login is required.")
    }
    parts = [raw.email, raw.orgId]
    plan = raw.subscriptionType
  }
  if (
    typeof plan !== "string" ||
    !personalPlans[provider].test(plan) ||
    !parts.every(part => typeof part === "string" && part)
  ) {
    throw new Error("The CLI could not verify a personal subscription and its selected account or workspace.")
  }
  return { fingerprint: Bun.CryptoHasher.hash("sha256", JSON.stringify([provider, ...parts]), "hex"), plan }
}
