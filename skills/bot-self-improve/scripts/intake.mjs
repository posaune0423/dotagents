import { spawnSync } from "node:child_process"
import { hash } from "node:crypto"
import { closeSync, lstatSync, openSync } from "node:fs"
import { join } from "node:path"
import process from "node:process"
import { DatabaseSync } from "node:sqlite"
import { observedSteps } from "./patterns.mjs"
import { proseEvidence, reviewExcerpts } from "./prose.mjs"

const botIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const listCursorPattern = /^\d{1,16}:[1-9]\d{0,11}$/
const itemNumber = n => Number.isSafeInteger(n) && n > 0 && n < 1e12
const day = time => new Date(time).toISOString().slice(0, 10)

function orca(args) {
  const command = process.env.ORCA_CLI_COMMAND || "orca"
  const result = spawnSync(command, ["bot", "item", ...args, "--environment", "local", "--json"], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error("Orca could not read the scoped items. Retry the intake.")
  let response
  try {
    response = JSON.parse(result.stdout)
  } catch {
    throw new Error("Orca returned invalid JSON for the scoped items.")
  }
  if (response?.ok !== true || !response.result) throw new Error("Orca did not confirm the scoped read.")
  return response.result
}

function assertOwned(item, id) {
  if (item?.owner?.botId !== id || !itemNumber(item.number)) {
    throw new Error("Orca returned an item outside the verified bot scope.")
  }
}

function closedHere(item) {
  return (
    item.status === "done" &&
    Number.isSafeInteger(item.closedAt) &&
    item.closedAt > 0 &&
    item.closedAt <= 8.64e15 &&
    item.assignee?.kind !== "owner" &&
    item.chat?.kind !== "thread" &&
    (item.people === undefined || (Array.isArray(item.people) && !item.people.length))
  )
}

function recentClosed(id, window) {
  const items = new Map()
  const cursors = new Set()
  let cursor
  for (let page = 0; page < 100; page++) {
    const response = orca([
      "list",
      "--all",
      "--bot",
      id,
      "--status",
      "done",
      "--limit",
      "100",
      ...(cursor ? ["--cursor", cursor] : []),
    ])
    if (response.botId !== id || !Array.isArray(response.items)) {
      throw new Error("Orca did not confirm the requested bot scope.")
    }
    for (const item of response.items) {
      assertOwned(item, id)
      if (!closedHere(item)) continue
      const closed = day(item.closedAt)
      if (closed < window.since || closed > window.through) continue
      if (!Number.isSafeInteger(item.version) || typeof item.uid !== "string" || !item.uid) {
        throw new Error("Orca did not return a stable item revision.")
      }
      const prior = items.get(item.number)
      if (prior && (prior.uid !== item.uid || prior.version !== item.version || prior.closedAt !== item.closedAt)) {
        throw new Error("A closed item changed during pagination. Retry the intake.")
      }
      items.set(item.number, item)
      if (items.size > 500) throw new Error("Intake exceeded 500 recent completed items.")
    }
    cursor = response.nextCursor
    if (cursor === undefined) return items
    if (typeof cursor !== "string" || !listCursorPattern.test(cursor) || cursors.has(cursor)) {
      throw new Error("Orca returned an invalid or repeated item cursor.")
    }
    if (Number(cursor.split(":")[0]) < Date.parse(window.since)) return items
    cursors.add(cursor)
  }
  throw new Error("Intake exceeded 100 item pages.")
}

function activity(item, id, matches = detail => detail.uid === item.uid) {
  const events = []
  let cursor
  for (let page = 0; page < 5; page++) {
    const result = orca(["show", String(item.number), ...(cursor ? ["--after", cursor] : [])])
    const detail = result.item
    assertOwned(detail, id)
    if (
      detail.number !== item.number ||
      detail.version !== item.version ||
      detail.closedAt !== item.closedAt ||
      !matches(detail) ||
      !closedHere(detail) ||
      !Array.isArray(result.events)
    ) {
      throw new Error("A closed item changed during intake. Retry the intake.")
    }
    events.push(...result.events)
    const next = result.nextCursor
    if (next === undefined) return { events, complete: true }
    if (
      typeof next !== "string" ||
      !/^e[1-9]\d{0,14}$/.test(next) ||
      Number(next.slice(1)) <= Number(cursor?.slice(1) ?? 0)
    ) {
      throw new Error("Orca returned an invalid item activity cursor.")
    }
    cursor = next
  }
  return { events, complete: false }
}

const ownerOnly = audience => Array.isArray(audience) && audience.length === 1 && audience[0]?.kind === "owner"

function workEvidence(item, id, { events, complete }) {
  const closure = events.find(
    event => event?.kind === "status" && event.at === item.closedAt && event.data?.to === "done",
  )
  const audiences = events.map(event => event?.data?.actsFor)
  if (
    audiences.some(audience => Array.isArray(audience) && audience.some(asker => asker?.kind === "person")) ||
    events.some(event => event?.actor?.kind === "owner" && event.actor.person)
  ) {
    return { excluded: true }
  }
  const ownActor = event => event?.actor?.kind === "bot" && event.actor.botId === id
  const note =
    ownActor(closure) && ownerOnly(closure.data.actsFor) && !closure.data.forced ? closure.data.note : undefined
  const privateHistory =
    closure &&
    complete &&
    !closure.data.forced &&
    (ownerOnly(closure.data.actsFor) ||
      events.some(event => event?.kind === "made" && ownerOnly(event.data?.actsFor)) ||
      (item.chat?.kind === "home" &&
        audiences.every(
          audience =>
            audience === undefined || (Array.isArray(audience) && audience.every(asker => asker?.kind === "unknown")),
        )))
  const comments = privateHistory
    ? events
        .filter(event => event?.kind === "commented" && ownActor(event) && typeof event.data?.text === "string")
        .map(event => ({ id: event.id, text: event.data.text }))
    : []
  return { note, comments }
}

function itemKey(id, uid) {
  return hash("sha256", `${id}:${uid}`)
}

function database(store, write, operation, recover = false) {
  const path = join(store, "intake.sqlite")
  let stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) {
    if (!write) return operation(null)
    try {
      closeSync(openSync(path, "wx", 0o600))
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
    stat = lstatSync(path)
  }
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw new Error("Expected a private bot intake database.")
  }
  const db = new DatabaseSync(path, { readOnly: !write && !recover })
  try {
    if (write)
      db.exec(
        "CREATE TABLE IF NOT EXISTS intake (slot INTEGER PRIMARY KEY CHECK (slot = 1), revision INTEGER, bot TEXT, snapshot TEXT)",
      )
    return operation(db)
  } finally {
    db.close()
  }
}

