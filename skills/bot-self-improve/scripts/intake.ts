import { Database } from "bun:sqlite"
import { hash } from "node:crypto"
import { closeSync, lstatSync, openSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import {
  type CandidateGroup,
  type CommandChange,
  type IntakeRow,
  type ItemRevision,
  type Manifest,
  type Window,
  closedAt,
  eventPattern,
  itemNumber,
  readIntakeRow,
  validDay,
} from "./model.ts"
import { observedSteps } from "./patterns.ts"
import { type Comment, proseEvidence, reviewExcerpts } from "./prose.ts"
import {
  CliError,
  commandOutput,
  errorCode,
  integer,
  invalidEvidence,
  isArray,
  isRecord,
  object,
  parseJson,
} from "./runtime.ts"

const botIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}(?![\s\S])/i
const listCursorPattern = /^\d{1,16}:[1-9]\d{0,11}(?![\s\S])/
const schema =
  "CREATE TABLE IF NOT EXISTS intake (slot INTEGER PRIMARY KEY CHECK (slot = 1), revision INTEGER, bot TEXT, snapshot TEXT)"
const day = (time: number) => new Date(time).toISOString().slice(0, 10)

interface ClosedItem extends ItemRevision {
  uid: string
  closed: string
}

interface ActivityEvent {
  kind: unknown
  at: unknown
  audience: (string | undefined)[] | null | undefined
  ownActor: boolean
  personOwner: boolean
  forced: boolean
  to: unknown
  note: unknown
  comment: Comment | null
}

interface Activity {
  events: ActivityEvent[]
  complete: boolean
}

async function orca(args: string[]) {
  let output: string
  try {
    output = await commandOutput(
      [process.env.ORCA_CLI_COMMAND || "orca", "bot", "item", ...args, "--environment", "local", "--json"],
      5000,
    )
  } catch {
    throw new CliError("Orca could not read the scoped items. Retry the intake.")
  }
  let response: Record<string, unknown>
  try {
    response = object(parseJson(output))
  } catch {
    throw new CliError("Orca returned invalid JSON for the scoped items.")
  }
  if (response.ok !== true || !response.result || typeof response.result !== "object" || isArray(response.result)) {
    throw new CliError("Orca did not confirm the scoped read.")
  }
  return object(response.result)
}

function ownedItem(value: unknown, id: string) {
  const { number, owner, ...fields } = object(value)
  if (object(owner).botId !== id || !itemNumber(number)) {
    throw new CliError("Orca returned an item outside the verified bot scope.")
  }
  return { number, fields }
}

function privateClosure(fields: Record<string, unknown>) {
  const { status, closedAt: timestamp, assignee, chat, people = [] } = fields
  return status === "done" &&
    closedAt(timestamp) &&
    object(assignee).kind !== "owner" &&
    object(chat).kind !== "thread" &&
    isArray(people) &&
    people.length === 0
    ? timestamp
    : null
}

function closedItem(value: unknown, id: string, window: Window): ClosedItem | null {
  const { number, fields } = ownedItem(value, id)
  const timestamp = privateClosure(fields)
  if (timestamp === null) return null
  const closed = day(timestamp)
  if (!validDay(closed) || closed < window.since || closed > window.through) return null
  const { uid, version, chat } = fields
  if (!integer(version) || typeof uid !== "string" || !uid) {
    throw new CliError("Orca did not return a stable item revision.")
  }
  const { kind } = object(chat)
  return { number, closedAt: timestamp, closed, uid, version, chat: typeof kind === "string" ? { kind } : {} }
}

