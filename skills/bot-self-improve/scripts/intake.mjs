import { spawnSync } from "node:child_process"
import { hash } from "node:crypto"
import { closeSync, lstatSync, openSync } from "node:fs"
import { join } from "node:path"
import process from "node:process"
import { DatabaseSync } from "node:sqlite"
import { observedSteps } from "./patterns.mjs"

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

function closureNote(item, id) {
  let cursor
  for (let page = 0; page < 5; page++) {
    const result = orca(["show", String(item.number), ...(cursor ? ["--after", cursor] : [])])
    const detail = result.item
    assertOwned(detail, id)
    if (
      detail.number !== item.number ||
      detail.uid !== item.uid ||
      detail.version !== item.version ||
      detail.closedAt !== item.closedAt ||
      !closedHere(detail) ||
      !Array.isArray(result.events)
    ) {
      throw new Error("A closed item changed during intake. Retry the intake.")
    }
    const closure = result.events.find(
      event => event?.kind === "status" && event.at === item.closedAt && event.data?.to === "done",
    )
    if (closure) {
      const audience = closure.data.actsFor
      if (Array.isArray(audience) && audience.some(asker => asker?.kind === "person")) return { private: false }
      if (
        Array.isArray(audience) &&
        audience.length === 1 &&
        audience[0]?.kind === "owner" &&
        closure.actor?.kind === "bot" &&
        closure.actor.botId === id &&
        closure.data.forced !== true
      ) {
        return { private: true, note: closure.data.note }
      }
      break
    }
    const next = result.nextCursor
    if (next === undefined) break
    if (
      typeof next !== "string" ||
      !/^e[1-9]\d{0,14}$/.test(next) ||
      Number(next.slice(1)) <= Number(cursor?.slice(1) ?? 0)
    ) {
      throw new Error("Orca returned an invalid item activity cursor.")
    }
    cursor = next
  }
  return { private: true }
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

export function intake(store, manifest, id, window, applied, dryRun) {
  if (!botIdPattern.test(id ?? "") || id !== manifest.id) {
    throw new Error("The requested bot ID does not match bot.json in this home.")
  }
  if (!Array.isArray(manifest.members) || manifest.members.length) {
    throw new Error("Automatic intake requires a bot home with no shared members.")
  }
  const prior = snapshot(store, id, !dryRun)
  const cached = new Map(prior.rows.map(row => [row.key, row]))
  const rows = []
  for (const item of recentClosed(id, window).values()) {
    const closed = day(item.closedAt)
    const eligible = applied.filter(change => change.appliedOn < closed)
    const approved = eligible.map(change => change.id).join(",")
    const key = hash("sha256", item.uid)
    const existing = cached.get(key)
    if (existing?.version === item.version && existing.closed === closed && existing.approved === approved) {
      rows.push(existing)
      continue
    }
    const closure = closureNote(item, id)
    if (!closure.private) continue
    const steps = observedSteps(closure.note, eligible)
    rows.push({ key, version: item.version, closed, approved, steps })
  }
  rows.sort((a, b) => a.key.localeCompare(b.key))
  const payload = JSON.stringify(rows)
  const observations = list => JSON.stringify(list.map(row => [row.key, row.closed, row.steps]))
  const changed = observations(prior.rows) !== observations(rows)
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
  return {
    status: changed ? (dryRun ? "would-intake" : "ready") : "no-op",
    closedItems: rows.length,
    observedItems: rows.filter(row => row.steps !== null).length,
    unknownItems: rows.filter(row => row.steps === null).length,
  }
}
