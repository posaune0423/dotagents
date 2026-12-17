import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { isSelf, type TitleSettings } from "./policy"

export type Json = Record<string, unknown>
export type Identity = { id: string; name: string; agent?: string }
export type Settings = TitleSettings & { preSendCheck: string[] }

export function record(value: unknown): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Expected a JSON object.")
  return value as Json
}

export function requiredText(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a non-empty string.")
  return value
}

function rows(value: unknown): Json[] {
  if (!Array.isArray(value)) throw new Error("Expected a JSON array.")
  return value.map(record)
}

function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Expected a boolean.")
  return value
}

function readJson(path: string): Json {
  try {
    return record(JSON.parse(readFileSync(path, "utf8")))
  } catch {
    throw new Error("Cannot read " + path + " as a JSON object.")
  }
}

export function readIdentity(home: string): Identity {
  const raw = readJson(join(home, "bot.json"))
  return {
    id: requiredText(raw.id),
    name: requiredText(raw.name),
    agent: typeof raw.agent === "string" ? raw.agent : undefined,
  }
}

export const defaults: Settings = { titleFormat: "{topic}", maxTitle: 40, preSendCheck: [] }

export function readSettings(home: string): Settings {
  const raw = { ...defaults, ...readJson(join(home, "topic-chat.json")) }
  const { titleFormat, maxTitle, preSendCheck } = raw
  if (
    typeof titleFormat !== "string" ||
    titleFormat.split("{topic}").length !== 2 ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(titleFormat)
  ) {
    throw new Error("topic-chat.json titleFormat must contain {topic} once, on a single line.")
  }
  if (typeof maxTitle !== "number" || !Number.isInteger(maxTitle) || maxTitle < 1 || maxTitle > 40) {
    throw new Error("topic-chat.json maxTitle must be an integer from 1 to 40.")
  }
  if (!Array.isArray(preSendCheck) || preSendCheck.some(arg => typeof arg !== "string" || !arg.trim())) {
    throw new Error("topic-chat.json preSendCheck must be a fixed argv array.")
  }
  return { titleFormat, maxTitle, preSendCheck }
}

function execute(program: string, args: string[], cwd: string, timeout: number, input?: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      program,
      args,
      { cwd, timeout, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          const reason = error.killed
            ? "timed out"
            : error.code === "ENOENT"
              ? "executable not found"
              : "command failed"
          reject(new Error(reason))
        } else {
          resolve(stdout)
        }
      },
    )
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
  })
}

export type Chat = {
  id: string
  title: string
  home: boolean
  self: boolean
  closed: boolean
  homeOf?: string
  lastAsked?: string
}
export type Item = { number: number; hasTopicLink: boolean; chat: { id: string; kind: "home" | "automation" | "chat" } }
export type Automation = {
  id: string
  name: string
  once: boolean
  bot?: { id: string; runsIn: "new" | "chat"; fixed?: string; resultsTo: string; homeIfGone: boolean }
}
export type Run = { id: string; chatId: string | null; automationId: string }

function chatRow(raw: Json): Chat {
  if (typeof raw.title !== "string" && raw.title !== null) throw new Error("Missing chat title.")
  return {
    id: requiredText(raw.id),
    title: raw.title ?? "",
    home: bool(raw.home),
    self: bool(raw.self),
    closed: bool(raw.closed),
    homeOf: typeof raw.homeOf === "string" ? raw.homeOf : undefined,
    lastAsked: typeof raw.lastAsked === "string" ? raw.lastAsked : undefined,
  }
}

function itemRow(raw: Json): Item {
  const chat = record(raw.chat)
  const kind = chat.kind
  if (kind !== "home" && kind !== "automation" && kind !== "chat") throw new Error("Unknown item chat kind.")
  if (typeof raw.number !== "number" || !Number.isSafeInteger(raw.number) || raw.number < 1) {
    throw new Error("Invalid item number.")
  }
  const hasTopicLink =
    raw.links === undefined
      ? false
      : rows(raw.links).some(
          link => typeof link.ref === "string" && /^(?:https?:\/\/|pr:|issue:|linear:|slack:)/iu.test(link.ref),
        )
  return { number: raw.number, hasTopicLink, chat: { id: requiredText(chat.id), kind } }
}

export function automationRow(raw: unknown): Automation {
  const row = record(raw)
  const result: Automation = { id: requiredText(row.id), name: requiredText(row.name), once: !!row.once }
  if (row.bot == null) return result
  const bot = record(row.bot)
  const runsIn = bot.runsIn
  if (runsIn !== "new" && runsIn !== "chat") throw new Error("Unknown automation execution target.")
  const chat = bot.chat == null ? undefined : record(bot.chat)
  result.bot = {
    id: requiredText(bot.botId),
    runsIn,
    fixed: chat && requiredText(chat.sessionId),
    resultsTo: requiredText(bot.resultsTo),
    homeIfGone: chat?.homeIfGone === true,
  }
  return result
}

function runRow(raw: Json): Run {
  return {
    id: requiredText(raw.id),
    chatId: raw.chatSessionId === null ? null : requiredText(raw.chatSessionId),
    automationId: requiredText(raw.automationId),
  }
}

