import { afterEach, beforeEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { hash } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { isArray, object, parseJson } from "../scripts/runtime.ts"

const skill = realpathSync(join(import.meta.dirname, ".."))
const firstId = "3182f6d3-8e2f-484b-b12c-a5159747322a"
const secondId = "6a27c520-61f7-4759-819a-67c5bb77bcad"
const today = "2026-12-17"
const later = "2026-12-20"
const store = ".bot-self-improve"
const pattern = "jq-sort-cmp-shasum-check"
const waitlist = "申込数と定員を照合して待機順を確認し、取消分について繰り上げ案内を準備しました。"
let root: string
let bin: string
let data: string
let log: string
let first: string
let second: string

function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value))
}

function work(
  bot: string,
  number: number,
  options: {
    day?: string
    commands?: string[]
    comments?: string[]
    metadata?: Record<string, unknown>
  } = {},
) {
  const closed = Date.parse((options.day ?? today) + "T10:00:00Z")
  const actor = { kind: "bot", botId: bot }
  const comments = options.comments ?? []
  const item = {
    uid: "private-uid-" + number,
    number,
    owner: { botId: bot },
    title: "TEST_SECRET export check",
    closedAt: closed,
    lastActivityAt: closed,
    version: 2,
    status: "done",
    ...(comments.length ? { chat: { kind: "home" } } : {}),
    ...options.metadata,
  }
  const events: Record<string, unknown>[] = comments.map((text, index) => ({
    id: "e" + (number * 10 + index),
    kind: "commented",
    at: closed - 100 + index,
    actor,
    data: { text },
  }))
  const note = (options.commands ?? [])
    .map(command => "- " + String.fromCharCode(96) + command + String.fromCharCode(96))
    .join("\n")
  const close = comments.length
    ? { to: "done", actsFor: [{ kind: "unknown" }] }
    : { to: "done", note, actsFor: [{ kind: "owner" }] }
  events.push({ kind: "status", at: closed, actor, data: close })
  return { item, events }
}

type Work = ReturnType<typeof work>

function page(botId: string, rows: Work[], nextCursor?: string) {
  return { botId, items: rows.map(row => row.item), nextCursor }
}

