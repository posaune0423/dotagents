// Read-only Claude in Chrome inventory through the local `claude` CLI: no model turn, no tab.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, readdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { createInterface } from "node:readline"
import { clearTimeout, setTimeout } from "node:timers"

export function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Expected an object")
  return Object.fromEntries(Object.entries(value))
}
export type Browser = { name: string; deviceId: string; inUse?: boolean; onThisComputer?: boolean }
export type Inventory =
  | { status: "connected" | "none"; browsers: Browser[] }
  | { status: "unavailable"; browsers: null; stage: string; timedOut: boolean }
export type Account = ReturnType<typeof sessionAccount>
export function sessionAccount(env = process.env) {
  try {
    const auth = fields(
      JSON.parse(
        execFileSync("claude", ["auth", "status", "--json"], {
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 5000,
          killSignal: "SIGKILL",
          env,
          encoding: "utf8",
        }),
      ),
    )
    if (
      auth.loggedIn !== true ||
      auth.authMethod !== "claude.ai" ||
      typeof auth.email !== "string" ||
      !auth.email.trim()
    )
      return null
    return {
      email: auth.email,
      orgName: typeof auth.orgName === "string" ? auth.orgName : null,
      orgId: typeof auth.orgId === "string" ? auth.orgId : null,
    }
  } catch {
    return null
  }
}

export async function listBrowsers(env = process.env): Promise<Inventory> {
  const child = spawn("claude", ["--claude-in-chrome-mcp"], { stdio: ["pipe", "pipe", "ignore"], env })
  const lines = createInterface({ input: child.stdout })
  const replies = lines[Symbol.asyncIterator]()
  const stop = () => {
    child.kill("SIGKILL")
    lines.close()
    child.stdin.destroy()
    child.stdout.destroy()
  }
  child.on("error", stop)
  child.stdin.on("error", stop)
  let timedOut = false
  const deadline = setTimeout(() => {
    timedOut = true
    stop()
  }, 12000)
  const send = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  async function request(id: number, method: string, params: object) {
    send({ id, method, params })
    for (;;) {
      const { done, value } = await replies.next()
      if (done) throw new Error("Transport closed")
      const msg = fields(JSON.parse(value))
      if (msg.jsonrpc !== "2.0") throw new Error("Invalid envelope")
      if (msg.id === undefined && typeof msg.method === "string") continue
      if (msg.id !== id || "error" in msg || !msg.result) throw new Error("Invalid response")
      return fields(msg.result)
    }
  }
  let stage = "initialize"
  try {
    const protocolVersion = "2025-11-25"
    const server = await request(1, "initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "browser-account-check", version: "1" },
    })
    if (
      !["2024-11-05", "2025-03-26", "2025-06-18", protocolVersion].includes(String(server.protocolVersion)) ||
      fields(server.serverInfo).name !== "Claude in Chrome"
    )
      throw new Error("Unsupported server")
    send({ method: "notifications/initialized" })
    stage = "tools/list"
    const { tools } = await request(2, "tools/list", {})
    const name = "list_connected_browsers"
    if (!Array.isArray(tools) || !tools.some((tool: unknown) => fields(tool).name === name))
      throw new Error("Inventory unavailable")
    stage = name
    const { isError, content } = await request(3, "tools/call", { name, arguments: {} })
    if (
      (isError !== undefined && isError !== false) ||
      !Array.isArray(content) ||
      content[0]?.type !== "text" ||
      typeof content[0].text !== "string"
    )
      throw new Error("Invalid tool result")
    // With several connections Claude appends human-readable selection advice after the JSON list.
    const list: unknown = JSON.parse(content[0].text)
    if (!Array.isArray(list)) throw new Error("Invalid browser list")
    const browsers = list.map((item: unknown) => {
      const { name, deviceId, inUse, onThisComputer } = fields(item)
      if (
        typeof name !== "string" ||
        !name.trim() ||
        typeof deviceId !== "string" ||
        !deviceId.trim() ||
        (inUse !== undefined && typeof inUse !== "boolean")
      )
        throw new Error("Invalid browser")
      return { name, deviceId, inUse, onThisComputer: typeof onThisComputer === "boolean" ? onThisComputer : undefined }
    })
    return { status: browsers.length ? "connected" : "none", browsers }
  } catch {
    return { status: "unavailable", browsers: null, stage, timedOut }
  } finally {
    clearTimeout(deadline)
    stop()
  }
}

function otherAccounts(env: NodeJS.ProcessEnv) {
  const root = env.CLAUDE_PROFILES_ROOT || join(homedir(), "Library", "Application Support", "orca", "claude-profiles")
  if (!existsSync(root)) return []
  const real = (path: string) => {
    try {
      return realpathSync(path)
    } catch {
      return path
    }
  }
  const current = real(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"))
  return readdirSync(root)
    .map(id => join(root, id, "home"))
    .filter(dir => existsSync(dir) && real(dir) !== current)
    .slice(0, 6)
}

// The other Orca Claude accounts on this machine that see a connected browser.
export async function probeOtherAccounts(env = process.env) {
  const results = await Promise.all(
    otherAccounts(env).map(async dir => {
      const scoped = { ...env, CLAUDE_CONFIG_DIR: dir }
      const inventory = await listBrowsers(scoped)
      return inventory.status === "connected"
        ? { dir, account: sessionAccount(scoped), browsers: inventory.browsers }
        : null
    }),
  )
  return results.filter(row => row !== null)
}
