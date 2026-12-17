import { readFileSync, realpathSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { join, resolve } from "node:path"
import {
  automationRow,
  chatKind,
  Orca,
  readIdentity,
  readSettings,
  requiredText,
  sessionId,
  type Chat,
  type Item,
} from "./orca"
import { compareTopics, formatTitle, isSelf, linkKey, readOptions, titleKey, titleProblem } from "./policy"
import { digest, Journal, locked } from "./state"

const usage = `topic-chat [--home <bot home>] <command>
  open --title <topic> --brief <file> [--link <url>] [--event-id <id>] [--force-new]
  rename --title <topic>
  kind
  item-add <orca bot item add arguments>
  worker-start <orca orchestration worker-start arguments>
  automation create|edit <orca automations arguments>`

function knownChat(chats: Chat[], id: string): Chat {
  const chat = chats.find(chat => chat.id === sessionId(id) && !chat.closed)
  if (!chat) throw new Error("The target chat is absent or closed.")
  return chat
}

async function inspect(orca: Orca, link?: string) {
  const linked = link ? await orca.items(["--link", link]) : []
  const [{ chats, self }, activity, here] = await Promise.all([
    orca.inventory(),
    orca.activity(),
    orca.items(["--here"]),
  ])
  const kind = (chat: Chat, items: Item[] = [...here, ...linked]) =>
    chatKind(chat, activity, orca.bot.id, items, !!titleProblem(chat.title, orca.settings.maxTitle, chat.lastAsked))
  return { chats, self, activity, here, linked, kind }
}

function useHere(chat: Chat) {
  console.log("HERE chat:" + chat.id)
}

async function open(orca: Orca, args: string[]) {
  const { options, positional } = readOptions(args.filter(arg => arg !== "--force-new"))
  if (
    positional.length ||
    [...options.keys()].some(key => !["--title", "--brief", "--link", "--event-id"].includes(key))
  ) {
    throw new Error(usage)
  }
  const title = formatTitle(requiredText(options.get("--title")), orca.settings)
  const brief = readFileSync(resolve(requiredText(options.get("--brief"))))
  if (!brief.toString("utf8").trim()) throw new Error("The brief file is empty.")
  const link = options.has("--link") ? requiredText(options.get("--link")) : undefined
  const linkHash = link && digest(linkKey(link))
  const event = options.has("--event-id") ? requiredText(options.get("--event-id")) : undefined
  const forceNew = args.includes("--force-new")

  await locked(join(orca.home, ".topic-chat.lock"), async () => {
    await orca.check()
    const context = await inspect(orca, link)
    const { self, chats, here, linked, kind, activity } = context
    const selfKind = kind(self)
    const journal = new Journal(orca.home)
    const briefHash = digest(brief)
    const titleHash = digest(title)
    const normalizedTitle = titleKey(title)
    const topicHash = linkHash ?? digest(normalizedTitle)
    const run = activity.runs.find(run => run.chatId === self.id)
    const source = event ? ["event", event] : selfKind === "run" && run ? ["run", run.id] : ["chat", self.id, briefHash]
    const key = digest(JSON.stringify([...source, linkHash ?? (event ? null : normalizedTitle)]))
    const legacyKey = event && !linkHash ? digest(JSON.stringify([...source, normalizedTitle])) : undefined
    const sends = journal.data.sends
    let entry = sends[key] ?? (legacyKey ? sends[legacyKey] : undefined)

    if (entry && (entry.caller !== self.id || entry.brief !== briefHash || entry.title !== titleHash)) {
      throw new Error("This event already has a send. Use the original chat, title and brief to check its delivery.")
    }
    if (entry && legacyKey && !sends[key]) {
      sends[key] = entry
      delete sends[legacyKey]
      journal.save()
    }

    const linkedIds = new Set(linked.map(item => item.chat.id))
    const liveOwners = chats.filter(chat => !chat.closed && linkedIds.has(chat.id))
    const known = new Set(["named", "fixed", "thread"])
    const eligible = chats.filter(chat => !chat.closed && known.has(kind(chat)))
    const byItem = eligible.find(chat => linkedIds.has(chat.id))
    const unlocated = Object.values(journal.data.sends).filter(send => send.target === "new" && !send.chat)
    if (linkHash && byItem && liveOwners.length === 1) {
      const matched = unlocated.filter(
        send => send.phase === "sent" && send.topic === linkHash && !send.before.includes(byItem.id),
      )
      for (const send of matched) {
        send.chat = byItem.id
        send.before = []
      }
      if (matched.length) {
        journal.data.links[linkHash] = byItem.id
        journal.save()
      }
    }

    if (!entry) {
      if (linked.some(item => item.chat.id === self.id) || selfKind === "fixed" || selfKind === "thread") {
        return useHere(self)
      }
      if (selfKind === "unknown") throw new Error("Cannot establish whether this chat is a topic or automation run.")
      if (selfKind === "untitled")
        throw new Error("Name this owner or thread chat with topic-chat rename and continue here.")

      if (liveOwners.length > 1)
        throw new Error("Several open chats own items for this link. Resolve item ownership first.")
      if (!byItem && liveOwners.length) {
        throw new Error(
          "This link already has an open item in a Home or automation chat. Finish it in its owning chat.",
        )
      }
      const byLink = eligible.find(chat => linkHash && journal.data.links[linkHash] === chat.id)
      if (
        !byItem &&
        !byLink &&
        unlocated.some(send => !send.chat && (send.title === titleHash || send.topic === topicHash))
      ) {
        throw new Error("Another send for this topic still needs to be reconciled. Do that before opening a new chat.")
      }
      // An exact title can identify an unlinked chat. A recorded different link rules out a match.
      const differentLink = (chat: Chat) =>
        !!linkHash && Object.entries(journal.data.links).some(([link, id]) => id === chat.id && link !== linkHash)
      const titleMatches = eligible.filter(chat => !differentLink(chat) && compareTopics(chat.title, title) === "exact")
      const exact =
        byItem || byLink || !link
          ? titleMatches
          : (
              await Promise.all(
                titleMatches.map(async chat => {
                  const owned = chat.self ? here : await orca.items(["--chat", chat.id])
                  return !owned.some(item => item.hasTopicLink) ? chat : undefined
                }),
              )
            ).filter(chat => chat !== undefined)
      if (!byItem && !byLink && exact.length > 1) {
        throw new Error(
          "Several open chats share this title. Supply the link of an existing item or choose a distinct title.",
        )
      }
      const existing = byItem ?? byLink ?? exact[0]
      if (existing?.self) return useHere(self)
      if (!existing && !forceNew) {
        const near = eligible.filter(chat => !differentLink(chat) && compareTopics(chat.title, title) === "near")
        if (near.length) {
          const names = near.map(chat => JSON.stringify(chat.title) + " (chat:" + chat.id + ")").join(", ")
          throw new Error("Similar topic: " + names + ". Use its exact title or pass --force-new for a separate topic.")
        }
      }

      if (existing) {
        const currentLinkItems = link ? await orca.items(["--link", link]) : []
        const verified = await orca.inventory()
        const target = knownChat(verified.chats, existing.id)
        const currentOwner = currentLinkItems.find(item => item.chat.id === target.id)
        const itemStillOwned = currentOwner && currentOwner.chat.kind !== "home"
        if (
          target.home ||
          target.self ||
          (byItem ? !itemStillOwned : !byLink && titleKey(target.title) !== titleKey(existing.title))
        ) {
          throw new Error("The topic destination changed while routing. No brief sent.")
        }
      }
      entry = {
        phase: "pending",
        caller: self.id,
        target: existing?.id ?? "new",
        request: randomUUID(),
        brief: briefHash,
        title: titleHash,
        topic: topicHash,
        before: existing ? [] : chats.map(chat => chat.id),
      }
      sends[key] = entry
      journal.save()
      await deliver(orca, entry.target, entry.request, title, brief)
      entry.phase = "sent"
      journal.save()
    } else if (entry.phase === "pending") {
      const receipt = await orca.call(["orchestration", "request-show", "--request", entry.request])
      if (receipt.requestId !== entry.request || !["completed", "pending"].includes(String(receipt.state))) {
        throw new Error("No replayable Orca receipt for " + entry.request + ". Inspect delivery before any new send.")
      }
      await deliver(orca, entry.target, entry.request, title, brief)
      entry.phase = "sent"
      journal.save()
    }

    if (!entry.chat) {
      // Commit the send before trying to discover a new tab. A delayed inventory must never send again.
      if (entry.target !== "new") entry.chat = entry.target
      else {
        for (let i = 0; i < 8 && !entry.chat; i++) {
          const { chats } = await orca.inventory()
          const created = chats.filter(
            chat =>
              !chat.home &&
              !chat.self &&
              !chat.closed &&
              !entry.before.includes(chat.id) &&
              titleKey(chat.title) === titleKey(title),
          )
          if (created.length === 1) entry.chat = created[0].id
          if (created.length > 1) break
          if (!entry.chat) await Bun.sleep(250)
        }
      }
    }
    if (entry.chat) {
      entry.before = []
      if (linkHash) journal.data.links[linkHash] = entry.chat
    }
    journal.save()
    console.log(
      entry.chat
        ? "SENT chat:" + entry.chat
        : "SENT. Orca accepted " + entry.request + "; the chat ID is not yet known.",
    )
  })
}

async function deliver(orca: Orca, target: string, request: string, title: string, brief: Buffer) {
  try {
    const result = await orca.call(
      [
        "orchestration",
        "send",
        "--to",
        "bot:" + orca.bot.id,
        "--type",
        "handoff",
        "--chat",
        target,
        "--subject",
        title,
        "--body-file",
        "-",
        "--retry-request",
        request,
      ],
      20_000,
      brief,
    )
    requiredText(result.messageId)
  } catch (error) {
    throw new Error(
      (error as Error).message +
        " Delivery is unresolved for " +
        request +
        ". Rerun the same topic-chat open to reconcile it.",
    )
  }
}

function guardRouting(options: Map<string, string | true>, self: Chat) {
  for (const flag of ["--environment", "--pairing-code", "--on-client"]) {
    if (options.has(flag)) throw new Error("Topic chat requires the bot's own Orca host.")
  }
  const from = options.get("--from")
  if (from !== undefined && (from === true || sessionId(from) !== self.id))
    throw new Error("--from must identify this chat.")
}

function allowWork(orca: Orca, context: Awaited<ReturnType<typeof inspect>>, chat: Chat) {
  const kind = context.kind(chat)
  if (kind === "home" || kind === "run") throw new Error("Pass new work to its topic with topic-chat open.")
  if (kind === "unknown") throw new Error("The chat kind is unknown. Verify its Orca history.")
  const issue = titleProblem(chat.title, orca.settings.maxTitle, chat.lastAsked)
  if (issue) throw new Error(issue + " Use topic-chat rename in the owning chat.")
}

async function automation(orca: Orca, argv: string[], context: Awaited<ReturnType<typeof inspect>>) {
  const [verb, ...args] = argv
  if (verb !== "create" && verb !== "edit") throw new Error("Use automation create or automation edit.")
  const consent = args.includes("--allow-home-result")
  const forwarded = args.filter(arg => arg !== "--allow-home-result")
  const { options, positional } = readOptions(forwarded)
  guardRouting(options, context.self)
  const owner = options.get("--bot")
  if (owner !== undefined && (typeof owner !== "string" || !isSelf(owner, orca.bot))) {
    throw new Error("The automation must belong to this bot.")
  }

  const target = options.get("--runs-in")
  const results = options.get("--results-to")
  const id = options.get("--id") ?? positional[0]
  const saved =
    verb === "edit" ? automationRow((await orca.call(["automations", "show", requiredText(id)])).automation) : undefined
  if (saved && !saved.bot) return orca.call(["automations", verb, ...forwarded])
  if (saved?.bot && saved.bot.id !== orca.bot.id) throw new Error("The automation belongs to another bot.")
  if (!saved && owner === undefined) throw new Error("Pass --bot with this bot's ID.")
  const once = (options.has("--once") || saved?.once) && !options.has("--trigger") && !options.has("--schedule")
  if (once) return orca.call(["automations", verb, ...forwarded])
  if (target === true || results === true) throw new Error("Specify both automation routing values.")
  const fixed = target?.startsWith("chat:") ? target.slice(5) : target === undefined ? saved?.bot?.fixed : undefined
  const execution = target ?? saved?.bot?.runsIn
  if (fixed) {
    if (!target && saved?.bot?.homeIfGone)
      throw new Error("Set an explicit --runs-in target to remove the fallback to Home.")
    allowWork(orca, context, knownChat(context.chats, fixed))
  } else if (execution !== "new") {
    throw new Error("Recurring work needs --runs-in new or --runs-in chat:<named chat ID>.")
  }
  const destination = results ?? saved?.bot?.resultsTo
  if (!destination) throw new Error("Specify --results-to separately, for example --results-to none.")
  if (!fixed && destination === "chat" && !consent) {
    throw new Error("Choose --results-to none or thread, or explicitly approve a Home copy with --allow-home-result.")
  }
  return orca.call(["automations", verb, ...forwarded])
}

async function main(args: string[]) {
  let home = process.cwd()
  if (args[0] === "--home") {
    home = resolve(requiredText(args[1]))
    args = args.slice(2)
  }
  const [command, ...argv] = args
  if (command === "--help" || !command) {
    console.log(usage)
    return
  }

  if (realpathSync(home) !== realpathSync(process.cwd())) throw new Error("Run topic-chat from the bot home.")
  const orca = new Orca(home, readIdentity(home), readSettings(home))
  if (command === "open") return open(orca, argv)
  await orca.check()
  const context = await inspect(orca)
  const { self, chats, kind } = context
  const { options } = readOptions(argv)
  guardRouting(options, self)
  if (command === "kind") {
    console.log(kind(self))
    return
  }
  if (command === "rename") {
    if (argv.length !== 2 || argv[0] !== "--title") throw new Error("Use rename --title <topic> in the current chat.")
    if (!["named", "untitled", "thread", "fixed"].includes(kind(self))) {
      throw new Error(
        "Name the current topic, thread, or fixed automation chat. Use topic-chat open to route new work.",
      )
    }
    const title = formatTitle(requiredText(options.get("--title")), orca.settings)
    await orca.call(["chat", "rename", "--session", self.id, "--name", title])
    console.log("RENAMED chat:" + self.id)
    return
  }
  if (command === "item-add") {
    const owner = options.get("--for")
    if (owner !== undefined && (typeof owner !== "string" || !isSelf(owner, orca.bot))) {
      throw new Error("--for must identify this bot. Use the other bot's inbox for a cross-bot handoff.")
    }
    const explicit = options.get("--chat")
    const target = explicit === undefined ? self : knownChat(chats, requiredText(explicit))
    if (explicit !== undefined && !target.self) throw new Error("Open the topic and let that chat add its item.")
    allowWork(orca, context, target)
    const forwarded: string[] = []
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === "--chat" || argv[i] === "--for") i++
      else if (!/^--(?:chat|for)=/u.test(argv[i])) forwarded.push(argv[i])
    }
    await orca.call(["bot", "item", "add", ...forwarded])
    console.log("Item added in chat:" + self.id)
    return
  }
  if (command === "worker-start") {
    if (options.has("--item")) {
      const item = await orca.item(requiredText(options.get("--item")))
      if (item.chat.id !== self.id) throw new Error("Start the worker in the chat that owns this item.")
    } else {
      allowWork(orca, context, self)
    }
    const result = await orca.call(["orchestration", "worker-start", ...argv])
    console.log(JSON.stringify({ dispatchId: result.dispatchId, taskId: result.taskId, state: result.state }))
    return
  }
  if (command === "automation") {
    const result = await automation(orca, argv, context)
    console.log(JSON.stringify({ id: result.id, state: result.state ?? "accepted" }))
    return
  }
  throw new Error(usage)
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error("topic-chat: " + (error as Error).message)
    process.exitCode = 2
  }
}
