import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readOptions } from "../scripts/policy"

export type Fixture = {
  chats: { id: string; title: string; home: boolean; closed: boolean; lastAsked?: string | null }[]
  items: { number: number; chat: { id: string; kind: string }; link: string }[]
  automations: { id: string; name: string }[]
  runs: { id: string; automationId: string; chatSessionId: string }[]
  sends: { request: string; route: string; subject: string; body: string }[]
  mutations: string[]
  fakeSelf?: string[]
  botName?: string
  runPages?: boolean
  dropBeforeSend?: boolean
  dropAfterSend?: boolean
  newChatTitle?: string
  fail?: { command: string; mode: string }
}

const path = join(process.cwd(), "fixture.json")
const state: Fixture = JSON.parse(readFileSync(path, "utf8"))
const args = process.argv.slice(2).filter(arg => arg !== "--json")
const { options } = readOptions(args)
const key = args.slice(0, args[0] === "bot" && args[1] === "item" ? 3 : 2).join(" ")
const self = process.env.FIXTURE_SELF ?? "home"
const save = () => writeFileSync(path, JSON.stringify(state))
const output = (result: unknown) => console.log(JSON.stringify({ ok: true, result }))

if (state.fail?.command === key) {
  if (state.fail.mode === "json") console.log("broken JSON")
  if (state.fail.mode === "false") console.log(JSON.stringify({ ok: false, result: { chats: [] } }))
  if (state.fail.mode === "timeout") await Bun.sleep(30_000)
  process.exit(state.fail.mode === "exit" ? 1 : 0)
}

switch (key) {
  case "bot chats": {
    const ids: string[] = state.fakeSelf ?? [self]
    output({
      bot: state.botName ?? "Fixture desk",
      chats: state.chats.map(chat => ({ ...chat, self: ids.includes(chat.id) })),
    })
    break
  }
  case "bot item list": {
    const link = options.get("--link")
    const target = options.get("--chat") ?? (options.has("--here") ? self : undefined)
    output({
      botId: "fixture-desk",
      items: state.items
        .filter(item => (!link || item.link === link) && (!target || item.chat.id === target))
        .map(item => ({ ...item, links: [{ ref: item.link }] })),
      nextCursor: null,
    })
    break
  }
  case "automations list":
    output({ automations: state.automations })
    break
  case "automations runs":
    output(
      state.runPages
        ? options.has("--cursor")
          ? { runs: state.runs, nextCursor: null }
          : { runs: [], nextCursor: "next-page" }
        : { runs: state.runs, nextCursor: null },
    )
    break
  case "automations show":
    output({ automation: state.automations.find(row => row.id === (options.get("--id") ?? args[2])) })
    break
  case "orchestration request-show": {
    const request = options.get("--request")
    output({ requestId: request, state: state.sends.some(send => send.request === request) ? "completed" : "absent" })
    break
  }
  case "orchestration send": {
    const request = options.get("--retry-request")
    const subject = options.get("--subject")
    if (typeof request !== "string" || typeof subject !== "string") process.exit(4)
    const original = state.sends.find(send => send.request === request)
    const body = await Bun.stdin.text()
    if (original) {
      if (original.body !== body) process.exit(4)
      output({ messageId: "existing-message" })
      break
    }
    if (state.dropBeforeSend) process.exit(4)
    const route = options.get("--chat")
    if (typeof route !== "string" || route === self) process.exit(4)
    if (route === "new") {
      state.chats.push({
        id: "topic-" + state.sends.length,
        title: state.newChatTitle ?? subject,
        home: false,
        closed: false,
      })
    } else if (!state.chats.some(chat => chat.id === route && !chat.home && !chat.closed)) {
      process.exit(4)
    }
    state.sends.push({ request, route, subject, body })
    save()
    if (state.dropAfterSend) process.exit(4)
    output({ messageId: "new-message" })
    break
  }
  case "chat rename": {
    const chat = state.chats.find(chat => chat.id === options.get("--session"))
    const title = options.get("--name")
    if (!chat || typeof title !== "string") process.exit(4)
    chat.title = title
    chat.lastAsked = null
    state.mutations.push(key)
    save()
    output({ chatId: chat.id })
    break
  }
  case "orchestration worker-start":
  case "bot item add":
  case "automations create":
  case "automations edit":
    state.mutations.push(key)
    save()
    output({ accepted: true })
    break
  default:
    process.exit(3)
}