async function recentClosed(id: string, window: Window) {
  const items = new Map<number, ClosedItem>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < 100; page++) {
    const response = await orca([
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
    if (response.botId !== id || !isArray(response.items))
      throw new CliError("Orca did not confirm the requested bot scope.")
    for (const value of response.items) {
      const item = closedItem(value, id, window)
      if (!item) continue
      const prior = items.get(item.number)
      if (prior && (prior.uid !== item.uid || prior.version !== item.version || prior.closedAt !== item.closedAt)) {
        throw new CliError("A closed item changed during pagination. Retry the intake.")
      }
      items.set(item.number, item)
      if (items.size > 500) throw new CliError("Intake exceeded 500 recent completed items.")
    }
    const next = response.nextCursor
    if (next === undefined) return items
    if (typeof next !== "string" || !listCursorPattern.test(next) || cursors.has(next)) {
      throw new CliError("Orca returned an invalid or repeated item cursor.")
    }
    if (Number(next.split(":")[0]) < Date.parse(window.since)) return items
    cursor = next
    cursors.add(cursor)
  }
  throw new CliError("Intake exceeded 100 item pages.")
}

function parseEvent(event: unknown, bot: string): ActivityEvent {
  const { kind, at, actor, data, id } = object(event)
  const author = object(actor)
  const { actsFor, forced, to, note, text } = object(data)
  const audience = isArray(actsFor)
    ? actsFor.map(asker => {
        const { kind } = object(asker)
        return typeof kind === "string" ? kind : undefined
      })
    : actsFor === undefined
      ? undefined
      : null
  return {
    kind,
    at,
    audience,
    to,
    note,
    forced: Boolean(forced),
    ownActor: author.kind === "bot" && author.botId === bot,
    personOwner: author.kind === "owner" && Boolean(author.person),
    comment: typeof id === "string" && eventPattern.test(id) && typeof text === "string" ? { id, text } : null,
  }
}

const itemKey = (id: string, uid: string) => hash("sha256", `${id}:${uid}`)

async function activity(item: ItemRevision, id: string, matches: (uid: string) => boolean): Promise<Activity> {
  const events: ActivityEvent[] = []
  let cursor: string | undefined
  for (let page = 0; page < 5; page++) {
    const result = await orca(["show", String(item.number), ...(cursor ? ["--after", cursor] : [])])
    const { number, fields } = ownedItem(result.item, id)
    if (
      number !== item.number ||
      fields.version !== item.version ||
      fields.closedAt !== item.closedAt ||
      typeof fields.uid !== "string" ||
      !matches(fields.uid) ||
      privateClosure(fields) === null ||
      !isArray(result.events)
    ) {
      throw new CliError("A closed item changed during intake. Retry the intake.")
    }
    for (const event of result.events) {
      if (isRecord(event)) events.push(parseEvent(event, id))
    }
    const next = result.nextCursor
    if (next === undefined) return { events, complete: true }
    if (
      typeof next !== "string" ||
      !eventPattern.test(next) ||
      Number(next.slice(1)) <= Number(cursor?.slice(1) ?? 0)
    ) {
      throw new CliError("Orca returned an invalid item activity cursor.")
    }
    cursor = next
  }
  return { events, complete: false }
}

const ownerOnly = (audience: ActivityEvent["audience"]) => audience?.length === 1 && audience[0] === "owner"

function workEvidence(item: ItemRevision, { events, complete }: Activity) {
  if (events.some(event => event.personOwner || event.audience?.includes("person"))) return null
  const closure = events.find(event => event.kind === "status" && event.at === item.closedAt && event.to === "done")
  const note = closure?.ownActor && ownerOnly(closure.audience) && !closure.forced ? closure.note : undefined
  const privateHistory =
    closure &&
    complete &&
    !closure.forced &&
    (ownerOnly(closure.audience) ||
      events.some(event => event.kind === "made" && ownerOnly(event.audience)) ||
      (item.chat.kind === "home" &&
        events.every(({ audience }) => audience === undefined || audience?.every(kind => kind === "unknown"))))
  const comments = privateHistory
    ? events.flatMap(event => (event.kind === "commented" && event.ownActor && event.comment ? [event.comment] : []))
    : []
  return { note, comments }
}

function database(store: string, mode: "read" | "recover" | "write"): Database | null {
  const path = join(store, "intake.sqlite")
  let info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) {
    if (mode !== "write") return null
    try {
      closeSync(openSync(path, "wx", 0o600))
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error
    }
    info = lstatSync(path)
  }
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new CliError("Expected a private bot intake database.")
  }
  return new Database(path, { readonly: mode === "read", create: false, strict: true })
}

