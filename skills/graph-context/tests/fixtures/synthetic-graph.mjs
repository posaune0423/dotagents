import { Buffer } from "node:buffer"
import { BlobStore, cut, item, LIMITS, part, toolResultPart } from "../../scripts/lib/parts.ts"

/** A stand-in bot picture: a plain circle, so the fixture carries no Orca artwork. */
const DEMO_PICTURE = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="#8fb8de"/></svg>').toString("base64")}`
const FROM = Date.parse("2026-12-10T00:00:00.000Z")
const TO = FROM + 24 * 3600_000
const SEC = 1000
const MIN = 60 * SEC
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function hash32(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return h >>> 0
}
class Dice {
  r
  constructor(r) {
    this.r = r
  }
  int(lo, hi) {
    return lo + Math.floor(this.r() * (hi - lo + 1))
  }
  pick(xs) {
    return xs[Math.floor(this.r() * xs.length)]
  }
  chance(p) {
    return this.r() < p
  }
  weighted(table) {
    const entries = Object.entries(table)
    let roll = this.r() * entries.reduce((s, [, w]) => s + w, 0)
    for (const [key, w] of entries) if ((roll -= w) < 0) return key
    return entries[entries.length - 1][0]
  }
  hex(n) {
    let out = ""
    while (out.length < n) out += Math.floor(this.r() * 16).toString(16)
    return out
  }
  uuid() {
    return `${this.hex(8)}-${this.hex(4)}-4${this.hex(3)}-a${this.hex(3)}-${this.hex(12)}`
  }
}
const WORDS = (
  "agent board context window token cache session worker dispatch skill tool result prompt reply edge layout " +
  "render bundle schema parser index cursor commit branch review test lint format build deploy queue retry " +
  "timeout handler request response stream buffer config option default fallback guard boundary module import " +
  "export type value record field column row card panel zoom pan drag select focus theme color palette legend " +
  "scale axis range filter sort group merge split batch the a of to and in for with when then only never always"
).split(" ")
const proseCache = new Map()
/** Filler text that depends only on the key, so the same key gives the same blob in every session. */
function prose(key, chars) {
  const cacheKey = `${key}\u0000${chars}`
  const hit = proseCache.get(cacheKey)
  if (hit) return hit
  const d = new Dice(mulberry32(hash32(key)))
  let out = ""
  while (out.length < chars) {
    const words = Array.from({ length: d.int(7, 18) }, () => d.pick(WORDS))
    out += `${words[0][0].toUpperCase()}${words.join(" ").slice(1)}.${d.chance(0.15) ? "\n\n" : " "}`
  }
  proseCache.set(cacheKey, out)
  return out
}
// prettier-ignore
const SKILLS = [
    "playwright-cli", "create-pr", "update-pr", "resolve-review-comments", "code-review", "orca-cli", "orchestration",
    "orca-computer-use", "dataviz", "natural-japanese", "drawio-architecture", "mermaid-er-diagram", "diagram-contrast",
    "find-docs", "find-skills", "defuddle", "dotenvx", "cf-cli", "cloudflare", "wrangler", "notion-cli", "obsidian-cli",
    "obsidian-markdown", "obsidian-bases", "json-canvas", "shadcn", "grilling", "evidence-work", "extract-taste",
    "init-agent", "browser-account-check", "genmedia-image-artist", "playwright-test", "you-might-not-need-an-effect",
    "discord-reader", "graph-context", "daily-report", "pr-ui-screenshot", "inspect-spec", "treg",
];
// prettier-ignore
const CLAUDE_TOOLS = [
    "Bash", "Read", "Edit", "Write", "Glob", "Grep", "Agent", "WebFetch", "WebSearch", "TodoWrite", "NotebookEdit",
    "Skill", "ToolSearch", "Monitor", "SendMessage", "TaskStop", "LSP", "BashOutput", "KillShell", "EnterWorktree",
    "ExitWorktree", "mcp__orca__send", "mcp__orca__wait", "mcp__orca__ask", "mcp__playwright__navigate",
    "mcp__playwright__snapshot", "mcp__playwright__click", "mcp__context7__resolve", "mcp__context7__docs",
    "mcp__figma__get_design_context",
];
// prettier-ignore
const CODEX_TOOLS = [
    "shell", "apply_patch", "update_plan", "view_image", "web_search", "spawn_agent", "send_input", "wait",
    "close_agent", "list_mcp_resources", "read_mcp_resource", "mcp__orca__send", "mcp__orca__wait",
    "mcp__playwright__navigate", "mcp__playwright__snapshot", "mcp__context7__docs",
];
const MCP_SERVERS = { orca: 3600, playwright: 1600, context7: 1200, figma: 6000 }
const REPOS = ["~/src/acme-web", "~/src/payments-api", "~/src/dotagents", "~/src/infra", "~/src/mobile-app"]
const MODULES = ["auth", "billing", "search", "upload", "notifications", "router", "cache", "scheduler", "export"]
const FEATURES = ["rate limiting", "retry with backoff", "CSV export", "dark mode", "audit log", "SSO login"]
// prettier-ignore
const FILES = [
    "src/server/index.ts", "src/lib/retry.ts", "src/lib/cache.ts", "src/routes/billing.ts", "src/routes/auth.ts",
    "src/components/Board.tsx", "src/components/Panel.tsx", "src/jobs/scheduler.ts", "test/auth.test.ts",
    "test/billing.test.ts", "package.json", "README.md", "docs/architecture.md", "scripts/deploy.sh",
    "src/db/schema.sql", "src/db/migrate.ts", "src/upload/s3.ts", "src/search/indexer.ts", "src/search/query.ts",
    "src/notifications/email.ts", "AGENTS.md", "justfile", "eslint.config.ts", "src/export/csv.ts",
];
// prettier-ignore
const COMMANDS = [
    "bun test", "bun run lint", "git status --short", "git diff --stat", "gh pr view --json title,state",
    "gh run list --limit 5", "bunx tsc --noEmit", "rg -n 'TODO' src", "just check", "ls -la src",
];
const PERSON_PROMPTS = [
  "Fix the flaky test in {file} and tell me why it flaked.",
  "Review the open PR for {feature} and leave comments on anything risky.",
  "Add {feature} to the {module} module. Keep the diff small and run the tests.",
  "Why does the build fail on CI but not locally? Logs are in the last run.",
  "{file} のリファクタリングをお願い。挙動は変えないで、テストも通しておいて。",
  "このPRのレビューコメントに対応して、CIが通るまで見ておいて",
  "Explain how {module} handles retries and timeouts, with file references.",
  "Profile the {module} startup path; it got about twice as slow this week.",
  "continue",
  "yes",
  "ok go ahead",
  "looks good, ship it",
  "Why does `<img src=x onerror=alert(1)>` show up in the rendered preview? </script><b>not bold</b> $& $1",
  "Here is the plan for {feature}:\n1. Move the parser into {module}.\n2. Delete the old adapter.\n3. Update {file}.\nStart with step 1 and stop after the tests pass.",
]
const REPLIES = [
  "Fixed: {file} no longer races on {module}. Added 3 tests; the suite passes.",
  "Ran the suite: 214 passed, 0 failed. Lint is clean.",
  "I found two callers of {module} that still use the legacy path; both are migrated now.",
  "The CI failure comes from a missing env var in the deploy job, not from the code.",
  "{module} の再試行は指数バックオフで、最大5回まで。タイムアウトは30秒です。",
  "Opened the PR with the {feature} change and a short test plan.",
  "Blocked: the staging database is read-only, so the migration cannot run here.",
]
const AGENT_TYPES = ["Explore", "general-purpose", "Plan", "code-reviewer", "researcher"]
const NICKNAMES = ["Ramanujan", "Noether", "Hopper", "Lovelace", "Turing", "Shannon"]
const BOT_SLUGS = ["release-captain", "triage-desk", "review-bot", "night-shift", "docs-keeper", "ops-lead"]
const PACE = {
  chat: { dur: [20 * SEC, 6 * MIN], gap: [30 * SEC, 12 * MIN] },
  bot: { dur: [10 * SEC, 2 * MIN], gap: [1 * MIN, 8 * MIN] },
  worker: { dur: [40 * SEC, 6 * MIN], gap: [5 * SEC, 2 * MIN] },
  sub: { dur: [30 * SEC, 4 * MIN], gap: [2 * SEC, 20 * SEC] },
  long: { dur: [20 * SEC, 3 * MIN], gap: [20 * SEC, 5 * MIN] },
}
const MODELS = {
  opus: { name: "claude-opus-4-7", window: 1_000_000, usage: true },
  sonnet: { name: "claude-sonnet-4-6", window: 200_000, usage: true },
  haiku: { name: "claude-haiku-4-5", window: 200_000, usage: true },
  codex: { name: "gpt-5.3-codex", window: 400_000, usage: true },
  gemini: { name: "gemini-3-pro", window: null, usage: false },
  kimi: { name: "kimi-k2.5", window: null, usage: false },
}
export function makeGraph({ sessions = 12, seed = 1 } = {}) {
  const d = new Dice(mulberry32(seed))
  const store = new BlobStore()
  const drafts = []
  const edges = []
  const fill = template =>
    template
      .replaceAll("{file}", d.pick(FILES))
      .replaceAll("{module}", d.pick(MODULES))
      .replaceAll("{feature}", d.pick(FEATURES))
  // Base context. Shared pieces come from prose(key), so 500 sessions store each one once.
  const baseCache = new Map()
  const shared = (key, make) => {
    let p = baseCache.get(key)
    if (!p) baseCache.set(key, (p = make()))
    return p
  }
  const systemPart = provider =>
    shared(`system:${provider}`, () => {
      const sections = ["Tone and style", "Doing tasks", "Tool usage policy", "Code references", "Safety"]
      const size = provider === "codex" ? 5200 : provider === "claude" ? 3600 : 2400
      const text = sections.map(h => `# ${h}\n${prose(`${provider}:${h}`, size)}`).join("\n")
      const items = sections
        .map((h, i) =>
          item(store, h, `# ${h}\n${prose(`${provider}:${h}`, size)}${i < sections.length - 1 ? "\n" : ""}`),
        )
        .sort((a, b) => b.tokens - a.tokens)
      return { ...part(store, "system", `${provider} system prompt`, text), items }
    })
  const instructionsPart = (provider, cwd) =>
    shared(`instructions:${provider}:${cwd}`, () => {
      const files =
        provider === "claude"
          ? ["~/.claude/CLAUDE.md", `${cwd}/CLAUDE.md`, "~/.claude/rules/pstack-models.md"]
          : provider === "codex"
            ? ["~/.codex/AGENTS.md", `${cwd}/AGENTS.md`]
            : provider === "antigravity"
              ? ["~/.gemini/GEMINI.md"]
              : [`${cwd}/AGENTS.md`]
      const items = files.map(f => item(store, f, prose(f, 1200 + (hash32(f) % 9000))))
      return part(store, "instructions", "instruction files", null, { items })
    })
  const skillsPart = provider =>
    shared(`skills:${provider}`, () => {
      const names = provider === "codex" ? SKILLS.slice(0, 31) : SKILLS
      const items = names.map(n => item(store, n, `- ${n}: ${prose(`skill:${n}`, 180 + (hash32(n) % 520))}`))
      return part(store, "skills", `${names.length} skills`, null, { items })
    })
  const toolsPart = provider =>
    shared(`tools:${provider}`, () => {
      const names = provider === "codex" ? CODEX_TOOLS : provider === "claude" ? CLAUDE_TOOLS : CODEX_TOOLS.slice(0, 8)
      const items = names.map(n =>
        item(store, n, JSON.stringify({ name: n, description: prose(`tool:${n}`, 300 + (hash32(n) % 4200)) })),
      )
      return part(store, "tools", `${names.length} tools`, null, { items })
    })
  const mcpPart = servers =>
    shared(`mcp:${servers.join(",")}`, () => {
      const items = servers.map(n => item(store, n, prose(`mcp:${n}`, MCP_SERVERS[n])))
      return part(store, "mcp", `${servers.length} MCP servers`, null, { items })
    })
  const personaPart = label =>
    shared(`persona:${label}`, () =>
      part(store, "persona", label, prose(`persona:${label}`, 1500 + (hash32(label) % 5000))),
    )
  const memoryPart = cwd =>
    shared(`memory:${cwd}`, () =>
      part(store, "memory", "MEMORY.md", prose(`memory:${cwd}`, 900 + (hash32(cwd) % 2400))),
    )
  function baseFor(provider, role, cwd, persona, start) {
    const base = [systemPart(provider)]
    if (persona) base.push(personaPart(persona))
    base.push(instructionsPart(provider, cwd))
    if (provider === "claude" || provider === "codex") base.push(skillsPart(provider))
    base.push(toolsPart(provider))
    if (provider === "claude" || provider === "codex") {
      base.push(
        mcpPart(role === "bot" || role === "worker" ? ["orca", "playwright", "context7"] : ["context7", "figma"]),
      )
    }
    if (provider === "claude" && role !== "subagent") base.push(memoryPart(cwd))
    const env = `cwd: ${cwd}\nplatform: darwin\ndate: ${new Date(start).toISOString().slice(0, 10)}\ngit status: clean`
    base.push(part(store, "environment", "environment", env))
    if (provider === "claude")
      base.push(shared("harness", () => part(store, "harness", "system reminders", prose("harness", 700))))
    return base
  }
  function draft(o) {
    const native = o.provider === "codex" ? `019b${d.hex(4)}-${d.hex(4)}-7${d.hex(3)}-${d.hex(12)}` : d.uuid()
    const tracked = o.role === "chat" || o.role === "bot" || o.role === "worker" || o.role === "system"
    const id = tracked ? `orca-${d.hex(10)}` : `${o.provider}:${native}`
    const slug = o.cwd.replace(/^~\//, "-Users-dev-").replaceAll("/", "-")
    const source =
      o.role === "system"
        ? "orca-journal"
        : o.provider === "claude"
          ? `~/.claude/projects/${slug}/${o.role === "subagent" ? `${d.uuid()}/subagents/agent-${d.hex(16)}` : native}.jsonl`
          : o.provider === "codex"
            ? `~/.codex/sessions/2026/12/10/rollout-2026-12-10T${d.hex(6)}-${native}.jsonl`
            : o.provider === "antigravity"
              ? `~/.gemini/antigravity/conversations/${native}.pb`
              : `~/.local/share/opencode/storage/session/ses_${d.hex(12)}.json`
    const p = PACE[o.pace]
    const times = []
    let t = Math.max(FROM, o.start)
    for (let i = 0; i < o.turns; i++) {
      const end = t + d.int(p.dur[0], p.dur[1])
      if (end > TO - MIN && times.length) break
      times.push({ start: t, end })
      t = end + d.int(p.gap[0], p.gap[1])
    }
    const s = {
      id,
      provider: o.provider,
      role: o.role,
      title: o.title,
      subtitle: o.subtitle ?? null,
      avatar: o.role === "bot" ? "mascot:demo" : null,
      cwd: o.role === "system" ? null : o.cwd,
      model: o.role === "system" ? null : o.model.name,
      startedAt: "",
      endedAt: "",
      parentId: o.parentId ?? null,
      nativeId: o.role === "system" ? null : native,
      source,
      turnsBefore: o.turnsBefore ?? 0,
      carriedIn: 0,
      base: o.role === "system" ? [] : baseFor(o.provider, o.role, o.cwd, o.persona ?? null, times[0].start),
      turns: [],
    }
    const dr = { s, model: o.model, pace: o.pace, times, inbox: new Map(), returns: new Map() }
    drafts.push(dr)
    return dr
  }
  /** First turn at or after `at` that no other agent has claimed yet. */
  function freeTurn(dr, at, min = 0) {
    for (let i = min; i < dr.times.length; i++) if (dr.times[i].start >= at && !dr.inbox.has(i)) return i
    return null
  }
  function send(kind, a, ai, b, bi, subject, body) {
    // A message that starts a turn lands just before it; a returned result or an unanswered one, when the sender stops.
    const at =
      bi !== null && kind !== "subagent_done"
        ? b.times[bi].start - SEC
        : ai !== null
          ? a.times[ai].end
          : b.times[0].start
    const blob = store.put(body, LIMITS.prompt)
    edges.push({
      id: `e${edges.length + 1}`,
      kind,
      from: a.s.id,
      to: b.s.id,
      fromTurn: ai === null ? null : a.s.turnsBefore + ai,
      toTurn: bi === null ? null : b.s.turnsBefore + bi,
      at: new Date(at).toISOString(),
      subject,
      blob,
    })
    if (bi === null) return
    if (kind === "subagent_done") {
      const list = b.returns.get(bi) ?? []
      list.push({ tool: b.s.provider === "codex" ? "wait" : "Agent", label: `${a.s.subtitle ?? "agent"} result`, body })
      b.returns.set(bi, list)
    } else {
      b.inbox.set(bi, { from: a.s.id, kind, label: `${kind} from ${a.s.title}`, body })
    }
  }
  function spawnSubagents(parent, count, budget) {
    for (let k = 0; k < count && budget.left > 0 && parent.times.length > 1; k++) {
      const j = d.int(0, parent.times.length - 2)
      const codex = parent.s.provider === "codex"
      const type = codex ? d.pick(NICKNAMES) : d.pick(AGENT_TYPES)
      const sub = draft({
        provider: parent.s.provider,
        role: "subagent",
        title: codex ? `${type}: ${fill("check {module} for {feature}")}` : fill(`${type}: map {module} callers`),
        subtitle: type,
        model: codex ? MODELS.codex : type === "Explore" ? MODELS.haiku : MODELS.sonnet,
        cwd: parent.s.cwd ?? d.pick(REPOS),
        parentId: parent.s.id,
        persona: codex ? null : `agent type: ${type}`,
        start: parent.times[j].start + d.int(10, 60) * SEC,
        turns: d.chance(0.2) ? d.int(5, 12) : d.int(2, 6),
        pace: "sub",
      })
      budget.left--
      const tool = codex ? "spawn_agent" : "Agent"
      send(
        "subagent",
        parent,
        j,
        sub,
        0,
        `${tool}: ${type}`,
        fill(`Find every caller of {module} and report file:line for each.`),
      )
      send("subagent_done", sub, sub.times.length - 1, parent, j, `${type} finished`, fill(d.pick(REPLIES)))
    }
  }
  let systemBox = null
  function coordinator(budget, first) {
    const cwd = d.pick(REPOS)
    const slug = first ? "release-captain" : d.pick(BOT_SLUGS)
    const long = first || d.chance(0.4)
    const bot = draft({
      provider: "claude",
      role: "bot",
      title: `${slug} coordinator`,
      subtitle: slug,
      model: MODELS.opus,
      cwd,
      persona: `bot: ${slug}`,
      start: FROM + d.r() * 0.35 * (TO - FROM),
      turns: long ? d.int(62, 80) : d.int(16, 34),
      pace: "bot",
      turnsBefore: d.chance(0.25) ? d.int(3, 40) : 0,
    })
    budget.left--
    const workers = first ? 3 : d.int(2, 5)
    for (let w = 0; w < workers && budget.left > 0; w++) {
      const di = Math.min(1 + w * 2, bot.times.length - 1)
      const codex = first ? w === 1 : d.chance(0.3)
      const task = fill(d.pick(["Add {feature} to {module}", "Fix {file}", "Migrate {module} off the legacy client"]))
      const turns = d.chance(0.1) ? d.int(60, 70) : d.int(6, 30)
      const worker = draft({
        provider: codex ? "codex" : "claude",
        role: "worker",
        title: task,
        subtitle: `worker ${w + 1}`,
        model: codex ? MODELS.codex : turns > 12 || d.chance(0.5) ? MODELS.opus : MODELS.sonnet,
        cwd,
        parentId: bot.s.id,
        start: bot.times[di].end + d.int(5, 40) * SEC,
        turns,
        pace: "worker",
      })
      budget.left--
      const brief = `Read ~/.agents/worker.md before anything else.\n\nGoal: ${task}.\nFiles: ${d.pick(FILES)}, ${d.pick(FILES)}.\nAcceptance: tests pass, lint clean.\nReport with worker_done and the branch name.\n\n${prose(`brief:${task}`, 600)}`
      send("dispatch", bot, di, worker, 0, task, brief)
      const last = worker.times.length - 1
      if ((first && w === 0) || (!first && last > 2 && d.chance(0.45))) {
        const j = d.int(1, Math.max(1, last - 1))
        const qi = freeTurn(bot, worker.times[j].start, di + 1)
        send(
          "question",
          worker,
          j,
          bot,
          qi,
          fill("Keep the legacy {feature} flag?"),
          fill("Should {module} keep the legacy {feature} flag, or can I delete it?"),
        )
        if (qi !== null && j + 1 <= last && !worker.inbox.has(j + 1)) {
          send("status", bot, qi, worker, j + 1, "answer", "Delete it; nothing reads it since the migration.")
        }
      }
      const subs = first ? (w === 0 ? 2 : w === 1 ? 1 : 0) : codex ? (d.chance(0.5) ? 1 : 0) : d.int(0, 2)
      spawnSubagents(worker, subs, budget)
      if ((first && w === 2) || (!first && d.chance(0.12))) {
        const j = Math.max(0, last - 1)
        send(
          "decision_gate",
          worker,
          j,
          bot,
          freeTurn(bot, worker.times[j].start, di + 1),
          "Approve schema change?",
          fill("The migration drops a column in {module}. Approve before I run it?"),
        )
      }
      if (((first && w === 0) || (!first && d.chance(0.1))) && budget.left > 0) {
        if (!systemBox) {
          systemBox = draft({
            provider: "orca",
            role: "system",
            title: "Orca items",
            model: MODELS.opus,
            cwd,
            start: worker.times[last].start,
            turns: 3,
            pace: "bot",
          })
          budget.left--
        }
        send(
          "escalation",
          worker,
          last,
          systemBox,
          freeTurn(systemBox, 0),
          "Needs a person",
          fill("Staging is read-only; a person must run the {module} migration."),
        )
      }
      const doneKind = (first && w === 1) || (!first && d.chance(0.2)) ? "merge_ready" : "worker_done"
      send(
        doneKind,
        worker,
        last,
        bot,
        freeTurn(bot, worker.times[last].end, di + 1),
        `${doneKind}: ${task}`,
        fill(`Done: ${task}. Branch feature/{module}-${d.hex(4)}. 42 tests passed.`),
      )
    }
    systemBox = null
  }
  function botPair(budget) {
    if (budget.left < 2) return isolated(budget)
    const cwd = d.pick(REPOS)
    const [sa, sb] = [d.pick(BOT_SLUGS), d.pick(BOT_SLUGS)]
    const start = FROM + d.r() * 0.5 * (TO - FROM)
    const a = draft({
      provider: "claude",
      role: "bot",
      title: `${sa} bot`,
      subtitle: sa,
      model: MODELS.opus,
      cwd,
      persona: `bot: ${sa}`,
      start,
      turns: d.int(12, 28),
      pace: "bot",
    })
    const codex = d.chance(0.5)
    const b = draft({
      provider: codex ? "codex" : "claude",
      role: "bot",
      title: `${sb} bot`,
      subtitle: sb,
      model: codex ? MODELS.codex : MODELS.sonnet,
      cwd,
      persona: `bot: ${sb}`,
      start: start + d.int(5, 30) * MIN,
      turns: d.int(12, 28),
      pace: "bot",
    })
    budget.left -= 2
    const pairs = [
      [a, b, "question"],
      [b, a, "handoff"],
      [b, a, "question"],
      [a, b, "status"],
    ]
    let cursor = b.times[0].start
    for (const [from, to, kind] of pairs) {
      const fi = freeTurn(from, cursor) ?? from.times.length - 1
      const ti = freeTurn(to, from.times[fi].start, 1)
      send(
        kind,
        from,
        fi,
        to,
        ti,
        fill(`${kind}: {module}`),
        fill(`About {feature} in {module}: ${prose(`pair:${kind}`, 240)}`),
      )
      cursor = ti === null ? cursor : to.times[ti].end
    }
  }
  function chatWithSubagents(budget) {
    const chat = draft({
      provider: "claude",
      role: "chat",
      title: fill("Investigate {module} latency"),
      model: MODELS.opus,
      cwd: d.pick(REPOS),
      start: FROM + d.r() * 0.6 * (TO - FROM),
      turns: d.int(8, 40),
      pace: "chat",
    })
    budget.left--
    spawnSubagents(chat, d.int(1, 3), budget)
  }
  let isolatedCount = 0
  function isolated(budget) {
    const n = isolatedCount++
    const provider =
      n === 0
        ? "antigravity"
        : n === 1
          ? "opencode"
          : n === 2
            ? "claude"
            : d.weighted({ claude: 35, codex: 30, antigravity: 15, opencode: 20 })
    const long = n === 2 || d.chance(0.22)
    const tracked = (provider === "claude" || provider === "codex") && d.chance(0.6)
    const turns = long ? d.int(60, 76) : d.int(2, 38)
    const model =
      provider === "claude"
        ? turns > 16
          ? MODELS.opus
          : d.pick([MODELS.opus, MODELS.sonnet])
        : provider === "codex"
          ? MODELS.codex
          : provider === "antigravity"
            ? MODELS.gemini
            : MODELS.kimi
    draft({
      provider,
      role: tracked ? "chat" : "external",
      title: fill(d.pick(["Fix {file}", "Explain {module}", "Add {feature}", "Review {module} PR", "{module} の調査"])),
      model,
      cwd: d.pick(REPOS),
      start: FROM + d.r() * (long ? 0.4 : 0.9) * (TO - FROM),
      turns,
      pace: long ? "long" : "chat",
      turnsBefore: d.chance(0.15) ? d.int(1, 30) : 0,
    })
    budget.left--
  }
  const budget = { left: sessions }
  coordinator(budget, true)
  if (budget.left > 0) botPair(budget)
  while (budget.left > 0) {
    const pick = d.weighted({ coordinator: 25, pair: 8, chat: 17, isolated: 50 })
    if (pick === "coordinator" && budget.left >= 2) coordinator(budget, false)
    else if (pick === "pair") botPair(budget)
    else if (pick === "chat") chatWithSubagents(budget)
    else isolated(budget)
  }
  // Turns are filled last, once every message and returned result has found its turn.
  const toolNames = dr => {
    const p = dr.s.provider
    if (p === "codex") return { shell: 50, apply_patch: 20, update_plan: 6, web_search: 2, mcp__orca__send: 2 }
    if (p === "claude") {
      const orca = dr.s.role === "bot" ? 12 : dr.s.role === "worker" ? 2 : 0
      return {
        Bash: 30,
        Read: 25,
        Edit: 15,
        Grep: 10,
        Glob: 5,
        Write: 4,
        TodoWrite: 3,
        WebFetch: 2,
        Skill: 2,
        mcp__orca__send: orca,
        mcp__playwright__snapshot: 1,
      }
    }
    return { run_shell_command: 40, read_file: 35, edit: 20, web_fetch: 5 }
  }
  function callResult(tool) {
    const target = /read|Read|Edit|Write|apply_patch|edit/.test(tool)
      ? d.pick(FILES)
      : /Grep|Glob/.test(tool)
        ? d.pick(MODULES)
        : d.pick(COMMANDS)
    const label = `${tool}: ${target}`
    // Most outputs repeat (the same file read twice), so blobs are shared; one in five is fresh text.
    const fresh = d.chance(0.2)
    const key = fresh ? `${label}:${d.hex(6)}` : label
    const full = /Read|read_file/.test(tool)
      ? 400 + (hash32(key) % 14000)
      : /WebFetch|web_fetch/.test(tool)
        ? 4000 + (hash32(key) % 24000)
        : 120 + (hash32(key) % 3000)
    const shown = Math.min(full, fresh ? 400 : LIMITS.result + 200)
    return item(store, label, `$ ${target}\n${prose(key, shown)}`, {
      limit: LIMITS.result,
      tokens: Math.ceil(full / 4),
    })
  }
  function finalize(dr) {
    const s = dr.s
    let context = s.base.reduce((sum, p) => sum + p.tokens, 0)
    const hidden = s.turnsBefore * d.int(1500, 4000)
    s.carriedIn = hidden
    s.turns = dr.times.map((t, i) => {
      const inbound = dr.inbox.get(i)
      const text = inbound?.body ?? (s.role === "system" ? "" : fill(d.pick(PERSON_PROMPTS)))
      const added = []
      if (inbound) added.push(part(store, "message", inbound.label, text, { limit: LIMITS.prompt }))
      else if (text) added.push(part(store, "prompt", "prompt", text, { limit: LIMITS.prompt }))
      const results = []
      const counts = new Map()
      if (s.role !== "system") {
        const heavy = d.chance(0.06)
        const calls = s.role === "bot" ? d.int(0, 4) : heavy ? d.int(18, 30) : d.int(0, s.role === "subagent" ? 12 : 8)
        const table = toolNames(dr)
        for (let c = 0; c < calls; c++) {
          const tool = d.weighted(table)
          counts.set(tool, (counts.get(tool) ?? 0) + 1)
          results.push(callResult(tool))
        }
      }
      for (const r of dr.returns.get(i) ?? []) {
        counts.set(r.tool, (counts.get(r.tool) ?? 0) + 1)
        results.push(item(store, r.label, r.body, { limit: LIMITS.result }))
      }
      const resultPart = toolResultPart(results)
      if (resultPart) added.push(resultPart)
      if ((s.provider === "claude" || s.provider === "codex") && d.chance(0.1)) {
        const name = d.pick(SKILLS)
        added.push(part(store, "skill", `SKILL.md: ${name}`, prose(`skillbody:${name}`, 3000 + (hash32(name) % 12000))))
      }
      if (s.provider === "claude" && d.chance(0.08)) {
        added.push(
          part(
            store,
            "hook",
            d.pick(["hook: PostToolUse lint", "hook: UserPromptSubmit", "hook: SessionStart"]),
            prose(`hook:${i % 7}`, 300),
          ),
        )
      }
      if (s.provider === "claude" && d.chance(0.12)) {
        added.push(part(store, "harness", "system-reminder", prose(`reminder:${i % 5}`, 400)))
      }
      let usage = null
      if (dr.model.usage && s.role !== "system" && !d.chance(0.02)) {
        const output = d.int(120, 5200)
        added.push({ kind: "output", label: "model output", tokens: output, blob: null })
        const estimate = context + added.reduce((sum, p) => sum + p.tokens, 0)
        const peak = Math.max(1, Math.round(estimate * (1 + (d.r() * 0.17 - 0.05))) + d.int(300, 3500) + hidden)
        const cacheWrite = s.provider === "codex" ? 0 : Math.round(peak * (i === 0 ? 0.6 : 0.02 + d.r() * 0.1))
        const input = s.provider === "codex" ? Math.round(peak * (0.05 + d.r() * 0.1)) : d.int(1, 600)
        usage = {
          requests: 1 + results.length,
          peak,
          input,
          cacheRead: Math.max(0, peak - cacheWrite - input),
          cacheWrite,
          output,
          window: dr.model.window,
          after: peak + output,
        }
      }
      context += added.reduce((sum, p) => sum + p.tokens, 0)
      const tools = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
      return {
        index: s.turnsBefore + i,
        startedAt: new Date(t.start).toISOString(),
        endedAt: new Date(t.end).toISOString(),
        prompt: cut(text),
        from: inbound?.from ?? null,
        reply: s.role === "system" ? "" : cut(fill(d.pick(REPLIES))),
        tools,
        usage,
        added,
      }
    })
    s.startedAt = s.turns[0].startedAt
    s.endedAt = s.turns[s.turns.length - 1].endedAt
  }
  for (const dr of drafts) finalize(dr)
  return {
    version: 1,
    range: { from: new Date(FROM).toISOString(), to: new Date(TO).toISOString() },
    generatedAt: new Date(TO).toISOString(),
    sessions: drafts.map(x => x.s).sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    edges: edges.sort((a, b) => a.at.localeCompare(b.at)),
    blobs: store.blobs,
    images: { "mascot:demo": DEMO_PICTURE },
    warnings: [],
  }
}