function seed(firstRows: Work[], secondRows: Work[] = []) {
  writeJson(data, {
    bots: { [firstId]: { first: page(firstId, firstRows) }, [secondId]: { first: page(secondId, secondRows) } },
    details: Object.fromEntries([...firstRows, ...secondRows].map(row => [row.item.number, row])),
  })
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bot-self-improve-")))
  first = join(root, firstId)
  second = join(root, secondId)
  bin = join(root, "bin")
  data = join(root, "items.json")
  log = join(root, "calls.ndjson")
  mkdirSync(bin)
  writeFileSync(log, "")
  writeFileSync(join(bin, "orca"), '#!/bin/sh\nexec "$FAKE_BUN" run "$FAKE_ORCA" "$@"\n', { mode: 0o700 })
  writeJson(join(first, "bot.json"), { id: firstId, members: [] })
  writeJson(join(second, "bot.json"), { id: secondId, members: [] })
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

interface CallOptions {
  code?: number
  env?: Record<string, string>
  caller?: string
  installed?: boolean
}

function invoke(home: string, args: string[], options: CallOptions = {}) {
  const cli = options.installed ? join(store, "skill/scripts/self-improve.ts") : join(skill, "scripts/self-improve.ts")
  const output = Bun.spawnSync([process.execPath, "run", "--no-env-file", cli, ...args], {
    cwd: home,
    env: options.env ?? {
      PATH: bin,
      HOME: root,
      ORCA_CLI_COMMAND: "orca",
      FAKE_ITEMS: data,
      FAKE_CALLS: log,
      FAKE_BUN: process.execPath,
      FAKE_ORCA: join(import.meta.dirname, "fake-orca.ts"),
      FAKE_CALLER_BOT: options.caller ?? home.split("/").at(-1) ?? "",
    },
    timeout: 15_000,
  })
  const stdout = output.stdout.toString()
  const stderr = output.stderr.toString()
  expect(output.exitCode, stderr || stdout).toBe(options.code ?? 0)
  return { stdout, stderr }
}

function call(home: string, args: string[], options?: CallOptions) {
  const result = invoke(home, args, options)
  expect(result.stderr).toBe("")
  return object(parseJson(result.stdout))
}

function failure(home: string, args: string[], message: string, options?: CallOptions) {
  const result = invoke(home, args, { ...options, code: 1 })
  expect(result.stdout).toBe("")
  expect(result.stderr).toContain(message)
  expect(result.stderr).not.toContain("TEST_SECRET")
  return result.stderr
}

function record(home: string, number: number, links = "manual-pass", proof = "after-feedback", day = today) {
  return call(home, ["record", "--item", String(number), "--closed", day, "--links", links, "--proof", proof], {
    installed: true,
  })
}

function review(home: string, day = today, ...flags: string[]) {
  return call(home, ["run", "--as-of", day, ...flags])
}

function scanArgs(home: string, day = today, ...flags: string[]) {
  return ["precheck", "--bot-id", home === first ? firstId : secondId, "--as-of", day, ...flags]
}

function precheck(home: string, code = 0, day = today, ...flags: string[]) {
  return call(home, scanArgs(home, day, ...flags), { code })
}

function calls() {
  return readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(line => array(parseJson(line)))
}

function array(value: unknown): unknown[] {
  if (!isArray(value)) throw new Error("Expected an array in the synthetic fixture")
  return value
}

function one(value: unknown) {
  const items = array(value)
  expect(items).toHaveLength(1)
  return object(items[0])
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected text in the synthetic fixture")
  return value
}

function state(home: string) {
  const records: Record<string, unknown> = {}
  const directory = join(home, store)
  if (!existsSync(directory)) return records
  for (const key of readdirSync(directory, { recursive: true, encoding: "utf8" }).sort()) {
    if (key.startsWith("skill/")) continue
    const path = join(directory, key)
    const info = lstatSync(path)
    if (info.isSymbolicLink()) records[key] = { link: realpathSync(path) === skill ? "skill" : "other" }
    else if (key.endsWith(".json")) {
      records[key] = { mode: info.mode & 0o777, value: parseJson(readFileSync(path, "utf8")) }
    } else if (key === "intake.sqlite") {
      using db = new Database(path, { readonly: true })
      const schema = object(db.query("SELECT sql FROM sqlite_master WHERE name = 'intake'").get()).sql
      const rows = db
        .query("SELECT slot, revision, bot, snapshot FROM intake")
        .all()
        .map(row => {
          const { slot, revision, bot, snapshot } = object(row)
          return [slot, revision, bot, parseJson(text(snapshot))]
        })
      records[key] = { mode: info.mode & 0o777, schema, rows }
    }
  }
  return records
}

test("install, record, rollback, and safe reruns", () => {
  expect(call(first, ["install", "--dry-run"])).toEqual({ status: "would-install" })
  expect(existsSync(join(first, store))).toBe(false)
  failure(first, ["run", "--as-of", today], "opted in")
  expect(call(first, ["install"]).status).toBe("installed")
  expect(call(first, ["install"]).status).toBe("already-installed")
  expect(call(first, ["run", "--as-of", today], { installed: true }).status).toBe("no-op")
  expect(record(first, 1).status).toBe("recorded")
  expect(record(first, 1).status).toBe("already-recorded")
  const before = state(first)
  expect(before["evidence/1.json"]).toEqual({
    mode: 0o600,
    value: { item: "1", closed: today, links: "manual-pass", proof: "after-feedback" },
  })
  expect(call(first, ["rollback", "--dry-run"]).status).toBe("would-roll-back")
  expect(state(first)).toEqual(before)
  expect(call(first, ["rollback"]).status).toBe("rolled-back")
  expect(call(first, ["rollback"]).status).toBe("already-rolled-back")
  delete before.skill
  expect(state(first)).toEqual(before)
  failure(first, ["run", "--as-of", today], "opted in")
  call(first, ["install"])
  expect(object(review(first).metrics).closedItems).toBe(1)
})

test("manual drafts and paired synthetic comparison", () => {
  call(first, ["install"])
  call(second, ["install"])
  record(first, 1)
  record(first, 2)
  record(first, 9, undefined, undefined, "2026-11-17")
  record(first, 10, undefined, undefined, "2026-12-18")
  record(second, 1, "script-pass", "first-delivery")
  record(second, 2, "unknown", "unknown")
  const dry = review(first, today, "--dry-run")
  expect(dry.status).toBe("would-propose")
  expect(existsSync(join(first, store, "proposals"))).toBe(false)
  const run = review(first)
  expect(run.proposals).toEqual(dry.proposals)
  const [script, skillProposal] = array(run.proposals).map(object)
  expect(object(script.verify).script).toBe("scripts/verify-project-links.sh")
  expect(object(object(skillProposal.nextRun).rate).numerator).toBe("proofAfterFeedback")
  expect(object(run.metrics).closedItems).toBe(2)
  expect(review(first).status).toBe("no-op")
  const apply = [
    "applied",
    "--proposal",
    text(skillProposal.id),
    "--as-of",
    today,
    "--synthetic-cases",
    "3",
    "--before-pass",
    "1",
    "--after-pass",
  ]
  failure(first, [...apply, "4"], "synthetic")
  failure(second, [...apply, "3"], "saved proposal")
  expect(call(first, [...apply, "3"]).status).toBe("applied-recorded")
  expect(call(first, [...apply, "3"]).status).toBe("already-applied")
  expect(one(review(first).comparisons)).toMatchObject({ beforePassed: 1, afterPassed: 3 })
  const control = review(second)
  expect(control.metrics).toMatchObject({ linkChecksPassed: 1, linkChecksUnknown: 1 })
  expect(control.proposals).toEqual([])
})

test("rejects conflicting records and shared evidence paths", () => {
  call(first, ["install"])
  call(second, ["install"])
  record(first, 1)
  const args = ["record", "--item", "1", "--closed", today, "--proof", "after-feedback", "--links"]
  failure(first, [...args, "script-pass"], "different evidence")
  failure(first, [...args, "TEST_SECRET"], "Invalid evidence")
  symlinkSync(join(first, store, "evidence"), join(second, store, "evidence"))
  failure(second, ["run", "--as-of", today], "real directory")
})

test("identity mismatch, scope mismatch, and shared members block item reads", () => {
  call(first, ["install"])
  failure(first, ["precheck", "--bot-id", secondId], "bot ID")
  expect(calls()).toEqual([])
  writeJson(data, { bots: { [firstId]: { first: page(secondId, [work(secondId, 1)]) } } })
  failure(first, scanArgs(first), "scope")
  writeJson(join(first, "bot.json"), { id: firstId, members: [{}] })
  failure(first, scanArgs(first), "shared members")
  expect(calls().map(args => args[2])).toEqual(["list"])
})

test("pagination, dedup, all-unknown no-op, failure retry, and two-bot isolation", () => {
  call(first, ["install"])
  call(second, ["install"])
  const a = work(firstId, 1)
  const b = work(firstId, 2)
  const other = work(secondId, 3)
  const old = work(firstId, 11, { day: "2026-11-12" })
  const open = work(firstId, 12, { metadata: { status: "planned", closedAt: null } })
  const shared = work(firstId, 13, { metadata: { people: [{ accountId: "TEST_SECRET" }] } })
  const cursor = a.item.lastActivityAt + ":1"
  const fixture = {
    bots: {
      [firstId]: { first: page(firstId, [a], cursor), [cursor]: page(firstId, [a, b, old, open, shared]) },
      [secondId]: { first: page(secondId, [other]) },
    },
    details: { 1: a, 2: b, 3: other },
  }
  writeJson(data, { ...fixture, fail: 2 })
  failure(first, scanArgs(first), "Orca")
  expect(object(review(first).intake).closedItems).toBe(0)
  writeJson(data, fixture)
  const scan = precheck(first, 3)
  expect(scan).toMatchObject({ unknownItems: 2, exitCode: 3, status: "no-op" })
  expect(precheck(first, 3)).toEqual(scan)
  expect(
    calls()
      .filter(args => args[2] === "show")
      .map(args => args[3]),
  ).toEqual(["1", "2", "1", "2"])
  expect(precheck(second, 3).closedItems).toBe(1)
  const snapshot = object(state(first)["intake.sqlite"])
  expect(snapshot.mode).toBe(0o600)
  const [slot, revision, owner, rows] = array(array(snapshot.rows)[0])
  expect([slot, revision, owner, array(rows).length]).toEqual([1, 1, firstId, 2])
  expect(JSON.stringify(rows)).not.toMatch(/TEST_SECRET|private-uid/)
  const otherSnapshot = object(state(second)["intake.sqlite"])
  expect(array(array(array(otherSnapshot.rows)[0])[3])).toHaveLength(1)
})

test("novel command draft and next-run comparison for an applied script", () => {
  call(first, ["install"])
  call(second, ["install"])
  const commands = ["jq . first.json", "sort TEST_SECRET", "cmp scratch agreed", "shasum -c sums"]
  const original = [
    work(firstId, 101, { commands }),
    work(firstId, 102, { commands }),
    work(firstId, 103, { commands: [...commands, "curl $(touch SHOULD_NOT_EXIST)"] }),
  ]
  const controls = [
    work(secondId, 201, { commands }),
    work(secondId, 202, { commands: [commands[1], commands[0], ...commands.slice(2)] }),
  ]
  seed(original, controls)
  expect(precheck(first, 0, today, "--dry-run").status).toBe("would-intake")
  expect(object(review(first).intake).closedItems).toBe(0)
  precheck(first)
  expect(one(review(first, today, "--dry-run").proposals).id).toBe(pattern)
  expect(existsSync(join(first, "SHOULD_NOT_EXIST"))).toBe(false)
  precheck(second, 3)
  expect(review(second).proposals).toEqual([])
  review(first)
  const script = "node checks/verify-export.mjs"
  expect(call(first, ["applied", "--proposal", pattern, "--script", script, "--as-of", today]).status).toBe(
    "applied-recorded",
  )
  const checks = commands.slice(-2)
  const observed = [script + " artifact.json", ...checks]
  seed(
    [
      ...original,
      work(firstId, 105, { day: later, commands: observed }),
      work(firstId, 106, { day: later, commands: observed }),
      work(firstId, 107, { day: later, commands: ["bash checks/other.sh artifact.json", ...checks] }),
    ],
    controls,
  )
  precheck(first, 0, later)
  const comparison = one(review(first, later).comparisons)
  expect(object(object(comparison.before).metrics).manualItems).toBe(2)
  expect(object(comparison.after).metrics).toEqual({
    closedItems: 3,
    unknownItems: 1,
    comparableItems: 2,
    manualItems: 0,
    scriptItems: 2,
  })
  expect(precheck(first, 3, later).status).toBe("no-op")
})

test("prose review distinguishes shared goals, abstains, and scopes inspection", () => {
  const opening =
    "定員表を確認し、取消枠を空席に戻してから待機列の先頭に繰り上げを案内しました。 https://example.invalid/TEST_SECRET"
  seed(
    [
      work(firstId, 301, { comments: [opening] }),
      work(firstId, 302, {
        comments: ["定員表でキャンセル分を反映し、待機列の順番を確かめて次の申込者に案内しました。"],
      }),
      work(firstId, 303, {
        comments: [
          "予約一覧と案内を確認し、設備点検を担当する人へ当番表と立会日を共有しました。",
          "設備点検に必要な鍵の受け渡しを確認しました。参加登録の変更はありません。",
        ],
      }),
      work(firstId, 304, {
        comments: [
          "予約一覧と案内を確認し、備品を手配するために納品時刻と配送先を伝えました。",
          "備品の受け取り先と数量を納品書に追記しました。参加枠は変更していません。",
        ],
      }),
    ],
    [work(secondId, 321, { comments: [opening] })],
  )
  expect(precheck(second, 3, today, "--dry-run").candidateGroupCount).toBe(0)
  expect(existsSync(join(second, store))).toBe(false)
  call(first, ["install"])
  call(second, ["install"])
  const scan = precheck(first, 0, today, "--dry-run")
  expect(scan).toMatchObject({ itemsRead: 4, unknownItems: 4, candidateGroupCount: 2 })
  expect(JSON.stringify(scan)).not.toMatch(/TEST_SECRET|private-uid/)
  expect(precheck(first).candidateGroups).toEqual(scan.candidateGroups)
  expect(precheck(first, 3).candidateGroupCount).toBe(2)
  expect(precheck(second, 3).candidateGroupCount).toBe(0)
  const pending = array(review(first).candidateGroups).map(object)
  expect(pending.map(group => group.itemCount)).toEqual([2, 2])
  for (const group of pending) {
    const target = ["--group", text(group.id), "--as-of", today]
    failure(first, ["inspect", ...target], "own context", { caller: secondId })
    failure(second, ["inspect", ...target], "candidate group")
    const inspected = JSON.stringify(call(first, ["inspect", ...target]))
    expect(inspected).not.toMatch(/TEST_SECRET|private-uid/)
    const decision = ["decide", ...target]
    const applied = ["applied", "--proposal", text(group.id), "--as-of", today]
    if (inspected.includes("待機列")) {
      const proposal = [
        ...decision,
        "--kind",
        "skill",
        "--refs",
        array(group.refs).map(text).join(","),
        "--summary",
        "取消枠の優先順を2件で確認した",
        "--change",
        "案内前の照合を追加する",
        "--verify",
        "残席と満席の合成例で確認する",
      ]
      expect(call(first, proposal).outcome).toBe("proposal")
      expect(call(first, proposal).status).toBe("already-decided")
      call(first, [...applied, "--synthetic-cases", "2", "--before-pass", "1", "--after-pass", "2"])
    } else {
      expect(call(first, [...decision, "--abstain", "different-goals"]).outcome).toBe("abstention")
      failure(first, applied, "saved proposal")
    }
  }
  const result = review(first)
  expect(result.reviewDecisions).toEqual({ proposals: 1, abstentions: 1 })
  expect(one(result.comparisons).afterPassed).toBe(2)
  expect(precheck(first, 3).exitCode).toBe(3)
  expect(JSON.stringify(state(first)["intake.sqlite"])).not.toMatch(/定員表|設備点検|TEST_SECRET/)
})

function inspectGroup() {
  const group = one(precheck(first).candidateGroups)
  return call(first, ["inspect", "--group", text(group.id), "--as-of", today])
}

function excerpts(result: Record<string, unknown>) {
  return array(result.items)
    .flatMap(item => array(object(item).excerpts))
    .map(text)
    .sort()
}

test("rejects ambiguous owner metadata and redacts Unicode-delimited paths", () => {
  const rows = [341, 342, 343, 344].map(number =>
    work(firstId, number, {
      comments: [waitlist + "\ufeff/private/TEST_SECRET.txt"],
    }),
  )
  rows[2].events.unshift({ actor: { kind: "owner", person: {} } })
  const last = rows[3].events.at(-1)
  if (!last) throw new Error("Expected a closing event")
  last.data = { ...object(last.data), forced: {} }
  seed(rows)
  call(first, ["install"])
  const summary = precheck(first)
  expect(summary).toMatchObject({ itemsRead: 4, closedItems: 3 })
  const group = one(summary.candidateGroups)
  expect(group.itemCount).toBe(2)
  const result = call(first, ["inspect", "--group", text(group.id), "--as-of", today])
  expect(JSON.stringify(result)).not.toContain("TEST_SECRET")
  expect(array(result.items)).toHaveLength(2)
})

test("finds list layouts after long blank-line runs", () => {
  seed([
    work(firstId, 351, { comments: [waitlist + "\n".repeat(50_000) + "結果を確認しました。\u2028\ufeff 2. 照合する"] }),
    work(firstId, 352, { comments: [waitlist + "\r\t• 状態を確認する"] }),
    work(firstId, 353, { comments: [waitlist + "\n状態を確認する"] }),
  ])
  call(first, ["install"])
  expect(one(precheck(first).candidateGroups).itemCount).toBe(2)
})

test("redacts nested code runs and paths with mixed delimiters", () => {
  seed([
    work(firstId, 361, { comments: [waitlist + " `pin=alpha` ``pin=`bravo` end`` ````pin=charlie ``` pin=delta````"] }),
    work(firstId, 362, {
      comments: [
        waitlist +
          ' (/private/example-a) 「/private/example-b」 file=/private/example-c "C:\\private\\example-d" /private/example-e 全件確認済み',
      ],
    }),
  ])
  call(first, ["install"])
  expect(excerpts(inspectGroup())).toEqual([
    waitlist + ' ([path] 「[path] file=[path] "[path] [path] 全件確認済み',
    waitlist + " [code] [code] [code]",
  ])
})

test("omits oversized comments before redaction", () => {
  seed([
    work(firstId, 371, { comments: [waitlist + " pin=" + "a".repeat(40_000)] }),
    work(firstId, 372, { comments: [waitlist] }),
  ])
  call(first, ["install"])
  expect(excerpts(inspectGroup())).toEqual(["[omitted: comment too long]", waitlist])
})

test("redacts code with asymmetric backtick runs", () => {
  seed([
    work(firstId, 381, { comments: [waitlist + " `pin=echo`` 照合済み"] }),
    work(firstId, 382, { comments: [waitlist + " `pin=foxtrot `` pin=golf` 照合済み"] }),
  ])
  call(first, ["install"])
  const redacted = waitlist + " [code] 照合済み"
  expect(excerpts(inspectGroup())).toEqual([redacted, redacted])
})

test("doctor checks canonical cache paths and reports version drift", () => {
  const codex = join(root, "codex")
  const claude = join(root, "claude")
  const env = { PATH: bin, HOME: root, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude, DOCTOR_FIXTURE: root }
  const missing = call(root, ["doctor"], { env, code: 1 })
  expect(Object.values(object(missing.hosts)).map(part => object(part).status)).toEqual([
    "cli-unavailable",
    "missing",
    "cli-unavailable",
  ])
  const plugin = "pstack-orca"
  const id = plugin + "@" + plugin
  const suffix = "plugins/cache/pstack-orca/pstack-orca/0.1.5"
  const codexPath = join(codex, suffix)
  const claudePath = join(claude, suffix)
  const agyPath = join(root, ".gemini/config/plugins", plugin)
  for (const [host, path, version, manifest] of [
    ["codex", codexPath, "0.1.5", ".claude-plugin/plugin.json"],
    ["claude", claudePath, "0.1.5", ".claude-plugin/plugin.json"],
    ["agy", agyPath, "0.1.0", "plugin.json"],
  ]) {
    const entry = { name: plugin, enabled: true, installed: true, version, path }
    writeJson(join(path, manifest), { name: plugin, version })
    for (const name of [
      "poteto-mode",
      "reflect",
      "brainmaxxing-ruminate",
      "brainmaxxing-meditate",
      "principle-build-the-lever",
      "principle-encode-lessons-in-structure",
    ]) {
      writeJson(join(path, "skills", name, "SKILL.md"), "synthetic")
    }
    for (const asset of [
      "docs/harness/runtime.md",
      "skills/poteto-mode/worker.md",
      "vendor/lauren/brainmaxxing/.agents/skills/ruminate/SKILL.md",
      "vendor/lauren/brainmaxxing/.agents/skills/meditate/SKILL.md",
    ]) {
      writeJson(join(path, asset), "synthetic")
    }
    if (host !== "claude") {
      writeJson(join(root, host + ".json"), host === "codex" ? { installed: [entry] } : [entry])
      writeFileSync(join(bin, host), '#!/bin/sh\n/bin/cat "$DOCTOR_FIXTURE/' + host + '.json"\n', { mode: 0o700 })
    }
  }
  function registry(installPath: string) {
    writeJson(join(claude, "plugins/installed_plugins.json"), {
      plugins: {
        [id]: [{ installPath, version: "0.1.5", scope: "user" }],
      },
    })
  }
  registry(claudePath)
  writeJson(join(claude, "plugins/known_marketplaces.json"), { [plugin]: {} })
  writeJson(join(claude, "settings.json"), { enabledPlugins: { [id]: true } })
  const ready = call(root, ["doctor"], { env })
  expect(ready.versionDrift).toBe(true)
  const canonical = join(root, "shared-plugin-copy")
  const alias = join(root, "registered-plugin-alias")
  renameSync(claudePath, canonical)
  symlinkSync(canonical, claudePath)
  symlinkSync(canonical, alias)
  registry(alias)
  expect(call(root, ["doctor"], { env })).toEqual(ready)
  registry(codexPath)
  unlinkSync(join(codexPath, "skills/reflect/SKILL.md"))
  const incomplete = object(call(root, ["doctor"], { env, code: 1 }).hosts)
  expect(object(incomplete.claude).status).toBe("registered-path-unverified")
  expect(object(incomplete.codex).missingCapabilities).toEqual(["reflect"])
})

test("reads old snapshots and fails closed on foreign or malformed SQLite rows", () => {
  call(first, ["install"])
  call(second, ["install"])
  const path = join(first, store, "intake.sqlite")
  writeFileSync(path, "", { mode: 0o600 })
  using db = new Database(path)
  db.exec("CREATE TABLE intake (slot INTEGER PRIMARY KEY CHECK (slot = 1), revision INTEGER, bot TEXT, snapshot TEXT)")
  const legacy = {
    key: hash("sha256", firstId + ":private-uid-1"),
    version: 2,
    closed: today,
    approved: "",
    steps: ["jq", "cmp", "shasum-check"],
  }
  db.run("INSERT INTO intake VALUES (1, 1, ?, ?)", [firstId, JSON.stringify([legacy])])
  const bytes = readFileSync(path)
  expect(review(first, today, "--dry-run").intake).toEqual({ closedItems: 1, observedItems: 1, unknownItems: 0 })
  expect(readFileSync(path)).toEqual(bytes)

  db.run("UPDATE intake SET bot = ?", [secondId])
  failure(first, ["run", "--as-of", today], "belongs to a different bot")
  db.run("UPDATE intake SET bot = ?, snapshot = ?", [firstId, JSON.stringify([{ ...legacy, steps: ["TEST_SECRET"] }])])
  failure(first, ["run", "--as-of", today], "Invalid local evidence")
  failure(first, scanArgs(first), "Invalid local evidence")
  expect(calls()).toEqual([])
})
