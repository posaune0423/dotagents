import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { shellQuote } from "../scripts/hook"
import type { Fixture } from "./fake-orca"

const tests = import.meta.dir
const bun = process.execPath
const cli = join(tests, "../scripts/topic-chat.ts")
const fake = join(tests, "fake-orca.ts")
const url = "https://github.com/example/project/pull/12"
const otherUrl = "https://github.com/example/project/pull/13"
const chat = (id: string, title: string, extra = {}) => ({ id, title, closed: false, home: false, ...extra })
const item = (id: string, link = url, kind = "chat") => ({ number: 7, chat: { id, kind }, link })
const automation = (id = "a", runsIn = "new", resultsTo = "none", fixed?: string) => ({
  id,
  name: "Sweep",
  bot: { botId: "fixture-desk", runsIn, resultsTo, ...(fixed && { chat: { sessionId: fixed } }) },
})
const run = (chatSessionId: string, automationId = "a", id = "run-1") => ({ id, chatSessionId, automationId })

let home: string
let fixture: string
let brief: string
let orca: string

beforeEach(() => {
  home = mkdtempSync(join(tests, "../../../../node_modules/.topic-chat-fixture-"))
  fixture = join(home, "fixture.json")
  brief = join(home, "brief.md")
  orca = join(home, "orca")
  writeFileSync(orca, "#!/bin/sh\nexec " + shellQuote(bun) + " " + shellQuote(fake) + ' "$@"\n', { mode: 0o700 })
  writeFileSync(brief, "A brief with literal shell text: $(exit 99) and 'quotes'.\n")
  writeFileSync(join(home, "bot.json"), JSON.stringify({ id: "fixture-desk", name: "Fixture desk", agent: "codex" }))
  writeFileSync(join(home, "topic-chat.json"), "{}")
  writeFileSync(
    fixture,
    JSON.stringify({
      chats: [chat("home", "Home Chat", { home: true })],
      automations: [],
      runs: [],
      items: [],
      sends: [],
      mutations: [],
    }),
  )
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

function data(): Fixture {
  return JSON.parse(readFileSync(fixture, "utf8"))
}

function change(config: Partial<Fixture>) {
  writeFileSync(fixture, JSON.stringify({ ...data(), ...config }))
}

async function invoke(commands: string[], self = "home", env = {}, cwd = home) {
  const result = Bun.spawn([bun, cli, ...commands], {
    cwd,
    env: { ...process.env, ORCA_AGENT_SESSION_ID: self, ORCA_CLI_COMMAND: orca, FIXTURE_SELF: self, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, out, err] = await Promise.all([
    result.exited,
    new Response(result.stdout).text(),
    new Response(result.stderr).text(),
  ])
  return { code, out, err }
}

function open(title: string, link?: string, rest: string[] = [], self = "home") {
  return invoke(["open", "--title", title, "--brief", brief, ...(link ? ["--link", link] : []), ...rest], self)
}

test("rejects an explicit bot home from a separate workspace even with a valid session", async () => {
  const result = await invoke(["--home", home, "kind"], "home", {}, import.meta.dir)
  expect(result.code).toBe(2)
  expect(result.err).toContain("from the bot home")
})

test("parallel calls open one final-titled tab and never deliver the same event twice", async () => {
  const args = ["--event-id", "event-1"]
  const results = await Promise.all([open("PR #12 検索", url, args), open("PR #12 検索", url, args)])
  expect(results.map(result => result.code)).toEqual([0, 0])
  expect(data().sends).toHaveLength(1)
  expect(data().chats[1].title).toBe("PR #12 検索")
  expect(data().sends[0].body).toBe(readFileSync(brief, "utf8"))
  const journal = readFileSync(join(home, ".topic-chat-state.json"), "utf8")
  expect(journal).not.toContain("literal shell text")
  expect(journal).not.toContain(url)
  expect(journal).not.toContain("event-1")
})

for (const link of [url, undefined]) {
  test(`a delivered ${link ? "linked" : "unlinked"} event refuses changes to its title or brief`, async () => {
    const args = ["--event-id", "event-1"]
    expect((await open("検索", link, args)).code).toBe(0)
    expect((await open("別のタイトル", link, args)).code).toBe(2)
    writeFileSync(brief, "A different brief")
    expect((await open("検索", link, args)).code).toBe(2)
    expect(data().sends).toHaveLength(1)
  })
}

test("one explicit event can route independent links", async () => {
  const args = ["--event-id", "event-1"]
  expect((await open("検索", undefined, args)).code).toBe(0)
  expect((await open("請求", url, args)).code).toBe(0)
  expect((await open("通知", otherUrl, args)).code).toBe(0)
  expect(data().sends).toHaveLength(3)
})

test("a retry using the original title keeps an unlinked receipt from the previous journal format", async () => {
  const args = ["--event-id", "event-1"]
  expect((await open("検索", undefined, args)).out).toContain("SENT chat:topic-0")
  const statePath = join(home, ".topic-chat-state.json")
  const state = JSON.parse(readFileSync(statePath, "utf8"))
  const oldKey = new Bun.CryptoHasher("sha256").update('["event","event-1","検索"]').digest("hex")
  writeFileSync(statePath, JSON.stringify({ ...state, sends: { [oldKey]: Object.values(state.sends)[0] } }))

  expect((await open("検索", undefined, args)).out).toContain("SENT chat:topic-0")
  expect((await open("別のタイトル", undefined, args)).code).toBe(2)
  expect(data().sends).toHaveLength(1)
})

test("a linked item identifies an accepted handoff renamed before discovery", async () => {
  change({ newChatTitle: "改名後の題名" })
  const original = ["--event-id", "event-1"]
  expect((await open("検索", url, original)).out).toContain("the chat ID is not yet known")
  expect((await open("検索", url, ["--event-id", "event-2"])).err).toContain("Another send")
  change({ items: [item("topic-0")] })
  expect((await open("検索", url, ["--event-id", "event-2"], "topic-0")).out).toContain("HERE chat:topic-0")
  expect((await open("検索", url, original)).out).toContain("SENT chat:topic-0")
  expect((await open("検索", url, ["--event-id", "event-3"])).out).toContain("SENT chat:topic-0")
  expect(data().sends.map(send => send.route)).toEqual(["new", "topic-0"])
})

test("renames a fixed automation chat in place so it can accept new work", async () => {
  writeFileSync(join(home, "topic-chat.json"), JSON.stringify({ maxTitle: 5 }))
  change({
    chats: [...data().chats, chat("fixed", "Daily summary")],
    automations: [automation("fixed", "chat", "chat", "fixed")],
  })
  expect((await invoke(["item-add", "--title", "調査"], "fixed")).err).toContain("Shorten the title")
  expect((await invoke(["rename", "--title", "巡回確認"], "fixed")).code).toBe(0)
  expect((await invoke(["item-add", "--title", "調査"], "fixed")).code).toBe(0)
  expect(
    (await invoke(["automation", "edit", "fixed", "--name", "巡回", "--runs-in", "chat:fixed"], "fixed")).code,
  ).toBe(0)
  expect((await invoke(["rename", "--title", "窓口"], "home")).code).toBe(2)
  expect(data().chats[1].title).toBe("巡回確認")
  expect(data().mutations).toEqual(["chat rename", "bot item add", "automations edit"])
})

test("matches a linked item before title and uses its exact chat address", async () => {
  change({ chats: [...data().chats, chat("owner", "A different title")], items: [item("owner")] })
  expect((await open("PR #12 検索", url)).code).toBe(0)
  expect(data().sends[0].route).toBe("owner")
  expect((await open("Another title", url, [], "owner")).out).toContain("HERE chat:owner")
  expect(data().sends).toHaveLength(1)
})

test("routes to a fixed automation chat owning an item and refuses conflicting owners", async () => {
  change({
    chats: [...data().chats, chat("fixed", "定期調査")],
    automations: [automation("fixed", "chat", "chat", "fixed")],
    items: [item("fixed", url, "automation")],
  })
  expect((await open("PR #12 検索", url, ["--event-id", "fixed-1"])).out).toContain("SENT chat:fixed")
  change({
    chats: [...data().chats, chat("mail", "別 bot からの引き継ぎ")],
    items: [...data().items, { ...item("home", url, "home"), number: 8 }],
  })
  expect((await open("PR #12 検索", url, ["--event-id", "fixed-2"])).out).toContain("HERE chat:home")
  expect((await open("PR #12 検索", url, ["--event-id", "fixed-3"], "mail")).err).toContain("Several open chats")
  expect(data().sends).toHaveLength(1)
})

test("a preexisting item with a different link rules out a same-titled chat", async () => {
  change({ chats: [...data().chats, chat("other", "検索の改善")], items: [item("other", otherUrl)] })
  expect((await open("検索の改善", url)).out).toContain("SENT chat:topic-0")
  expect(data().sends[0].route).toBe("new")
})

test("uses saved link after rename, opens for a different link, and replaces a closed chat on a later event", async () => {
  expect((await open("Topic about search", url, ["--event-id", "1"])).code).toBe(0)
  const chats = data().chats
  chats[1].title = "Renamed search work"
  change({ chats })
  expect((await open("Topic about search", url, ["--event-id", "2"])).code).toBe(0)
  expect(data().sends[1].route).toBe("topic-0")
  change({ chats: data().chats.map(row => (row.id === "topic-0" ? { ...row, title: "Topic about search" } : row)) })
  expect((await open("Topic about search", otherUrl, ["--event-id", "3"])).code).toBe(0)
  expect(data().sends[2].route).toBe("new")
  change({ chats: data().chats.map(row => (row.id === "topic-0" ? { ...row, closed: true } : row)) })
  expect((await open("Topic about search", url, ["--event-id", "4"])).code).toBe(0)
  expect(data().sends[3].route).toBe("new")
})

test("stops at a near match, supports force-new, and does not join a different PR number", async () => {
  change({ chats: [...data().chats, chat("topic", "PR #12 検索結果の並び順")] })
  expect((await open("PR #12 検索結果の並び順修正")).err).toContain("--force-new")
  expect(data().sends).toHaveLength(0)
  expect((await open("PR #12 検索結果の並び順修正", undefined, ["--force-new"])).code).toBe(0)
  expect((await open("PR #13 検索結果の並び順")).code).toBe(0)
  expect(data().sends.map(send => send.route)).toEqual(["new", "new"])
})

test("reconciles a lost response with the same request and does not infer an absent receipt", async () => {
  change({ dropAfterSend: true })
  expect((await open("検索")).err).toContain("Delivery is unresolved")
  expect((await open("検索")).out).toContain("SENT chat:topic-0")
  expect(data().sends).toHaveLength(1)
  change({ dropAfterSend: false, dropBeforeSend: true })
  expect((await open("並び順")).code).toBe(2)
  change({ dropBeforeSend: false })
  expect((await open("並び順")).err).toContain("No replayable Orca receipt")
  expect((await open("並び順", undefined, ["--event-id", "different"])).err).toContain("Another send")
  expect(data().sends).toHaveLength(1)
})

test("Home accepts intake and existing item workers without adding new items", async () => {
  change({ items: [item("home", url, "home")] })
  expect((await invoke(["kind"])).out.trim()).toBe("home")
  expect((await invoke(["item-add", "--title", "検索"])).err).toContain("topic-chat open")
  expect((await invoke(["worker-start", "--item", "7", "--spec", "Finish the item"])).code).toBe(0)
  expect((await invoke(["worker-start", "--item", "8", "--spec", "Unknown item"])).code).toBe(2)
  expect((await open("検索", url)).out).toContain("HERE chat:home")
  expect(data().mutations).toEqual(["orchestration worker-start"])
  expect(data().sends).toHaveLength(0)
})

test("names a new owner chat, rejects Home as a target, and keeps named bot mail in place", async () => {
  change({ chats: [...data().chats, chat("owner", "検索を調べて", { lastAsked: "検索を調べて" })] })
  expect((await invoke(["item-add", "--title", "調査"], "owner")).err).toContain("topic-chat rename")
  expect((await invoke(["rename", "--title", "検索"], "owner")).code).toBe(0)
  expect((await invoke(["item-add", "--title", "調査"], "owner")).code).toBe(0)
  expect((await invoke(["item-add", "--title", "調査", "--chat=chat:home"], "owner")).code).toBe(2)
  expect((await invoke(["item-add", "--title", "調査", "--for=bot:another"], "owner")).code).toBe(2)
  expect((await open("検索", undefined, [], "owner")).out).toContain("HERE chat:owner")
  expect(data().mutations).toEqual(["chat rename", "bot item add"])
  expect(data().sends).toHaveLength(0)
})

test("keeps connector-owned and fixed chats in place with multiple runs in the same chat", async () => {
  change({
    chats: [...data().chats, chat("thread", "調査スレッド"), chat("fixed", "定期調査")],
    automations: [automation("event", "new", "thread"), automation("fixed", "chat", "chat", "fixed")],
    runs: [run("thread", "event"), run("thread", "event", "run-2"), run("fixed", "fixed", "run-3")],
  })
  expect((await invoke(["kind"], "thread")).out.trim()).toBe("thread")
  expect((await invoke(["kind"], "fixed")).out.trim()).toBe("fixed")
  expect((await open("スレッド", url, [], "thread")).out).toContain("HERE chat:thread")
  expect((await open("違う題名", url, [], "fixed")).out).toContain("HERE chat:fixed")
  expect(data().sends).toHaveLength(0)
})

test("event and scheduled independent runs use history even after rename and deduplicate on replay", async () => {
  change({
    chats: [...data().chats, chat("event", "改名済み"), chat("sweep", "Sweep run 52")],
    automations: [automation("event"), automation("scheduled")],
    runs: [run("event", "event"), run("sweep", "scheduled", "run-2")],
    runPages: true,
  })
  for (const self of ["event", "sweep"]) {
    expect((await invoke(["kind"], self)).out.trim()).toBe("run")
    expect((await invoke(["worker-start", "--spec", "Start"], self)).err).toContain("topic-chat open")
    expect((await invoke(["rename", "--title", "新しい題名"], self)).code).toBe(2)
    expect((await open("PR #12 検索", url, [], self)).code).toBe(0)
    expect((await open("PR #12 検索", url, [], self)).code).toBe(0)
  }
  expect(data().sends.map(send => send.route)).toEqual(["new", "topic-0"])
})

test("treats fake run titles, delayed histories and deleted automations as unknown", async () => {
  change({
    chats: [...data().chats, chat("fake", "Sweep run 42"), chat("deleted", "改名済み"), chat("delay", "遅延中")],
    runs: [run("deleted")],
    items: [item("delay", url, "automation")],
  })
  for (const self of ["fake", "deleted", "delay"]) {
    expect((await invoke(["kind"], self)).out.trim()).toBe("unknown")
    expect((await invoke(["item-add", "--title", "調査"], self)).code).toBe(2)
  }
  expect(data().mutations).toHaveLength(0)
})

test("rejects absent, multiple, mismatched, and foreign self identities with no sends", async () => {
  change({ chats: [...data().chats, chat("other", "検索")] })
  for (const fakeSelf of [[], ["home", "other"], ["other"]]) {
    change({ fakeSelf })
    expect((await open("調査")).err).toContain("Cannot verify")
  }
  change({ fakeSelf: ["home"], botName: "Foreign" })
  expect((await open("調査")).err).toContain("different bot")
  expect(data().sends).toHaveLength(0)
})

test("shared Antigravity invokes Orca for self identity without a numeric or provider-ID comparison", async () => {
  writeFileSync(
    join(home, "bot.json"),
    JSON.stringify({ id: "fixture-desk", name: "Fixture desk", agent: "antigravity" }),
  )
  expect(
    (
      await invoke(["kind"], "home", {
        ORCA_AGENT_SESSION_ID: "",
        ANTIGRAVITY_CONVERSATION_ID: "provider-conversation",
      })
    ).out.trim(),
  ).toBe("home")
  expect((await invoke(["kind"], "home", { ORCA_AGENT_SESSION_ID: "", ANTIGRAVITY_CONVERSATION_ID: "" })).code).toBe(2)
})

test("guarded lookup errors produce no mutations and account checks precede Orca calls", async () => {
  for (const mode of ["json", "false", "exit"]) {
    change({ fail: { mode, command: "bot item list" } })
    expect((await open("調査", url)).err).toContain("orca bot item list")
  }
  expect(
    (
      await invoke(["open", "--title", "調査", "--brief", brief], "home", {
        ORCA_CLI_COMMAND: join(home, "missing-orca"),
      })
    ).err,
  ).toContain("executable not found")
  writeFileSync(join(home, "topic-chat.json"), JSON.stringify({ preSendCheck: [bun, "-e", "process.exit(3)"] }))
  const failure = await invoke(["open", "--title", "調査", "--brief", brief], "home", {
    ORCA_CLI_COMMAND: join(home, "missing-orca"),
  })
  expect(failure.err).toContain("Pre-send account check failed")
  expect(data().sends).toHaveLength(0)
  expect(data().mutations).toHaveLength(0)
})

test("a timed out lookup produces no handoff", async () => {
  change({ fail: { mode: "timeout", command: "bot chats" } })
  expect((await open("調査")).err).toContain("timed out")
  expect(data().sends).toHaveLength(0)
}, 15_000)

test("automation execution destination and result copy are checked independently", async () => {
  change({ automations: [automation("old", "chat", "chat", "home")] })
  const create = ["automation", "create", "--bot", "fixture-desk", "--trigger", "hourly"]
  expect((await invoke([...create, "--runs-in=chat:home", "--results-to=none"])).code).toBe(2)
  expect((await invoke([...create, "--runs-in=new", "--results-to=chat"])).err).toContain("--allow-home-result")
  expect((await invoke([...create, "--runs-in=new", "--results-to=none"])).code).toBe(0)
  expect((await invoke(["automation", "edit", "--name", "Rename", "old"])).code).toBe(2)
  expect((await invoke(["automation", "edit", "old", "--runs-in", "new", "--results-to", "none"])).code).toBe(0)
  expect(data().mutations).toEqual(["automations create", "automations edit"])
})