function snapshot(store, botId, recover = false) {
  const row = database(
    store,
    false,
    db => {
      if (!db?.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'intake'").get()) return undefined
      return db.prepare("SELECT revision, bot, snapshot FROM intake WHERE slot = 1").get()
    },
    recover,
  )
  if (row && row.bot !== botId) throw new Error("The intake database belongs to a different bot.")
  return { revision: row?.revision ?? 0, rows: row ? JSON.parse(row.snapshot) : [] }
}

export function readIntake(store, botId, window) {
  return snapshot(store, botId).rows.filter(row => row.closed >= window.since && row.closed <= window.through)
}

function assertPrivateHome(manifest, id) {
  if (!botIdPattern.test(id ?? "") || id !== manifest.id) {
    throw new Error("The requested bot ID does not match bot.json in this home.")
  }
  if (!Array.isArray(manifest.members) || manifest.members.length) {
    throw new Error("Automatic intake requires a bot home with no shared members.")
  }
}

export function inspectGroup(manifest, group) {
  const id = manifest.id
  assertPrivateHome(manifest, id)
  const caller = orca(["list", "--all", "--here", "--status", "done", "--limit", "1"])
  if (caller.botId !== id) throw new Error("Open this review in the candidate bot's own context.")
  return group.rows.map((row, index) => {
    const history = activity(row, id, detail => itemKey(id, detail.uid) === row.key)
    const { comments } = workEvidence(row, id, history)
    if (!comments) throw new Error("Orca no longer confirms private evidence for this group.")
    const excerpts = reviewExcerpts(comments, row.prose.events)
    if (excerpts.length !== row.prose.events.length) throw new Error("The evidence changed. Run a fresh precheck.")
    return { ref: group.summary.refs[index], excerpts }
  })
}

export function intake(store, manifest, id, window, applied, dryRun, summarize) {
  assertPrivateHome(manifest, id)
  const prior = snapshot(store, id, !dryRun)
  const cached = new Map(prior.rows.map(row => [row.key, row]))
  const rows = []
  const items = recentClosed(id, window)
  for (const item of items.values()) {
    const closed = day(item.closedAt)
    const eligible = applied.filter(change => change.appliedOn < closed)
    const approved = eligible.map(change => change.id).join(",")
    const key = itemKey(id, item.uid)
    const existing = cached.get(key)
    if (existing?.version === item.version && existing.closed === closed && existing.approved === approved) {
      rows.push(existing)
      continue
    }
    const evidence = workEvidence(item, id, activity(item, id))
    if (evidence.excluded) continue
    const steps = observedSteps(evidence.note, eligible)
    const prose = steps === null ? proseEvidence(evidence.comments) : null
    rows.push({
      key,
      version: item.version,
      closed,
      approved,
      steps,
      prose,
      ...(prose ? { number: item.number, closedAt: item.closedAt, chat: { kind: item.chat?.kind } } : {}),
    })
  }
  rows.sort((a, b) => a.key.localeCompare(b.key))
  const summary = summarize({ previous: prior.rows, rows, itemsRead: items.size })
  const payload = JSON.stringify(rows)
  if (!dryRun && JSON.stringify(prior.rows) !== payload) {
    const updated = database(store, true, db =>
      prior.revision
        ? db
            .prepare("UPDATE intake SET snapshot = ?, revision = revision + 1 WHERE slot = 1 AND revision = ?")
            .run(payload, prior.revision)
        : db.prepare("INSERT INTO intake VALUES (1, 1, ?, ?) ON CONFLICT DO NOTHING").run(id, payload),
    )
    if (!updated.changes) throw new Error("Another intake updated this bot. Retry the intake.")
  }
  return summary
}