export function sessionId(value: string): string {
  return value.replace(/^(?:orca_session_id:|chat:)/iu, "")
}

export class Orca {
  constructor(
    readonly home: string,
    readonly bot: Identity,
    readonly settings: Settings,
  ) {}

  async check() {
    const [program, ...args] = this.settings.preSendCheck
    if (!program) return
    try {
      await execute(program, args, this.home, 15_000)
    } catch {
      throw new Error("Pre-send account check failed. Resolve the account check before retrying.")
    }
  }

  async call(args: string[], timeout = 10_000, input?: Buffer): Promise<Json> {
    // Do not print raw Orca output. An error or receipt can echo the entire brief.
    const operation = args.slice(0, args[0] === "bot" && args[1] === "item" ? 3 : 2).join(" ")
    try {
      const out = await execute(
        process.env.ORCA_CLI_COMMAND || "orca",
        [...args, "--json"],
        process.cwd(),
        timeout,
        input,
      )
      const envelope = record(JSON.parse(out))
      if (envelope.ok !== true) throw new Error("Orca refused or returned an invalid result")
      return record(envelope.result)
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error("orca " + operation + " returned invalid JSON.")
      throw new Error("orca " + operation + " failed: " + (error as Error).message + ".")
    }
  }

  async inventory() {
    const data = await this.call(["bot", "chats", "--all"])
    if (!isSelf(requiredText(data.bot), this.bot)) throw new Error("Orca chat inventory belongs to a different bot.")
    const chats = rows(data.chats).map(chatRow)
    if (new Set(chats.map(chat => chat.id)).size !== chats.length)
      throw new Error("Duplicate chat IDs in Orca inventory.")
    const own = chats.filter(chat => chat.self)
    const envId = process.env.ORCA_AGENT_SESSION_ID
    // Shared Antigravity ACP shells use a per-conversation credential resolved by the Orca CLI.
    const agyCaller = this.bot.agent === "antigravity" && !!process.env.ANTIGRAVITY_CONVERSATION_ID
    if (own.length !== 1 || own[0].closed || (envId ? sessionId(envId) !== own[0].id : !agyCaller)) {
      throw new Error("Cannot verify the current Orca chat. Run topic-chat from that bot's Orca tool shell.")
    }
    return { chats, self: own[0] }
  }

  async pages<T>(args: string[], key: string, decode: (row: Json) => T): Promise<T[]> {
    const all: T[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    while (true) {
      const page = await this.call([...args, "--limit", "100", ...(cursor ? ["--cursor", cursor] : [])])
      if (key === "items" && page.botId !== this.bot.id) throw new Error("Orca items belong to a different bot.")
      all.push(...rows(page[key]).map(decode))
      if (page.nextCursor === null || page.nextCursor === undefined) return all
      cursor = requiredText(page.nextCursor)
      if (seen.has(cursor)) throw new Error("Orca repeated a pagination cursor.")
      if (seen.size >= 100) throw new Error("Orca results exceed the available search budget.")
      seen.add(cursor)
    }
  }

  async items(args: string[]): Promise<Item[]> {
    return this.pages(["bot", "item", "list", ...args], "items", itemRow)
  }

  async activity() {
    const [data, runs] = await Promise.all([
      this.call(["automations", "list"]),
      this.pages(["automations", "runs"], "runs", runRow),
    ])
    return { automations: rows(data.automations).map(automationRow), runs }
  }

  async item(number: string): Promise<Item> {
    if (!/^[1-9]\d*$/u.test(number)) throw new Error("Use a positive --item number.")
    const item = (await this.items([])).find(item => String(item.number) === number)
    if (!item) throw new Error("The item is closed, missing, or not owned by this bot.")
    return item
  }
}

export type Activity = Awaited<ReturnType<Orca["activity"]>>
export type ChatKind = "home" | "named" | "untitled" | "fixed" | "thread" | "run" | "unknown"

export function chatKind(
  chat: Chat,
  activity: Activity,
  botId: string,
  items: Item[],
  titleInvalid: boolean,
): ChatKind {
  if (chat.home) return "home"
  if (chat.closed || items.some(item => item.chat.id === chat.id && item.chat.kind === "home")) return "unknown"
  const seen = activity.runs.filter(run => run.chatId === chat.id)
  const own = activity.automations.filter(automation => automation.bot?.id === botId)
  const joined = seen.map(run => own.find(automation => automation.id === run.automationId))
  if (own.some(automation => automation.bot?.fixed === chat.id)) return "fixed"
  if (joined.some(automation => !automation)) return "unknown"
  if (joined.some(automation => automation?.bot?.resultsTo === "thread")) return "thread"
  if (joined.length && joined.every(automation => automation?.bot?.runsIn === "new")) return "run"
  if (
    joined.length ||
    items.some(item => item.chat.id === chat.id && item.chat.kind === "automation") ||
    /\brun\s+\d+$/iu.test(chat.title)
  )
    return "unknown"
  return titleInvalid ? "untitled" : "named"
}