function snapshot(store: string, botId: string, recover = false): { revision: number; rows: IntakeRow[] } {
  const db = database(store, recover ? "recover" : "read")
  try {
    const row: unknown = db?.query("SELECT 1 FROM sqlite_schema WHERE name = 'intake'").get()
      ? db.query("SELECT revision, bot, snapshot FROM intake WHERE slot = 1").get()
      : null
    if (row === null) return { revision: 0, rows: [] }
    const { revision, bot, snapshot } = object(row)
    if (bot !== botId) throw new CliError("The intake database belongs to a different bot.")
    if (!integer(revision) || revision < 1 || typeof snapshot !== "string") invalidEvidence()
    const rows = parseJson(snapshot)
    if (!isArray(rows) || rows.length > 500) invalidEvidence()
    return { revision, rows: rows.map(readIntakeRow) }
  } finally {
    db?.close()
  }
}

export function readIntake(store: string, botId: string, window: Window) {
  return snapshot(store, botId).rows.filter(row => row.closed >= window.since && row.closed <= window.through)
}

function privateId(manifest: Manifest, id: string | undefined): string {
  if (!id || id !== manifest.id || !botIdPattern.test(id)) {
    throw new CliError("The requested bot ID does not match bot.json in this home.")
  }
  if (manifest.memberCount !== 0) throw new CliError("Automatic intake requires a bot home with no shared members.")
  return id
}

export async function inspectGroup(manifest: Manifest, group: CandidateGroup) {
  const id = privateId(manifest, manifest.id)
  const caller = await orca(["list", "--all", "--here", "--status", "done", "--limit", "1"])
  if (caller.botId !== id) throw new CliError("Open this review in the candidate bot's own context.")
  const items = []
  for (const row of group.rows) {
    const evidence = workEvidence(row, await activity(row, id, uid => itemKey(id, uid) === row.key))
    if (!evidence) throw new CliError("Orca no longer confirms private evidence for this group.")
    const excerpts = reviewExcerpts(evidence.comments, row.prose.events)
    if (excerpts.length !== row.prose.events.length) throw new CliError("The evidence changed. Run a fresh precheck.")
    items.push({ ref: row.key.slice(0, 24), excerpts })
  }
  return items
}

export interface IntakeState {
  previous: IntakeRow[]
  rows: IntakeRow[]
  itemsRead: number
}

export async function intake<T>({
  store,
  manifest,
  requestedId,
  window,
  applied,
  dryRun,
  summarize,
}: {
  store: string
  manifest: Manifest
  requestedId: string | undefined
  window: Window
  applied: CommandChange[]
  dryRun: boolean
  summarize: (state: IntakeState) => T
}): Promise<T> {
  const id = privateId(manifest, requestedId)
  const prior = snapshot(store, id, !dryRun)
  const cached = new Map(prior.rows.map(row => [row.key, row]))
  const rows: IntakeRow[] = []
  const items = await recentClosed(id, window)
  for (const item of items.values()) {
    const { closed, version, uid, number, closedAt: timestamp, chat } = item
    const eligible = applied.filter(change => change.appliedOn < closed)
    const approved = eligible.map(change => change.id).join(",")
    const key = itemKey(id, uid)
    const existing = cached.get(key)
    if (existing?.version === version && existing.closed === closed && existing.approved === approved) {
      rows.push(existing)
      continue
    }
    const evidence = workEvidence(item, await activity(item, id, actual => actual === uid))
    if (!evidence) continue
    const steps = observedSteps(evidence.note, eligible)
    const prose = steps === null ? proseEvidence(evidence.comments) : null
    const shared = { key, version, closed, approved }
    rows.push(
      prose ? { ...shared, steps: null, prose, number, closedAt: timestamp, chat } : { ...shared, steps, prose: null },
    )
  }
  rows.sort((a, b) => a.key.localeCompare(b.key))
  const summary = summarize({ previous: prior.rows, rows, itemsRead: items.size })
  if (!dryRun && !isDeepStrictEqual(rows, prior.rows)) {
    const db = database(store, "write")
    if (!db) invalidEvidence()
    try {
      const changes = db.transaction(() => {
        db.exec(schema)
        const payload = JSON.stringify(rows)
        return prior.revision
          ? db.run("UPDATE intake SET snapshot = ?, revision = revision + 1 WHERE slot = 1 AND revision = ?", [
              payload,
              prior.revision,
            ]).changes
          : db.run("INSERT INTO intake VALUES (1, 1, ?, ?) ON CONFLICT DO NOTHING", [id, payload]).changes
      })()
      if (!changes) throw new CliError("Another intake updated this bot. Retry the intake.")
    } finally {
      db.close()
    }
  }
  return summary
}
